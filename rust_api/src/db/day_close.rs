use chrono::Utc;
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue, json};

use crate::db::events::emit_event;
use crate::error::AppError;

pub const METHODS: [&str; 4] = ["cash", "upi", "card", "bank"];
pub const DAY_CLOSED: &str = "This day is closed; ask an owner or admin to reopen it";
pub const ALREADY_CLOSED: &str = "This day is already closed";
pub const NOT_CLOSED: &str = "This day is not closed";
pub const FUTURE_DAY: &str = "You can only close today or an earlier day";
pub const NOTHING_COUNTED: &str = "Enter the counted amount for at least one payment method";
pub const CASHIER_TODAY_ONLY: &str = "A cashier can only see today's totals";

/// 409 Conflict when calendar day of entry_date has been closed (status 'closed').
pub async fn ensure_day_open(
    conn: &Connection,
    org_id: i64,
    entry_date: Option<&str>,
) -> Result<(), AppError> {
    let day = entry_date.unwrap_or("").trim();
    if day.is_empty() {
        return Ok(());
    }
    let day_str: String = day.chars().take(10).collect();

    let mut rows = match conn
        .query(
            "SELECT 1 FROM day_closes WHERE org_id = ? AND close_date = ? AND status = 'closed'",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(day_str)],
        )
        .await
    {
        Ok(r) => r,
        Err(err) => {
            let s = err.to_string();
            if s.contains("no such table") {
                return Ok(());
            }
            return Err(AppError::Database(err));
        }
    };

    if rows.next().await?.is_some() {
        return Err(AppError::Conflict(DAY_CLOSED.to_string()));
    }
    Ok(())
}

pub fn get_today_str() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

pub fn add_days_str(day_str: &str, days: i64) -> String {
    if let Ok(d) = chrono::NaiveDate::parse_from_str(day_str, "%Y-%m-%d") {
        (d + chrono::Duration::days(days))
            .format("%Y-%m-%d")
            .to_string()
    } else {
        day_str.to_string()
    }
}

