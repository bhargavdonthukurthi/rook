use chrono::Utc;
use libsql::Connection;
use serde_json::{Value, json};

use crate::db::emit_event;
use crate::db::row::{row_to_json, row_to_json_map};
use crate::db::uow::UnitOfWork;
use crate::error::AppError;

pub fn calculate_loan_installment(
    principal_minor: i64,
    annual_interest_rate: f64,
    term_months: i64,
) -> i64 {
    if annual_interest_rate <= 0.0 || term_months <= 0 {
        return principal_minor / term_months.max(1);
    }
    let monthly_rate = (annual_interest_rate / 100.0) / 12.0;
    let factor = (1.0 + monthly_rate).powi(term_months as i32);
    let installment = (principal_minor as f64) * (monthly_rate * factor) / (factor - 1.0);
    installment.round() as i64
}

async fn claim_employee_financial_number(
    db: &Connection,
    org_id: i64,
    kind: &str,
    requested: Option<&str>,
) -> Result<String, AppError> {
    let (table, field, event_type, prefix) = match kind {
        "advance" => (
            "employee_advances",
            "advance_number",
            "advance.created",
            "ADV-",
        ),
        "loan" => ("employee_loans", "loan_number", "loan.created", "LN-"),
        "claim" => (
            "employee_reimbursements",
            "claim_number",
            "reimbursement.created",
            "EXP-",
        ),
        _ => {
            return Err(AppError::Internal(
                "Invalid employee financial sequence".to_string(),
            ));
        }
    };
    let history = format!(
        "SELECT {field} AS reference FROM {table} WHERE org_id = ? \
         UNION ALL SELECT CASE WHEN json_valid(payload_json) \
         THEN json_extract(payload_json, '$.{field}') END FROM events \
         WHERE org_id = ? AND event_type = '{event_type}' AND entity_type = '{table}'"
    );
    if let Some(reference) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let mut rows = db
            .query(
                &format!("SELECT 1 FROM ({history}) WHERE reference = ? LIMIT 1"),
                [
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Text(reference.to_string()),
                ],
            )
            .await?;
        let exists = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        if exists {
            return Err(AppError::Conflict(format!(
                "Reference number {} is already in use",
                reference
            )));
        }
        return Ok(reference.to_string());
    }
    let start = prefix.len() as i64 + 1;
    let mut rows = db
        .query(
            &format!(
                "SELECT MAX(CAST(SUBSTR(reference, ?) AS INTEGER)) FROM ({history}) \
                 WHERE SUBSTR(reference, 1, ?) = ? AND SUBSTR(reference, ?) <> '' \
                 AND SUBSTR(reference, ?) NOT GLOB '*[^0-9]*'"
            ),
            [
                libsql::Value::Integer(start),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(prefix.len() as i64),
                libsql::Value::Text(prefix.to_string()),
                libsql::Value::Integer(start),
                libsql::Value::Integer(start),
            ],
        )
        .await?;
    let max = match rows.next().await? {
        Some(row) => row.get::<Option<i64>>(0)?.unwrap_or(0).max(0),
        None => 0,
    };
    while rows.next().await?.is_some() {}
    let next = max.checked_add(1).ok_or_else(|| {
        AppError::Conflict("Employee financial sequence is exhausted".to_string())
    })?;
    Ok(format!("{prefix}{next}"))
}

pub async fn generate_advance_number(db: &Connection, org_id: i64) -> Result<String, AppError> {
    claim_employee_financial_number(db, org_id, "advance", None).await
}

pub async fn generate_loan_number(db: &Connection, org_id: i64) -> Result<String, AppError> {
    claim_employee_financial_number(db, org_id, "loan", None).await
}

pub async fn generate_claim_number(db: &Connection, org_id: i64) -> Result<String, AppError> {
    claim_employee_financial_number(db, org_id, "claim", None).await
}