pub async fn org_currency_and_today(
    conn: &Connection,
    org_id: i64,
) -> Result<(String, String), AppError> {
    let mut rows = conn
        .query(
            "SELECT currency FROM orgs WHERE id = ?",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let cur = if let Some(r) = rows.next().await? {
        r.get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_else(|| "USD".to_string())
    } else {
        "USD".to_string()
    };
    Ok((cur, get_today_str()))
}

pub async fn expected_figures(
    conn: &Connection,
    org_id: i64,
    currency: &str,
    day: &str,
) -> Result<JsonValue, AppError> {
    let next_day = add_days_str(day, 1);

    // Sales total and cash sales total
    let mut sales_rows = conn
        .query(
            "SELECT COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total, \
             COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM account_entries p WHERE p.org_id = e.org_id AND p.entry_type = 'PAYMENT' AND p.related_entry_id = e.id AND p.client_id = e.client_id AND p.currency = e.currency AND p.status = e.status) THEN e.amount_minor ELSE 0 END), 0) AS cash_total \
             FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'SALE' AND e.status = 'active' AND e.currency = ? \
             AND e.entry_date >= ? AND e.entry_date < ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.to_string()),
                LibsqlValue::Text(day.to_string()),
                LibsqlValue::Text(next_day.clone()),
            ],
        )
        .await?;

    let (sale_count, sale_total, cash_total) = if let Some(r) = sales_rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?.as_integer().copied().unwrap_or(0),
            r.get_value(2)?.as_integer().copied().unwrap_or(0),
        )
    } else {
        (0, 0, 0)
    };

    // Received payments
    let mut recv_rows = conn
        .query(
            "SELECT LOWER(COALESCE(e.method, '')) AS method, \
             CASE WHEN EXISTS (SELECT 1 FROM account_entries s WHERE s.org_id = e.org_id AND s.id = e.related_entry_id \
             AND s.entry_type = 'SALE' AND s.client_id = e.client_id AND s.status = 'active') THEN 1 ELSE 0 END AS linked, \
             COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total \
             FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'PAYMENT' AND e.status = 'active' AND e.currency = ? \
             AND e.entry_date >= ? AND e.entry_date < ? GROUP BY method, linked",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.to_string()),
                LibsqlValue::Text(day.to_string()),
                LibsqlValue::Text(next_day.clone()),
            ],
        )
        .await?;

    let mut method_map: std::collections::HashMap<String, JsonValue> =
        std::collections::HashMap::new();
    for m in METHODS {
        method_map.insert(
            m.to_string(),
            json!({
                "method": m,
                "received_minor": 0,
                "from_sales_minor": 0,
                "from_payments_minor": 0,
                "refunded_minor": 0,
                "expected_minor": 0,
                "payments_count": 0,
                "refunds_count": 0
            }),
        );
    }

    let mut unclassified_minor = 0_i64;
    let mut unclassified_count = 0_i64;

    while let Some(r) = recv_rows.next().await? {
        let m = r
            .get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let linked = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let n = r.get_value(2)?.as_integer().copied().unwrap_or(0);
        let total = r.get_value(3)?.as_integer().copied().unwrap_or(0);

        if let Some(entry) = method_map.get_mut(&m) {
            let obj = entry.as_object_mut().unwrap();
            let cur_recv = obj
                .get("received_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let cur_n = obj
                .get("payments_count")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            obj.insert("received_minor".to_string(), json!(cur_recv + total));
            obj.insert("payments_count".to_string(), json!(cur_n + n));
            if linked != 0 {
                let from_sales = obj
                    .get("from_sales_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                obj.insert("from_sales_minor".to_string(), json!(from_sales + total));
            } else {
                let from_pay = obj
                    .get("from_payments_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                obj.insert("from_payments_minor".to_string(), json!(from_pay + total));
            }
        } else {
            unclassified_minor += total;
            unclassified_count += n;
        }
    }

    // Refunded
    let mut ref_rows = conn
        .query(
            "SELECT LOWER(COALESCE(e.method, '')) AS method, COUNT(*) AS n, COALESCE(SUM(e.amount_minor), 0) AS total \
             FROM account_entries e WHERE e.org_id = ? AND e.entry_type = 'REFUND' AND e.status = 'active' AND e.currency = ? \
             AND e.entry_date >= ? AND e.entry_date < ? GROUP BY method",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.to_string()),
                LibsqlValue::Text(day.to_string()),
                LibsqlValue::Text(next_day.clone()),
            ],
        )
        .await?;

    while let Some(r) = ref_rows.next().await? {
        let m = r
            .get_value(0)?
            .as_text()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let n = r.get_value(1)?.as_integer().copied().unwrap_or(0);
        let total = r.get_value(2)?.as_integer().copied().unwrap_or(0);

        if let Some(entry) = method_map.get_mut(&m) {
            let obj = entry.as_object_mut().unwrap();
            let cur_ref = obj
                .get("refunded_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let cur_n = obj
                .get("refunds_count")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            obj.insert("refunded_minor".to_string(), json!(cur_ref + total));
            obj.insert("refunds_count".to_string(), json!(cur_n + n));
        } else {
            unclassified_minor -= total;
            unclassified_count += n;
        }
    }

    // Returns
    let mut return_rows = conn
        .query(
            "SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total \
             FROM account_entries WHERE org_id = ? AND entry_type = 'RETURN' AND status = 'active' AND currency = ? \
             AND entry_date >= ? AND entry_date < ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.to_string()),
                LibsqlValue::Text(day.to_string()),
                LibsqlValue::Text(next_day.clone()),
            ],
        )
        .await?;

    let (return_count, return_total) = if let Some(r) = return_rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?.as_integer().copied().unwrap_or(0),
        )
    } else {
        (0, 0)
    };

    // Voided
    let mut void_rows = conn
        .query(
            "SELECT COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS total FROM account_entries e \
             WHERE e.org_id = ? AND e.status = 'void' AND e.currency = ? AND e.entry_date >= ? AND e.entry_date < ? \
             AND NOT (e.entry_type IN ('PAYMENT', 'REFUND') AND EXISTS (SELECT 1 FROM account_entries r \
             WHERE r.org_id = e.org_id AND r.id = e.related_entry_id AND r.status = 'void' AND r.client_id = e.client_id))",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(currency.to_string()),
                LibsqlValue::Text(day.to_string()),
                LibsqlValue::Text(next_day),
            ],
        )
        .await?;

    let (void_count, void_total) = if let Some(r) = void_rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?.as_integer().copied().unwrap_or(0),
        )
    } else {
        (0, 0)
    };

    let mut methods_arr = Vec::new();
    let mut tot_received = 0_i64;
    let mut tot_refunded = 0_i64;
    let mut tot_expected = 0_i64;
    let mut expected_cash = 0_i64;

    let cash_expenses_minor = if crate::db::table_columns(conn, "expenses")
        .await
        .map(|cols| cols.contains("amount_minor"))
        .unwrap_or(false)
    {
        let mut exp_rows = conn
            .query(
                "SELECT COALESCE(SUM(amount_minor), 0) FROM expenses \
                 WHERE org_id = ? AND source = 'day_close' AND status = 'POSTED' \
                 AND payment_method = 'cash' AND currency = ? AND expense_date = ?",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(currency.to_string()),
                    LibsqlValue::Text(day.to_string()),
                ],
            )
            .await?;
        if let Some(r) = exp_rows.next().await? {
            r.get_value(0)?.as_integer().copied().unwrap_or(0)
        } else {
            0
        }
    } else {
        0
    };

    for m in METHODS {
        let mut entry = method_map.remove(m).unwrap();
        let obj = entry.as_object_mut().unwrap();
        let rec = obj
            .get("received_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let ref_amt = obj
            .get("refunded_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let exp = if m == "cash" {
            rec - ref_amt - cash_expenses_minor
        } else {
            rec - ref_amt
        };
        obj.insert("expected_minor".to_string(), json!(exp));

        tot_received += rec;
        tot_refunded += ref_amt;
        tot_expected += exp;
        if m == "cash" {
            expected_cash = exp;
        }
        methods_arr.push(entry);
    }

    Ok(json!({
        "sales": {
            "count": sale_count,
            "total_minor": sale_total,
            "cash_sales_minor": cash_total,
            "credit_sales_minor": sale_total - cash_total
        },
        "returns": {
            "count": return_count,
            "total_minor": return_total
        },
        "voided": {
            "count": void_count,
            "total_minor": void_total
        },
        "methods": methods_arr,
        "totals": {
            "received_minor": tot_received,
            "refunded_minor": tot_refunded,
            "expected_minor": tot_expected,
            "cash_expenses_minor": cash_expenses_minor,
            "unclassified_minor": unclassified_minor
        },
        "unclassified_count": unclassified_count,
        "cash_expenses_minor": cash_expenses_minor,
        "expected_cash_minor": expected_cash
    }))
}