async fn get_employee_currency(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<String, AppError> {
    let stmt = db
        .prepare("SELECT currency FROM employee_compensation WHERE org_id = ? AND employee_id = ? ORDER BY effective_from DESC LIMIT 1")
        .await
        ?;
    let mut rows = stmt.query([org_id, employee_id]).await?;
    if let Some(row) = rows.next().await? {
        if let Ok(c) = row.get::<String>(0) {
            if !c.trim().is_empty() {
                return Ok(c);
            }
        }
    }

    let org_stmt = db.prepare("SELECT currency FROM orgs WHERE id = ?").await?;
    let mut org_rows = org_stmt.query([org_id]).await?;
    if let Some(row) = org_rows.next().await? {
        if let Ok(c) = row.get::<String>(0) {
            if !c.trim().is_empty() {
                return Ok(c);
            }
        }
    }
    Ok("₹".to_string())
}

// =========================================================================
// Advances
// =========================================================================

pub async fn list_advances(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    status: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from(
        "SELECT a.*, e.name AS employee_name, e.employee_code \
         FROM employee_advances a \
         JOIN employees e ON e.id = a.employee_id \
         WHERE a.org_id = ? AND a.archived_at IS NULL",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND a.employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(st) = status {
        if !st.trim().is_empty() {
            sql.push_str(" AND a.status = ?");
            params.push(libsql::Value::Text(st.to_string()));
        }
    }
    sql.push_str(" ORDER BY a.created_at DESC, a.id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn get_advance(db: &Connection, org_id: i64, advance_id: i64) -> Result<Value, AppError> {
    let stmt = db
        .prepare("SELECT * FROM employee_advances WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt.query([org_id, advance_id]).await?;
    if let Some(r) = rows.next().await? {
        Ok(row_to_json(&r)?)
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn save_advance(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    advance_id: Option<i64>,
    payload: &Value,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        save_advance_in_transaction(&tx, org_id, employee_id, advance_id, payload, user_id).await?;
    tx.commit().await?;
    Ok(result)
}

async fn save_advance_in_transaction(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    advance_id: Option<i64>,
    payload: &Value,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    let advance_type = payload
        .get("advance_type")
        .and_then(|v| v.as_str())
        .unwrap_or("SALARY_ADVANCE");
    let amount_minor = payload
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let recovery_method = payload
        .get("recovery_method")
        .and_then(|v| v.as_str())
        .unwrap_or("NEXT_PAYROLL");
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let status_val = payload
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("REQUESTED");

    let mut meta = match payload.get("meta_json") {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_default(),
        _ => serde_json::Map::new(),
    };

    if let Some(c) = payload.get("currency").and_then(|v| v.as_str()) {
        meta.entry("currency".to_string())
            .or_insert_with(|| json!(c));
    }
    if let Some(rd) = payload.get("request_date").and_then(|v| v.as_str()) {
        meta.entry("request_date".to_string())
            .or_insert_with(|| json!(rd));
    }
    if let Some(nb) = payload.get("needed_by_date").and_then(|v| v.as_str()) {
        meta.entry("needed_by_date".to_string())
            .or_insert_with(|| json!(nb));
    }
    if let Some(ic) = payload.get("installments_count").and_then(|v| v.as_i64()) {
        meta.entry("installments_count".to_string())
            .or_insert_with(|| json!(ic));
    }
    if let Some(pur) = payload.get("purpose").and_then(|v| v.as_str()) {
        meta.entry("purpose".to_string())
            .or_insert_with(|| json!(pur));
    }

    let curr = if let Some(c) = payload
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        c.to_string()
    } else {
        get_employee_currency(db, org_id, employee_id).await?
    };

    let meta_str = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_string());
    let today = Utc::now().format("%Y-%m-%d").to_string();

    let final_id: i64;

    if let Some(aid) = advance_id {
        let existing = get_advance(db, org_id, aid).await?;
        require_active_financial_record(&existing)?;
        let ex_status = existing
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let ex_amount = existing
            .get("amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        if (ex_status == "DISBURSED" || ex_status == "REPAID") && ex_amount != amount_minor {
            return Err(AppError::BadRequest(
                "Disbursed or repaid advance amount cannot be changed".to_string(),
            ));
        }

        let adv_num = payload
            .get("advance_number")
            .and_then(|v| v.as_str())
            .unwrap_or_else(|| {
                existing
                    .get("advance_number")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
            });

        let mut uow = UnitOfWork::new(db, org_id);
        uow.add(
            "UPDATE employee_advances SET advance_type = ?, amount_minor = ?, recovery_method = ?, \
             notes = ?, currency = ?, meta_json = ?, updated_at = (datetime('now')) \
             WHERE org_id = ? AND id = ?",
            vec![
                libsql::Value::Text(advance_type.to_string()),
                libsql::Value::Integer(amount_minor),
                libsql::Value::Text(recovery_method.to_string()),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(curr),
                libsql::Value::Text(meta_str),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(aid),
            ],
        );
        uow.event(
            "advance.updated",
            "employee_advances",
            aid,
            json!({
                "employee_id": employee_id,
                "advance_number": adv_num,
                "amount_minor": amount_minor
            }),
        );
        uow.commit_in_transaction().await?;
        final_id = aid;
    } else {
        let adv_num = claim_employee_financial_number(
            db,
            org_id,
            "advance",
            payload.get("advance_number").and_then(Value::as_str),
        )
        .await?;

        let disbursed_dt = if status_val == "DISBURSED" {
            payload
                .get("disbursed_date")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(today.clone()))
        } else {
            None
        };

        let is_approved_or_disbursed = status_val == "APPROVED" || status_val == "DISBURSED";
        let approved_user = if is_approved_or_disbursed {
            user_id
        } else {
            None
        };
        let approved_dt = if is_approved_or_disbursed {
            Some(today.clone())
        } else {
            None
        };

        let mut uow = UnitOfWork::new(db, org_id);
        let _step = uow.add(
            "INSERT INTO employee_advances ( \
                org_id, employee_id, advance_number, advance_type, amount_minor, \
                disbursed_date, status, approved_by_user_id, approved_date, \
                repaid_amount_minor, recovery_method, notes, currency, meta_json \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Text(adv_num.clone()),
                libsql::Value::Text(advance_type.to_string()),
                libsql::Value::Integer(amount_minor),
                disbursed_dt
                    .clone()
                    .map(libsql::Value::Text)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Text(status_val.to_string()),
                approved_user
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                approved_dt
                    .map(libsql::Value::Text)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Text(recovery_method.to_string()),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(curr.clone()),
                libsql::Value::Text(meta_str),
            ],
        );

        if status_val == "DISBURSED" {
            let note = format!("Advance #{} ({}) disbursed", adv_num, advance_type);
            uow.add(
                "INSERT INTO employee_ledger ( \
                    org_id, employee_id, entry_date, entry_type, amount_minor, \
                    direction, reference_type, reference_id, notes, currency \
                 ) VALUES (?, ?, ?, 'ADVANCE_DISBURSEMENT', ?, 'DEBIT', 'advance', \
                    LAST_INSERT_ROWID(), ?, ?)",
                vec![
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(employee_id),
                    libsql::Value::Text(disbursed_dt.unwrap_or(today)),
                    libsql::Value::Integer(amount_minor),
                    libsql::Value::Text(note),
                    libsql::Value::Text(curr),
                ],
            );
            uow.event(
                "advance.disbursed",
                "employee_advances",
                crate::db::uow::EntityId::Latest("employee_advances"),
                json!({
                    "employee_id": employee_id,
                    "amount_minor": amount_minor,
                    "advance_number": adv_num
                }),
            );
        }

        uow.event(
            "advance.created",
            "employee_advances",
            crate::db::uow::EntityId::Latest("employee_advances"),
            json!({
                "employee_id": employee_id,
                "advance_number": adv_num,
                "amount_minor": amount_minor
            }),
        );

        final_id = uow.commit_in_transaction().await?;
    }

    get_advance(db, org_id, final_id).await
}

pub async fn disburse_advance(
    db: &Connection,
    org_id: i64,
    advance_id: i64,
    disbursed_date: Option<&str>,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let existing = get_advance(db, org_id, advance_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status == "DISBURSED" {
        return Err(AppError::BadRequest(
            "Advance has already been disbursed".to_string(),
        ));
    }
    if status == "REPAID" {
        return Err(AppError::BadRequest(
            "Advance is already marked repaid".to_string(),
        ));
    }
    if status == "CANCELLED" {
        return Err(AppError::BadRequest(
            "Cancelled advance cannot be disbursed".to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let amount_minor = existing
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let adv_num = existing
        .get("advance_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let adv_type = existing
        .get("advance_type")
        .and_then(|v| v.as_str())
        .unwrap_or("SALARY_ADVANCE");
    let curr = existing
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");

    let dt = disbursed_date
        .map(|s| s.to_string())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE employee_advances SET \
            status = 'DISBURSED', disbursed_date = ?, approved_by_user_id = ?, \
            approved_date = COALESCE(approved_date, ?), updated_at = (datetime('now')) \
         WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Text(dt.clone()),
            user_id
                .map(libsql::Value::Integer)
                .unwrap_or(libsql::Value::Null),
            libsql::Value::Text(dt.clone()),
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(advance_id),
        ],
    );
    uow.add(
        "INSERT INTO employee_ledger ( \
            org_id, employee_id, entry_date, entry_type, amount_minor, \
            direction, reference_type, reference_id, notes, currency \
         ) VALUES (?, ?, ?, 'ADVANCE_DISBURSEMENT', ?, 'DEBIT', 'advance', ?, ?, ?)",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(emp_id),
            libsql::Value::Text(dt),
            libsql::Value::Integer(amount_minor),
            libsql::Value::Integer(advance_id),
            libsql::Value::Text(format!("Advance #{} ({}) disbursed", adv_num, adv_type)),
            libsql::Value::Text(curr.to_string()),
        ],
    );
    uow.event(
        "advance.disbursed",
        "employee_advances",
        advance_id,
        json!({
            "employee_id": emp_id,
            "amount_minor": amount_minor,
            "advance_number": adv_num
        }),
    );
    uow.commit().await?;

    get_advance(db, org_id, advance_id).await
}

pub async fn repay_advance(
    db: &Connection,
    org_id: i64,
    advance_id: i64,
    payload: &Value,
    _user_id: Option<i64>,
) -> Result<Value, AppError> {
    let existing = get_advance(db, org_id, advance_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "DISBURSED" {
        return Err(AppError::BadRequest(
            "Only disbursed advances can accept repayments".to_string(),
        ));
    }

    let amount_minor = existing
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let repaid_amount_minor = existing
        .get("repaid_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let remaining = amount_minor - repaid_amount_minor;

    let repay_amount = payload
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if repay_amount <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Repayment amount must be greater than 0".to_string(),
        ));
    }
    if repay_amount > remaining {
        return Err(AppError::BadRequest(format!(
            "Repayment amount ({}) exceeds outstanding balance ({})",
            repay_amount, remaining
        )));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let adv_num = existing
        .get("advance_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let curr = existing
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");
    let new_repaid = repaid_amount_minor + repay_amount;
    let new_status = if new_repaid >= amount_minor {
        "REPAID"
    } else {
        "DISBURSED"
    };

    let dt = payload
        .get("repayment_date")
        .or_else(|| payload.get("repaid_date"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());

    let notes = payload
        .get("notes")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Repayment on advance #{}", adv_num));

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let affected = tx
        .execute(
            "UPDATE employee_advances SET repaid_amount_minor = ?, status = ?, updated_at = (datetime('now')) \
             WHERE org_id = ? AND id = ? AND status = 'DISBURSED' AND (amount_minor - repaid_amount_minor) >= ?",
            vec![
                libsql::Value::Integer(new_repaid),
                libsql::Value::Text(new_status.to_string()),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(advance_id),
                libsql::Value::Integer(repay_amount),
            ],
        )
        .await?;
    if affected == 0 {
        return Err(AppError::Conflict(
            "Advance status or balance changed concurrently; reload and retry".to_string(),
        ));
    }
    tx.execute(
        "INSERT INTO employee_ledger ( \
            org_id, employee_id, entry_date, entry_type, amount_minor, \
            direction, reference_type, reference_id, notes, currency \
         ) VALUES (?, ?, ?, 'ADVANCE_REPAYMENT', ?, 'CREDIT', 'advance', ?, ?, ?)",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(emp_id),
            libsql::Value::Text(dt),
            libsql::Value::Integer(repay_amount),
            libsql::Value::Integer(advance_id),
            libsql::Value::Text(notes),
            libsql::Value::Text(curr.to_string()),
        ],
    )
    .await?;
    crate::db::emit_event(
        &tx,
        org_id,
        "advance.repaid",
        "employee_advances",
        advance_id,
        Some(&json!({
            "employee_id": emp_id,
            "repaid_minor": repay_amount,
            "new_status": new_status
        })),
        None,
    )
    .await?;
    tx.commit().await?;

    get_advance(db, org_id, advance_id).await
}

pub async fn delete_advance(db: &Connection, org_id: i64, advance_id: i64) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let existing = get_advance(&tx, org_id, advance_id).await?;
    if existing.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this request before deleting it.".into(),
        ));
    }
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "REQUESTED" {
        return Err(AppError::BadRequest(
            "Disbursed or repaid advances cannot be deleted to preserve financial audit trail"
                .to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let adv_num = existing
        .get("advance_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    tx.execute(
        "DELETE FROM employee_advances WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(advance_id),
        ],
    )
    .await?;
    emit_event(
        &tx,
        org_id,
        "advance.deleted",
        "employee_advances",
        advance_id,
        Some(&json!({
            "employee_id": emp_id,
            "advance_number": adv_num
        })),
        None,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

// =========================================================================
// Loans
// =========================================================================

pub async fn list_loans(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    status: Option<&str>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from(
        "SELECT l.*, e.name AS employee_name, e.employee_code \
         FROM employee_loans l \
         JOIN employees e ON e.id = l.employee_id \
         WHERE l.org_id = ? AND l.archived_at IS NULL",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND l.employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(st) = status {
        if !st.trim().is_empty() {
            sql.push_str(" AND l.status = ?");
            params.push(libsql::Value::Text(st.to_string()));
        }
    }
    sql.push_str(" ORDER BY l.created_at DESC, l.id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn get_loan(db: &Connection, org_id: i64, loan_id: i64) -> Result<Value, AppError> {
    let stmt = db
        .prepare("SELECT * FROM employee_loans WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt.query([org_id, loan_id]).await?;
    if let Some(r) = rows.next().await? {
        Ok(row_to_json(&r)?)
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn save_loan(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    loan_id: Option<i64>,
    payload: &Value,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        save_loan_in_transaction(&tx, org_id, employee_id, loan_id, payload, user_id).await?;
    tx.commit().await?;
    Ok(result)
}

async fn save_loan_in_transaction(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    loan_id: Option<i64>,
    payload: &Value,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    let principal_minor = payload
        .get("principal_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let interest_rate = payload
        .get("interest_rate")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let term_months = payload
        .get("term_months")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let status_val = payload
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("REQUESTED");

    let monthly_emi = if let Some(m) = payload
        .get("monthly_installment_minor")
        .and_then(|v| v.as_i64())
        .filter(|v| *v > 0)
    {
        m
    } else {
        calculate_loan_installment(principal_minor, interest_rate, term_months)
    };

    let mut meta = match payload.get("meta_json") {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_default(),
        _ => serde_json::Map::new(),
    };

    if let Some(lt) = payload.get("loan_type").and_then(|v| v.as_str()) {
        meta.entry("loan_type".to_string())
            .or_insert_with(|| json!(lt));
    }
    if let Some(c) = payload.get("currency").and_then(|v| v.as_str()) {
        meta.entry("currency".to_string())
            .or_insert_with(|| json!(c));
    }
    if let Some(rd) = payload.get("request_date").and_then(|v| v.as_str()) {
        meta.entry("request_date".to_string())
            .or_insert_with(|| json!(rd));
    }
    if let Some(sd) = payload.get("start_deduction_date").and_then(|v| v.as_str()) {
        meta.entry("start_deduction_date".to_string())
            .or_insert_with(|| json!(sd));
    }
    if let Some(pur) = payload.get("purpose").and_then(|v| v.as_str()) {
        meta.entry("purpose".to_string())
            .or_insert_with(|| json!(pur));
    }

    let curr = if let Some(c) = payload
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        c.to_string()
    } else {
        get_employee_currency(db, org_id, employee_id).await?
    };

    let meta_str = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_string());
    let today = Utc::now().format("%Y-%m-%d").to_string();

    let final_id: i64;

    if let Some(lid) = loan_id {
        let existing = get_loan(db, org_id, lid).await?;
        require_active_financial_record(&existing)?;
        let ex_status = existing
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let ex_principal = existing
            .get("principal_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        if (ex_status == "ACTIVE" || ex_status == "PAID_OFF") && ex_principal != principal_minor {
            return Err(AppError::BadRequest(
                "Active or paid-off loan principal cannot be changed".to_string(),
            ));
        }

        let ln_num = payload
            .get("loan_number")
            .and_then(|v| v.as_str())
            .unwrap_or_else(|| {
                existing
                    .get("loan_number")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
            });

        let mut uow = UnitOfWork::new(db, org_id);
        uow.add(
            "UPDATE employee_loans SET principal_minor = ?, interest_rate = ?, term_months = ?, \
             monthly_installment_minor = ?, notes = ?, currency = ?, meta_json = ?, updated_at = (datetime('now')) \
             WHERE org_id = ? AND id = ?",
            vec![
                libsql::Value::Integer(principal_minor),
                libsql::Value::Real(interest_rate),
                libsql::Value::Integer(term_months),
                libsql::Value::Integer(monthly_emi),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(curr),
                libsql::Value::Text(meta_str),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(lid),
            ],
        );
        uow.event(
            "loan.updated",
            "employee_loans",
            lid,
            json!({
                "employee_id": employee_id,
                "loan_number": ln_num,
                "principal_minor": principal_minor
            }),
        );
        uow.commit_in_transaction().await?;
        final_id = lid;
    } else {
        let ln_num = claim_employee_financial_number(
            db,
            org_id,
            "loan",
            payload.get("loan_number").and_then(Value::as_str),
        )
        .await?;

        let disbursed_dt = if status_val == "ACTIVE" {
            payload
                .get("disbursed_date")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(today.clone()))
        } else {
            None
        };

        let is_approved_or_active = status_val == "APPROVED" || status_val == "ACTIVE";
        let approved_user = if is_approved_or_active { user_id } else { None };
        let approved_dt = if is_approved_or_active {
            Some(today.clone())
        } else {
            None
        };

        let mut uow = UnitOfWork::new(db, org_id);
        let _step = uow.add(
            "INSERT INTO employee_loans ( \
                org_id, employee_id, loan_number, principal_minor, interest_rate, \
                term_months, monthly_installment_minor, disbursed_date, status, \
                total_repaid_minor, balance_minor, approved_by_user_id, approved_date, \
                notes, currency, meta_json \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Text(ln_num.clone()),
                libsql::Value::Integer(principal_minor),
                libsql::Value::Real(interest_rate),
                libsql::Value::Integer(term_months),
                libsql::Value::Integer(monthly_emi),
                disbursed_dt
                    .clone()
                    .map(libsql::Value::Text)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Text(status_val.to_string()),
                libsql::Value::Integer(principal_minor),
                approved_user
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                approved_dt
                    .map(libsql::Value::Text)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Text(notes.to_string()),
                libsql::Value::Text(curr.clone()),
                libsql::Value::Text(meta_str),
            ],
        );

        if status_val == "ACTIVE" {
            let note = format!("Company loan #{} principal disbursed", ln_num);
            uow.add(
                "INSERT INTO employee_ledger ( \
                    org_id, employee_id, entry_date, entry_type, amount_minor, \
                    direction, reference_type, reference_id, notes, currency \
                 ) VALUES (?, ?, ?, 'LOAN_DISBURSEMENT', ?, 'DEBIT', 'loan', \
                    LAST_INSERT_ROWID(), ?, ?)",
                vec![
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(employee_id),
                    libsql::Value::Text(disbursed_dt.unwrap_or(today)),
                    libsql::Value::Integer(principal_minor),
                    libsql::Value::Text(note),
                    libsql::Value::Text(curr),
                ],
            );
            uow.event(
                "loan.disbursed",
                "employee_loans",
                crate::db::uow::EntityId::Latest("employee_loans"),
                json!({
                    "employee_id": employee_id,
                    "principal_minor": principal_minor,
                    "loan_number": ln_num
                }),
            );
        }

        uow.event(
            "loan.created",
            "employee_loans",
            crate::db::uow::EntityId::Latest("employee_loans"),
            json!({
                "employee_id": employee_id,
                "loan_number": ln_num,
                "principal_minor": principal_minor
            }),
        );

        final_id = uow.commit_in_transaction().await?;
    }

    get_loan(db, org_id, final_id).await
}

pub async fn disburse_loan(
    db: &Connection,
    org_id: i64,
    loan_id: i64,
    disbursed_date: Option<&str>,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let existing = get_loan(db, org_id, loan_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status == "ACTIVE" {
        return Err(AppError::BadRequest(
            "Loan is already active and disbursed".to_string(),
        ));
    }
    if status == "PAID_OFF" {
        return Err(AppError::BadRequest(
            "Loan has already been paid off".to_string(),
        ));
    }
    if status == "CANCELLED" {
        return Err(AppError::BadRequest(
            "Cancelled loan cannot be disbursed".to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let principal_minor = existing
        .get("principal_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ln_num = existing
        .get("loan_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let curr = existing
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");

    let dt = disbursed_date
        .map(|s| s.to_string())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE employee_loans SET \
            status = 'ACTIVE', disbursed_date = ?, approved_by_user_id = ?, \
            approved_date = COALESCE(approved_date, ?), balance_minor = principal_minor - total_repaid_minor, \
            updated_at = (datetime('now')) \
         WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Text(dt.clone()),
            user_id.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null),
            libsql::Value::Text(dt.clone()),
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(loan_id),
        ],
    );
    uow.add(
        "INSERT INTO employee_ledger ( \
            org_id, employee_id, entry_date, entry_type, amount_minor, \
            direction, reference_type, reference_id, notes, currency \
         ) VALUES (?, ?, ?, 'LOAN_DISBURSEMENT', ?, 'DEBIT', 'loan', ?, ?, ?)",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(emp_id),
            libsql::Value::Text(dt),
            libsql::Value::Integer(principal_minor),
            libsql::Value::Integer(loan_id),
            libsql::Value::Text(format!("Company loan #{} principal disbursed", ln_num)),
            libsql::Value::Text(curr.to_string()),
        ],
    );
    uow.event(
        "loan.disbursed",
        "employee_loans",
        loan_id,
        json!({
            "employee_id": emp_id,
            "principal_minor": principal_minor,
            "loan_number": ln_num
        }),
    );
    uow.commit().await?;

    get_loan(db, org_id, loan_id).await
}

pub async fn repay_loan(
    db: &Connection,
    org_id: i64,
    loan_id: i64,
    payload: &Value,
    _user_id: Option<i64>,
) -> Result<Value, AppError> {
    let existing = get_loan(db, org_id, loan_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "ACTIVE" {
        return Err(AppError::BadRequest(
            "Only active loans can accept repayments".to_string(),
        ));
    }

    let balance_minor = existing
        .get("balance_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let total_repaid_minor = existing
        .get("total_repaid_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let repay_amount = payload
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if repay_amount <= 0 {
        return Err(AppError::UnprocessableEntity(
            "Repayment amount must be greater than 0".to_string(),
        ));
    }
    if repay_amount > balance_minor {
        return Err(AppError::BadRequest(format!(
            "Repayment amount ({}) exceeds outstanding balance ({})",
            repay_amount, balance_minor
        )));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ln_num = existing
        .get("loan_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let curr = existing
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");
    let new_balance = 0.max(balance_minor - repay_amount);
    let new_repaid = total_repaid_minor + repay_amount;
    let new_status = if new_balance == 0 {
        "PAID_OFF"
    } else {
        "ACTIVE"
    };

    let dt = payload
        .get("repayment_date")
        .or_else(|| payload.get("repaid_date"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());

    let notes = payload
        .get("notes")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("EMI / Repayment on loan #{}", ln_num));

    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let affected = tx
        .execute(
            "UPDATE employee_loans SET balance_minor = ?, total_repaid_minor = ?, status = ?, updated_at = (datetime('now')) \
             WHERE org_id = ? AND id = ? AND status = 'ACTIVE' AND balance_minor >= ?",
            vec![
                libsql::Value::Integer(new_balance),
                libsql::Value::Integer(new_repaid),
                libsql::Value::Text(new_status.to_string()),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(loan_id),
                libsql::Value::Integer(repay_amount),
            ],
        )
        .await?;
    if affected == 0 {
        return Err(AppError::Conflict(
            "Loan status or balance changed concurrently; reload and retry".to_string(),
        ));
    }
    tx.execute(
        "INSERT INTO employee_ledger ( \
            org_id, employee_id, entry_date, entry_type, amount_minor, \
            direction, reference_type, reference_id, notes, currency \
         ) VALUES (?, ?, ?, 'LOAN_REPAYMENT', ?, 'CREDIT', 'loan', ?, ?, ?)",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(emp_id),
            libsql::Value::Text(dt),
            libsql::Value::Integer(repay_amount),
            libsql::Value::Integer(loan_id),
            libsql::Value::Text(notes),
            libsql::Value::Text(curr.to_string()),
        ],
    )
    .await?;
    crate::db::emit_event(
        &tx,
        org_id,
        "loan.repaid",
        "employee_loans",
        loan_id,
        Some(&json!({
            "employee_id": emp_id,
            "repaid_minor": repay_amount,
            "new_balance_minor": new_balance,
            "new_status": new_status
        })),
        None,
    )
    .await?;
    tx.commit().await?;

    get_loan(db, org_id, loan_id).await
}

pub async fn delete_loan(db: &Connection, org_id: i64, loan_id: i64) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let existing = get_loan(&tx, org_id, loan_id).await?;
    if existing.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this request before deleting it.".into(),
        ));
    }
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "REQUESTED" {
        return Err(AppError::BadRequest(
            "Active or paid-off loans cannot be deleted to preserve financial audit trail"
                .to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let ln_num = existing
        .get("loan_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    tx.execute(
        "DELETE FROM employee_loans WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(loan_id),
        ],
    )
    .await?;
    emit_event(
        &tx,
        org_id,
        "loan.deleted",
        "employee_loans",
        loan_id,
        Some(&json!({
            "employee_id": emp_id,
            "loan_number": ln_num
        })),
        None,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

// =========================================================================
// Reimbursements
// =========================================================================

pub async fn list_reimbursements(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    status: Option<&str>,
    project_id: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from(
        "SELECT r.*, e.name AS employee_name, p.name AS project_name \
         FROM employee_reimbursements r \
         JOIN employees e ON e.id = r.employee_id \
         LEFT JOIN projects p ON p.id = r.project_id \
         WHERE r.org_id = ? AND r.archived_at IS NULL",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND r.employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(st) = status {
        if !st.trim().is_empty() {
            sql.push_str(" AND r.status = ?");
            params.push(libsql::Value::Text(st.to_string()));
        }
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND r.project_id = ?");
        params.push(libsql::Value::Integer(pid));
    }
    sql.push_str(" ORDER BY r.expense_date DESC, r.id DESC");

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(row_to_json(&r)?);
    }
    Ok(out)
}

pub async fn get_reimbursement(
    db: &Connection,
    org_id: i64,
    claim_id: i64,
) -> Result<Value, AppError> {
    let stmt = db
        .prepare("SELECT * FROM employee_reimbursements WHERE org_id = ? AND id = ?")
        .await?;
    let mut rows = stmt.query([org_id, claim_id]).await?;
    if let Some(r) = rows.next().await? {
        Ok(row_to_json(&r)?)
    } else {
        Err(AppError::ResourceNotFound)
    }
}

pub async fn save_reimbursement(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    claim_id: Option<i64>,
    payload: &Value,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let result =
        save_reimbursement_in_transaction(&tx, org_id, employee_id, claim_id, payload).await?;
    tx.commit().await?;
    Ok(result)
}

async fn save_reimbursement_in_transaction(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    claim_id: Option<i64>,
    payload: &Value,
) -> Result<Value, AppError> {
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    if let Some(pid) = payload.get("project_id").and_then(|v| v.as_i64()) {
        crate::db::verify_child(db, org_id, "projects", pid).await?;
    }
    if let Some(cid) = payload.get("contract_id").and_then(|v| v.as_i64()) {
        crate::db::verify_child(db, org_id, "contracts", cid).await?;
    }

    let expense_date = payload
        .get("expense_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let category = payload
        .get("category")
        .and_then(|v| v.as_str())
        .unwrap_or("TRAVEL");
    let amount_minor = payload
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let description = payload
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let receipt_url = payload
        .get("receipt_url")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let project_id = payload.get("project_id").and_then(|v| v.as_i64());
    let contract_id = payload.get("contract_id").and_then(|v| v.as_i64());
    let is_billable = payload
        .get("is_billable")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let mut meta = match payload.get("meta_json") {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_default(),
        _ => serde_json::Map::new(),
    };

    if let Some(t) = payload.get("title").and_then(|v| v.as_str()) {
        meta.entry("title".to_string()).or_insert_with(|| json!(t));
    }
    if let Some(c) = payload.get("currency").and_then(|v| v.as_str()) {
        meta.entry("currency".to_string())
            .or_insert_with(|| json!(c));
    }

    let curr = if let Some(c) = payload
        .get("currency")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        c.to_string()
    } else {
        get_employee_currency(db, org_id, employee_id).await?
    };

    let meta_str = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_string());
    let final_id: i64;

    if let Some(cid) = claim_id {
        let existing = get_reimbursement(db, org_id, cid).await?;
        require_active_financial_record(&existing)?;
        let status = existing
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if status == "APPROVED" || status == "PAID" {
            return Err(AppError::BadRequest(
                "Approved or paid reimbursement claims cannot be modified".to_string(),
            ));
        }

        let c_num = payload
            .get("claim_number")
            .and_then(|v| v.as_str())
            .unwrap_or_else(|| {
                existing
                    .get("claim_number")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
            });

        let mut uow = UnitOfWork::new(db, org_id);
        uow.add(
            "UPDATE employee_reimbursements SET \
                expense_date = ?, category = ?, amount_minor = ?, description = ?, \
                receipt_url = ?, project_id = ?, contract_id = ?, is_billable = ?, \
                currency = ?, meta_json = ?, updated_at = (datetime('now')) \
             WHERE org_id = ? AND id = ?",
            vec![
                libsql::Value::Text(expense_date.to_string()),
                libsql::Value::Text(category.to_string()),
                libsql::Value::Integer(amount_minor),
                libsql::Value::Text(description.to_string()),
                libsql::Value::Text(receipt_url.to_string()),
                project_id
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                contract_id
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Integer(if is_billable { 1 } else { 0 }),
                libsql::Value::Text(curr),
                libsql::Value::Text(meta_str),
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(cid),
            ],
        );
        uow.event(
            "reimbursement.updated",
            "employee_reimbursements",
            cid,
            json!({
                "employee_id": employee_id,
                "claim_number": c_num,
                "amount_minor": amount_minor
            }),
        );
        uow.commit_in_transaction().await?;
        final_id = cid;
    } else {
        let c_num = claim_employee_financial_number(
            db,
            org_id,
            "claim",
            payload.get("claim_number").and_then(Value::as_str),
        )
        .await?;

        let mut uow = UnitOfWork::new(db, org_id);
        let _step = uow.add(
            "INSERT INTO employee_reimbursements ( \
                org_id, employee_id, claim_number, expense_date, category, \
                amount_minor, description, receipt_url, project_id, contract_id, \
                is_billable, status, currency, meta_json \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)",
            vec![
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Text(c_num.clone()),
                libsql::Value::Text(expense_date.to_string()),
                libsql::Value::Text(category.to_string()),
                libsql::Value::Integer(amount_minor),
                libsql::Value::Text(description.to_string()),
                libsql::Value::Text(receipt_url.to_string()),
                project_id
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                contract_id
                    .map(libsql::Value::Integer)
                    .unwrap_or(libsql::Value::Null),
                libsql::Value::Integer(if is_billable { 1 } else { 0 }),
                libsql::Value::Text(curr),
                libsql::Value::Text(meta_str),
            ],
        );
        uow.event(
            "reimbursement.created",
            "employee_reimbursements",
            crate::db::uow::EntityId::Latest("employee_reimbursements"),
            json!({
                "employee_id": employee_id,
                "claim_number": c_num,
                "amount_minor": amount_minor,
                "category": category
            }),
        );
        final_id = uow.commit_in_transaction().await?;
    }

    get_reimbursement(db, org_id, final_id).await
}

pub async fn submit_reimbursement(
    db: &Connection,
    org_id: i64,
    claim_id: i64,
) -> Result<Value, AppError> {
    let existing = get_reimbursement(db, org_id, claim_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "DRAFT" && status != "REJECTED" {
        return Err(AppError::BadRequest(format!(
            "Claim in status {} cannot be submitted",
            status
        )));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let c_num = existing
        .get("claim_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE employee_reimbursements SET status = 'SUBMITTED', rejection_reason = '', updated_at = (datetime('now')) \
         WHERE org_id = ? AND id = ?",
        vec![libsql::Value::Integer(org_id), libsql::Value::Integer(claim_id)],
    );
    uow.event(
        "reimbursement.submitted",
        "employee_reimbursements",
        claim_id,
        json!({
            "employee_id": emp_id,
            "claim_number": c_num
        }),
    );
    uow.commit().await?;

    get_reimbursement(db, org_id, claim_id).await
}

pub async fn approve_reimbursement(
    db: &Connection,
    org_id: i64,
    claim_id: i64,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let existing = get_reimbursement(db, org_id, claim_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "SUBMITTED" {
        return Err(AppError::BadRequest(
            "Only submitted reimbursement claims can be approved".to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let c_num = existing
        .get("claim_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let amount_minor = existing
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let curr = existing
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");
    let desc = existing
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let today = Utc::now().format("%Y-%m-%d").to_string();

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE employee_reimbursements SET \
            status = 'APPROVED', approved_by_user_id = ?, approved_date = ?, \
            rejection_reason = '', updated_at = (datetime('now')) \
         WHERE org_id = ? AND id = ?",
        vec![
            user_id
                .map(libsql::Value::Integer)
                .unwrap_or(libsql::Value::Null),
            libsql::Value::Text(today.clone()),
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(claim_id),
        ],
    );
    uow.add(
        "INSERT INTO employee_ledger ( \
            org_id, employee_id, entry_date, entry_type, amount_minor, \
            direction, reference_type, reference_id, notes, currency \
         ) VALUES (?, ?, ?, 'EXPENSE_APPROVED', ?, 'CREDIT', 'reimbursement', ?, ?, ?)",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(emp_id),
            libsql::Value::Text(today),
            libsql::Value::Integer(amount_minor),
            libsql::Value::Integer(claim_id),
            libsql::Value::Text(format!("Claim #{} approved: {}", c_num, desc)),
            libsql::Value::Text(curr.to_string()),
        ],
    );
    uow.event(
        "reimbursement.approved",
        "employee_reimbursements",
        claim_id,
        json!({
            "employee_id": emp_id,
            "claim_number": c_num,
            "amount_minor": amount_minor
        }),
    );
    uow.commit().await?;

    get_reimbursement(db, org_id, claim_id).await
}

pub async fn reject_reimbursement(
    db: &Connection,
    org_id: i64,
    claim_id: i64,
    reason: Option<&str>,
) -> Result<Value, AppError> {
    let existing = get_reimbursement(db, org_id, claim_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "SUBMITTED" {
        return Err(AppError::BadRequest(
            "Only submitted reimbursement claims can be rejected".to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let c_num = existing
        .get("claim_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let reason_str = reason.unwrap_or("Claim rejected by management");

    let mut uow = UnitOfWork::new(db, org_id);
    uow.add(
        "UPDATE employee_reimbursements SET status = 'REJECTED', rejection_reason = ?, updated_at = (datetime('now')) \
         WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Text(reason_str.to_string()),
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(claim_id),
        ],
    );
    uow.event(
        "reimbursement.rejected",
        "employee_reimbursements",
        claim_id,
        json!({
            "employee_id": emp_id,
            "claim_number": c_num,
            "reason": reason_str
        }),
    );
    uow.commit().await?;

    get_reimbursement(db, org_id, claim_id).await
}

pub async fn pay_reimbursement(
    db: &Connection,
    org_id: i64,
    claim_id: i64,
    payload: &Value,
    user_id: Option<i64>,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let existing = get_reimbursement(&tx, org_id, claim_id).await?;
    require_active_financial_record(&existing)?;
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "APPROVED" {
        return Err(AppError::BadRequest(
            "Only approved reimbursement claims can be marked paid".to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let c_num = existing
        .get("claim_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let amount_minor = existing
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let curr = existing
        .get("currency")
        .and_then(|v| v.as_str())
        .unwrap_or("₹");
    let method = payload
        .get("payment_method")
        .and_then(|v| v.as_str())
        .unwrap_or("BANK_TRANSFER");
    let reference = payload
        .get("payment_reference")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let dt = payload
        .get("paid_date")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());

    let affected = tx.execute(
        "UPDATE employee_reimbursements SET \
            status = 'PAID', paid_date = ?, payment_method = ?, payment_reference = ?, updated_at = (datetime('now')) \
         WHERE org_id = ? AND id = ? AND status = 'APPROVED'",
        [
            libsql::Value::Text(dt.clone()),
            libsql::Value::Text(method.to_string()),
            libsql::Value::Text(reference.to_string()),
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(claim_id),
        ],
    ).await?;
    if affected != 1 {
        return Err(AppError::Conflict(
            "Reimbursement was modified concurrently".to_string(),
        ));
    }
    tx.execute(
        "INSERT INTO employee_ledger ( \
            org_id, employee_id, entry_date, entry_type, amount_minor, \
            direction, reference_type, reference_id, notes, currency \
         ) VALUES (?, ?, ?, 'REIMBURSEMENT_PAID', ?, 'DEBIT', 'reimbursement', ?, ?, ?)",
        [
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(emp_id),
            libsql::Value::Text(dt),
            libsql::Value::Integer(amount_minor),
            libsql::Value::Integer(claim_id),
            libsql::Value::Text(format!("Claim #{} settled via {}", c_num, method)),
            libsql::Value::Text(curr.to_string()),
        ],
    )
    .await?;
    crate::db::events::emit_event(
        &tx,
        org_id,
        "reimbursement.paid",
        "employee_reimbursements",
        claim_id,
        Some(&json!({
            "employee_id": emp_id,
            "claim_number": c_num,
            "amount_minor": amount_minor,
            "payment_method": method
        })),
        user_id,
    )
    .await?;
    tx.commit().await?;

    get_reimbursement(db, org_id, claim_id).await
}

pub async fn delete_reimbursement(
    db: &Connection,
    org_id: i64,
    claim_id: i64,
) -> Result<(), AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let existing = get_reimbursement(&tx, org_id, claim_id).await?;
    if existing.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this request before deleting it.".into(),
        ));
    }
    let status = existing
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if status != "DRAFT" {
        return Err(AppError::BadRequest(
            "Paid reimbursements cannot be deleted to preserve financial audit trail".to_string(),
        ));
    }

    let emp_id = existing
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let c_num = existing
        .get("claim_number")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    tx.execute(
        "DELETE FROM employee_reimbursements WHERE org_id = ? AND id = ?",
        vec![
            libsql::Value::Integer(org_id),
            libsql::Value::Integer(claim_id),
        ],
    )
    .await?;
    emit_event(
        &tx,
        org_id,
        "reimbursement.deleted",
        "employee_reimbursements",
        claim_id,
        Some(&json!({
            "employee_id": emp_id,
            "claim_number": c_num
        })),
        None,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

// =========================================================================
// Ledger & Financial Summary
// =========================================================================

pub async fn list_employee_ledger(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<Vec<Value>, AppError> {
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let emp_curr = get_employee_currency(db, org_id, employee_id).await?;

    let stmt = db
        .prepare("SELECT * FROM employee_ledger WHERE org_id = ? AND employee_id = ? ORDER BY entry_date ASC, id ASC")
        .await
        ?;
    let mut rows = stmt.query([org_id, employee_id]).await?;

    let mut running: i64 = 0;
    let mut entries = Vec::new();

    while let Some(r) = rows.next().await? {
        let mut map = row_to_json_map(&r)?;
        let amt = map
            .get("amount_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let direction = map.get("direction").and_then(|v| v.as_str()).unwrap_or("");

        if direction == "DEBIT" {
            running += amt;
        } else if direction == "CREDIT" {
            running -= amt;
        }

        if !map.contains_key("currency")
            || map
                .get("currency")
                .and_then(|v| v.as_str())
                .map(|s| s.is_empty())
                .unwrap_or(true)
        {
            map.insert("currency".to_string(), json!(emp_curr));
        }
        map.insert("balance_after_minor".to_string(), json!(running));
        entries.push(Value::Object(map));
    }

    entries.reverse();
    Ok(entries)
}

pub async fn get_employee_financial_summary(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
) -> Result<Value, AppError> {
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    let adv_stmt = db
        .prepare("SELECT COALESCE(SUM(amount_minor - repaid_amount_minor), 0) AS total_adv, COUNT(*) AS cnt FROM employee_advances WHERE org_id = ? AND employee_id = ? AND status = 'DISBURSED'")
        .await
        ?;
    let mut adv_rows = adv_stmt.query([org_id, employee_id]).await?;
    let (tot_adv, active_adv_count): (i64, i64) = if let Some(r) = adv_rows.next().await? {
        (r.get(0).unwrap_or(0), r.get(1).unwrap_or(0))
    } else {
        (0, 0)
    };

    let loan_stmt = db
        .prepare("SELECT COALESCE(SUM(balance_minor), 0) AS total_loan, COUNT(*) AS cnt FROM employee_loans WHERE org_id = ? AND employee_id = ? AND status = 'ACTIVE'")
        .await
        ?;
    let mut loan_rows = loan_stmt.query([org_id, employee_id]).await?;
    let (tot_loan, active_loan_count): (i64, i64) = if let Some(r) = loan_rows.next().await? {
        (r.get(0).unwrap_or(0), r.get(1).unwrap_or(0))
    } else {
        (0, 0)
    };

    let reim_stmt = db
        .prepare("SELECT COALESCE(SUM(amount_minor), 0) AS total_reim, COUNT(*) AS cnt FROM employee_reimbursements WHERE org_id = ? AND employee_id = ? AND status = 'APPROVED'")
        .await
        ?;
    let mut reim_rows = reim_stmt.query([org_id, employee_id]).await?;
    let (tot_reim, pending_reim_count): (i64, i64) = if let Some(r) = reim_rows.next().await? {
        (r.get(0).unwrap_or(0), r.get(1).unwrap_or(0))
    } else {
        (0, 0)
    };

    let req_adv_stmt = db.prepare("SELECT COUNT(*) AS c FROM employee_advances WHERE org_id = ? AND employee_id = ? AND status = 'REQUESTED'").await?;
    let mut req_adv_rows = req_adv_stmt.query([org_id, employee_id]).await?;
    let req_adv_count: i64 = if let Some(r) = req_adv_rows.next().await? {
        r.get(0).unwrap_or(0)
    } else {
        0
    };

    let req_loan_stmt = db.prepare("SELECT COUNT(*) AS c FROM employee_loans WHERE org_id = ? AND employee_id = ? AND status = 'REQUESTED'").await?;
    let mut req_loan_rows = req_loan_stmt.query([org_id, employee_id]).await?;
    let req_loan_count: i64 = if let Some(r) = req_loan_rows.next().await? {
        r.get(0).unwrap_or(0)
    } else {
        0
    };

    let req_reim_stmt = db.prepare("SELECT COUNT(*) AS c FROM employee_reimbursements WHERE org_id = ? AND employee_id = ? AND status = 'SUBMITTED'").await?;
    let mut req_reim_rows = req_reim_stmt.query([org_id, employee_id]).await?;
    let req_reim_count: i64 = if let Some(r) = req_reim_rows.next().await? {
        r.get(0).unwrap_or(0)
    } else {
        0
    };

    let net_receivable = (tot_adv + tot_loan) - tot_reim;
    let pending_requests = req_adv_count + req_loan_count + req_reim_count;

    Ok(json!({
        "employee_id": employee_id,
        "total_advance_balance_minor": tot_adv,
        "active_advances_count": active_adv_count,
        "total_loan_balance_minor": tot_loan,
        "active_loans_count": active_loan_count,
        "total_pending_reimbursement_minor": tot_reim,
        "pending_reimbursements_count": pending_reim_count,
        "net_receivable_minor": net_receivable,
        "pending_requests_count": pending_requests,
    }))
}

fn finance_archive_table(
    kind: &str,
) -> Result<(&'static str, &'static str, &'static str), AppError> {
    match kind {
        "advances" => Ok(("employee_advances", "advance_number", "REQUESTED")),
        "loans" => Ok(("employee_loans", "loan_number", "REQUESTED")),
        "reimbursements" => Ok(("employee_reimbursements", "claim_number", "DRAFT")),
        _ => Err(AppError::NotFound),
    }
}

fn require_active_financial_record(record: &Value) -> Result<(), AppError> {
    if record
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this record before changing it.".into(),
        ));
    }
    Ok(())
}

pub async fn set_financial_record_archived(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    kind: &str,
    id: i64,
    archived: bool,
) -> Result<Value, AppError> {
    let (table, _, _) = finance_archive_table(kind)?;
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let mut rows = tx
        .query(
            &format!("SELECT * FROM {table} WHERE org_id = ? AND id = ?"),
            [org_id, id],
        )
        .await?;
    let record = match rows.next().await? {
        Some(row) => row_to_json(&row)?,
        None => return Err(AppError::ResourceNotFound),
    };
    drop(rows);
    let already_archived = record
        .get("archived_at")
        .is_some_and(|value| !value.is_null());
    if already_archived == archived {
        return Err(AppError::Conflict(
            "Record is already in the requested state.".into(),
        ));
    }
    let statement = if archived {
        format!(
            "UPDATE {table} SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ?"
        )
    } else {
        format!(
            "UPDATE {table} SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?"
        )
    };
    tx.execute(&statement, [org_id, id]).await?;
    emit_event(
        &tx,
        org_id,
        if archived {
            "employee_finance.archived"
        } else {
            "employee_finance.restored"
        },
        table,
        id,
        Some(&json!({"kind": kind})),
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    let mut rows = db
        .query(
            &format!("SELECT * FROM {table} WHERE org_id = ? AND id = ?"),
            [org_id, id],
        )
        .await?;
    match rows.next().await? {
        Some(row) => row_to_json(&row),
        None => Err(AppError::ResourceNotFound),
    }
}

pub async fn list_archived_financial_records(
    db: &Connection,
    org_id: i64,
    kind: &str,
) -> Result<Vec<Value>, AppError> {
    let (table, number, _) = finance_archive_table(kind)?;
    let sql = format!(
        "SELECT f.id, f.{number} AS reference, f.status, e.name AS employee_name FROM {table} f JOIN employees e ON e.id = f.employee_id AND e.org_id = f.org_id WHERE f.org_id = ? AND f.archived_at IS NOT NULL ORDER BY f.archived_at DESC, f.id DESC"
    );
    let mut rows = db.query(&sql, [org_id]).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    Ok(records)
}