fn parse_json_dict(val: Option<&JsonValue>) -> Map<String, JsonValue> {
    match val {
        Some(JsonValue::Object(map)) => map.clone(),
        Some(JsonValue::String(s)) => serde_json::from_str::<JsonValue>(s)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        _ => Map::new(),
    }
}

pub fn close_view(row: &serde_json::Value) -> JsonValue {
    let variance = parse_json_dict(row.get("variance_json"));
    let variance_total: i64 = variance.values().map(|v| v.as_i64().unwrap_or(0)).sum();

    json!({
        "id": row.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
        "close_date": row.get("close_date").and_then(|v| v.as_str()).unwrap_or(""),
        "status": row.get("status").and_then(|v| v.as_str()).unwrap_or(""),
        "expected": parse_json_dict(row.get("expected_json")),
        "counted": parse_json_dict(row.get("counted_json")),
        "variance": variance,
        "variance_total_minor": variance_total,
        "note": row.get("note").and_then(|v| v.as_str()).unwrap_or(""),
        "closed_by_user_id": row.get("closed_by_user_id"),
        "closed_by_name": row.get("closed_by_name").and_then(|v| v.as_str()).unwrap_or(""),
        "closed_at": row.get("closed_at"),
        "reopened_by_user_id": row.get("reopened_by_user_id"),
        "reopened_by_name": row.get("reopened_by_name").and_then(|v| v.as_str()).unwrap_or(""),
        "reopened_at": row.get("reopened_at"),
        "reopen_reason": row.get("reopen_reason").and_then(|v| v.as_str()).unwrap_or("")
    })
}

pub async fn get_daily_close(
    conn: &Connection,
    org_id: i64,
    requested: Option<&str>,
    role: Option<&str>,
) -> Result<JsonValue, AppError> {
    let (currency, today) = org_currency_and_today(conn, org_id).await?;
    let day = requested.unwrap_or(&today);

    if role == Some("cashier") && day != today {
        return Err(AppError::CustomForbidden(CASHIER_TODAY_ONLY.to_string()));
    }

    let mut figures = expected_figures(conn, org_id, &currency, day).await?;

    let mut close_rows = conn
        .query(
            "SELECT d.*, u.display_name AS closed_by_name, r.display_name AS reopened_by_name \
             FROM day_closes d \
             LEFT JOIN users u ON u.id = d.closed_by_user_id \
             LEFT JOIN users r ON r.id = d.reopened_by_user_id \
             WHERE d.org_id = ? AND d.close_date = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(day.to_string()),
            ],
        )
        .await?;

    let close_row = if let Some(r) = close_rows.next().await? {
        Some(crate::db::row::row_to_json(&r)?)
    } else {
        None
    };

    let is_locked = close_row
        .as_ref()
        .and_then(|r| r.get("status").and_then(|s| s.as_str()))
        == Some("closed");

    let close_obj = if role == Some("cashier") {
        JsonValue::Null
    } else {
        close_row
            .as_ref()
            .map(close_view)
            .unwrap_or(JsonValue::Null)
    };

    let obj = figures.as_object_mut().unwrap();
    obj.insert("date".to_string(), json!(day));
    obj.insert("today".to_string(), json!(today));
    obj.insert("is_today".to_string(), json!(day == today));
    obj.insert("is_future".to_string(), json!(day > today.as_str()));
    obj.insert("currency".to_string(), json!(currency));
    obj.insert("locked".to_string(), json!(is_locked));
    obj.insert("close".to_string(), close_obj);

    Ok(figures)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CountedPayload {
    pub cash: Option<i64>,
    pub upi: Option<i64>,
    pub card: Option<i64>,
    pub bank: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayClosePayload {
    pub date: String,
    pub counted: CountedPayload,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayReopenPayload {
    pub reason: String,
}

pub async fn close_day(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    payload: DayClosePayload,
) -> Result<JsonValue, AppError> {
    let (currency, today) = org_currency_and_today(conn, org_id).await?;
    let day = &payload.date;

    if day > &today {
        return Err(AppError::UnprocessableEntity(FUTURE_DAY.to_string()));
    }

    let mut counted_map = Map::new();
    if let Some(c) = payload.counted.cash {
        counted_map.insert("cash".to_string(), json!(c));
    }
    if let Some(c) = payload.counted.upi {
        counted_map.insert("upi".to_string(), json!(c));
    }
    if let Some(c) = payload.counted.card {
        counted_map.insert("card".to_string(), json!(c));
    }
    if let Some(c) = payload.counted.bank {
        counted_map.insert("bank".to_string(), json!(c));
    }

    if counted_map.is_empty() {
        return Err(AppError::UnprocessableEntity(NOTHING_COUNTED.to_string()));
    }

    // Check existing
    let mut exist_rows = conn
        .query(
            "SELECT id, status FROM day_closes WHERE org_id = ? AND close_date = ?",
            [LibsqlValue::Integer(org_id), LibsqlValue::Text(day.clone())],
        )
        .await?;

    let existing = if let Some(r) = exist_rows.next().await? {
        Some((
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
        ))
    } else {
        None
    };

    if let Some((_, ref status)) = existing {
        if status == "closed" {
            return Err(AppError::Conflict(ALREADY_CLOSED.to_string()));
        }
    }

    let figures = expected_figures(conn, org_id, &currency, day).await?;
    let methods_arr = figures
        .get("methods")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut expected_map = Map::new();
    for m in &methods_arr {
        let name = m.get("method").and_then(|v| v.as_str()).unwrap_or("");
        let exp = m
            .get("expected_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        expected_map.insert(name.to_string(), json!(exp));
    }

    let mut variance_map = Map::new();
    for (k, v) in &counted_map {
        let cnt = v.as_i64().unwrap_or(0);
        let exp = expected_map.get(k).and_then(|x| x.as_i64()).unwrap_or(0);
        variance_map.insert(k.clone(), json!(cnt - exp));
    }

    let expected_str = serde_json::to_string(&expected_map).unwrap_or_else(|_| "{}".to_string());
    let counted_str = serde_json::to_string(&counted_map).unwrap_or_else(|_| "{}".to_string());
    let variance_str = serde_json::to_string(&variance_map).unwrap_or_else(|_| "{}".to_string());

    let close_id = if let Some((id, _)) = existing {
        conn.execute(
            "UPDATE day_closes SET status = 'closed', expected_json = ?, counted_json = ?, \
             variance_json = ?, note = ?, closed_by_user_id = ?, closed_at = datetime('now'), \
             updated_at = datetime('now') WHERE org_id = ? AND id = ?",
            [
                LibsqlValue::Text(expected_str),
                LibsqlValue::Text(counted_str),
                LibsqlValue::Text(variance_str),
                LibsqlValue::Text(payload.note.trim().to_string()),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(id),
            ],
        )
        .await?;
        id
    } else {
        let stmt = conn
            .prepare(
                "INSERT INTO day_closes (org_id, close_date, expected_json, counted_json, \
                 variance_json, note, status, closed_by_user_id, closed_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, 'closed', ?, datetime('now'), datetime('now'))",
            )
            .await?;

        stmt.query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Text(day.clone()),
            LibsqlValue::Text(expected_str),
            LibsqlValue::Text(counted_str),
            LibsqlValue::Text(variance_str),
            LibsqlValue::Text(payload.note.trim().to_string()),
            user_id
                .map(LibsqlValue::Integer)
                .unwrap_or(LibsqlValue::Null),
        ])
        .await?;

        conn.last_insert_rowid()
    };

    let event_payload = json!({
        "close_date": day,
        "expected": expected_map,
        "counted": counted_map,
        "variance": variance_map
    });

    emit_event(
        conn,
        org_id,
        "day.closed",
        "day_closes",
        close_id,
        Some(&event_payload),
        user_id,
    )
    .await?;

    get_daily_close(conn, org_id, Some(day), None).await
}

pub async fn reopen_day(
    conn: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    close_date: &str,
    payload: DayReopenPayload,
) -> Result<JsonValue, AppError> {
    let day = close_date.trim();
    let reason = payload.reason.trim();
    if reason.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "reason is required".to_string(),
        ));
    }

    let mut rows = conn
        .query(
            "SELECT id, status FROM day_closes WHERE org_id = ? AND close_date = ?",
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Text(day.to_string()),
            ],
        )
        .await?;

    let (id, status) = if let Some(r) = rows.next().await? {
        (
            r.get_value(0)?.as_integer().copied().unwrap_or(0),
            r.get_value(1)?
                .as_text()
                .map(|s| s.to_string())
                .unwrap_or_default(),
        )
    } else {
        return Err(AppError::ResourceNotFound);
    };

    if status != "closed" {
        return Err(AppError::Conflict(NOT_CLOSED.to_string()));
    }

    conn.execute(
        "UPDATE day_closes SET status = 'reopened', reopened_by_user_id = ?, reopened_at = datetime('now'), \
         reopen_reason = ?, updated_at = datetime('now') WHERE org_id = ? AND id = ?",
        [
            user_id.map(LibsqlValue::Integer).unwrap_or(LibsqlValue::Null),
            LibsqlValue::Text(reason.to_string()),
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(id),
        ],
    )
    .await?;

    let event_payload = json!({
        "close_date": day,
        "reason": reason
    });

    emit_event(
        conn,
        org_id,
        "day.reopened",
        "day_closes",
        id,
        Some(&event_payload),
        user_id,
    )
    .await?;

    get_daily_close(conn, org_id, Some(day), None).await
}

pub async fn list_closes(
    conn: &Connection,
    org_id: i64,
    date_from: Option<&str>,
    date_to: Option<&str>,
    limit: usize,
    offset: usize,
) -> Result<JsonValue, AppError> {
    if let (Some(f), Some(t)) = (date_from, date_to) {
        if f > t {
            return Err(AppError::UnprocessableEntity(
                "from cannot be after to".to_string(),
            ));
        }
    }

    let mut conditions = vec!["d.org_id = ?".to_string()];
    let mut params = vec![LibsqlValue::Integer(org_id)];

    if let Some(f) = date_from {
        if !f.trim().is_empty() {
            conditions.push("d.close_date >= ?".to_string());
            params.push(LibsqlValue::Text(f.to_string()));
        }
    }

    if let Some(t) = date_to {
        if !t.trim().is_empty() {
            conditions.push("d.close_date <= ?".to_string());
            params.push(LibsqlValue::Text(t.to_string()));
        }
    }

    let where_clause = conditions.join(" AND ");

    let count_sql = format!("SELECT COUNT(*) FROM day_closes d WHERE {}", where_clause);
    let mut count_rows = conn.query(&count_sql, params.clone()).await?;
    let total = if let Some(r) = count_rows.next().await? {
        r.get_value(0)?.as_integer().copied().unwrap_or(0)
    } else {
        0
    };

    let select_sql = format!(
        "SELECT d.*, u.display_name AS closed_by_name, r.display_name AS reopened_by_name \
         FROM day_closes d \
         LEFT JOIN users u ON u.id = d.closed_by_user_id \
         LEFT JOIN users r ON r.id = d.reopened_by_user_id \
         WHERE {} ORDER BY d.close_date DESC, d.id DESC LIMIT ? OFFSET ?",
        where_clause
    );

    let mut query_params = params;
    query_params.push(LibsqlValue::Integer(limit as i64));
    query_params.push(LibsqlValue::Integer(offset as i64));

    let mut rows = conn.query(&select_sql, query_params).await?;
    let mut data = Vec::new();

    while let Some(r) = rows.next().await? {
        let json_row = crate::db::row::row_to_json(&r)?;
        data.push(close_view(&json_row));
    }

    Ok(json!({
        "data": data,
        "total": total,
        "limit": limit,
        "offset": offset
    }))
}
