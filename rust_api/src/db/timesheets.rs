use chrono::{Datelike, Duration, NaiveDate, Utc};
use std::collections::{HashMap, HashSet};

use libsql::{Connection, TransactionBehavior, Value as LibsqlValue};
use serde_json::{Value, json};

use crate::db::row::{row_to_json, row_to_json_map};
use crate::db::uow::UnitOfWork;
use crate::error::AppError;

/// Integer division rounding ties (`2 * remainder >= denominator`) half away from zero.
pub fn round_div_half_away(num: i128, den: i128) -> i64 {
    if den == 0 {
        return 0;
    }
    let (n, d) = if den < 0 { (-num, -den) } else { (num, den) };
    let sign: i128 = if n < 0 { -1 } else { 1 };
    let abs_n = n.abs();
    let q = abs_n / d;
    let r = abs_n % d;
    let rounded = if r * 2 >= d { q + 1 } else { q };
    (sign * rounded) as i64
}

pub fn working_days_in_month(year: i32, month: u32, work_days_of_week: &[u32]) -> i64 {
    let mut count = 0_i64;
    for day in 1..=31 {
        let Some(date) = NaiveDate::from_ymd_opt(year, month, day) else {
            break;
        };
        let wd = date.weekday().num_days_from_monday();
        if work_days_of_week.contains(&wd) {
            count += 1;
        }
    }
    count.max(1)
}

pub async fn timesheet_columns(db: &Connection) -> Result<HashSet<String>, AppError> {
    let stmt = db.prepare("PRAGMA table_info(timesheets)").await?;
    let mut rows = stmt.query(()).await?;
    let mut cols = HashSet::new();
    while let Some(r) = rows.next().await? {
        if let Ok(name) = r.get::<String>(1) {
            cols.insert(name);
        }
    }
    Ok(cols)
}

#[derive(Clone, Debug)]
pub struct PendingTimeEntry {
    pub employee_id: i64,
    pub work_date: String,
    pub project_id: Option<i64>,
    pub window: Option<(i64, i64)>,
}

fn parse_hhmm(raw: &str) -> Result<i64, AppError> {
    let trimmed = raw.trim();
    let mut parts = trimmed.split(':');
    let h_str = parts.next().unwrap_or("");
    let m_str = parts.next().unwrap_or("");
    if parts.next().is_some() || h_str.is_empty() || m_str.is_empty() {
        return Err(AppError::BadRequest(format!(
            "Invalid time format '{raw}'; expected HH:MM"
        )));
    }
    let h: i64 = h_str
        .parse()
        .map_err(|_| AppError::BadRequest(format!("Invalid time hour in '{raw}'")))?;
    let m: i64 = m_str
        .parse()
        .map_err(|_| AppError::BadRequest(format!("Invalid time minute in '{raw}'")))?;
    if !(0..=23).contains(&h) || !(0..=59).contains(&m) {
        return Err(AppError::BadRequest(format!(
            "Time '{raw}' out of range (00:00-23:59)"
        )));
    }
    Ok(h * 60 + m)
}

fn parse_time_window(
    start_time: Option<&str>,
    end_time: Option<&str>,
) -> Result<Option<(i64, i64)>, AppError> {
    let st = start_time.map(str::trim).filter(|s| !s.is_empty());
    let et = end_time.map(str::trim).filter(|s| !s.is_empty());
    match (st, et) {
        (None, None) => Ok(None),
        (Some(_), None) | (None, Some(_)) => Err(AppError::BadRequest(
            "Both start_time and end_time must be provided together".to_string(),
        )),
        (Some(s), Some(e)) => {
            let s_min = parse_hhmm(s)?;
            let mut e_min = parse_hhmm(e)?;
            if e_min <= s_min {
                e_min += 24 * 60;
            }
            Ok(Some((s_min, e_min)))
        }
    }
}

async fn check_overlap_and_duplicate(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    project_id: Option<i64>,
    new_window: Option<(i64, i64)>,
    batch: &BatchContext,
    exclude_ids: &HashSet<i64>,
) -> Result<(), AppError> {
    let check_pair = |ex_pid: Option<i64>, ex_win: Option<(i64, i64)>| -> Result<(), AppError> {
        match (ex_win, new_window) {
            (Some((s1, e1)), Some((s2, e2))) => {
                if s1 < e2 && s2 < e1 {
                    return Err(AppError::Conflict(format!(
                        "Overlapping time entry for worker on {work_date}."
                    )));
                }
            }
            _ => {
                if project_id.is_some() || ex_pid.is_some() {
                    if project_id == ex_pid {
                        return Err(AppError::Conflict(format!(
                            "Duplicate time entry for worker on {work_date} for the same project."
                        )));
                    }
                    return Err(AppError::Conflict(format!(
                        "Worker already has a time entry on {work_date} for another project; provide non-overlapping start_time and end_time to split a day across projects."
                    )));
                }
            }
        }
        Ok(())
    };

    let stmt = db
        .prepare(
            "SELECT id, project_id, start_time, end_time
             FROM timesheets
             WHERE org_id = ?1 AND employee_id = ?2 AND work_date = ?3 AND archived_at IS NULL",
        )
        .await?;
    let mut rows = stmt
        .query([
            LibsqlValue::Integer(org_id),
            LibsqlValue::Integer(employee_id),
            LibsqlValue::Text(work_date.to_string()),
        ])
        .await?;
    while let Some(r) = rows.next().await? {
        let id = r.get::<i64>(0).unwrap_or(0);
        if exclude_ids.contains(&id) {
            continue;
        }
        let ex_pid = r.get::<i64>(1).ok();
        let ex_st = r.get::<String>(2).ok();
        let ex_et = r.get::<String>(3).ok();
        let ex_win = parse_time_window(ex_st.as_deref(), ex_et.as_deref()).unwrap_or(None);
        check_pair(ex_pid, ex_win)?;
    }
    while rows.next().await?.is_some() {}

    for pending in &batch.pending_entries {
        if pending.employee_id == employee_id && pending.work_date == work_date {
            check_pair(pending.project_id, pending.window)?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug)]
struct ComputedContractBilling {
    trade: String,
    assignment_id: Option<i64>,
    billing_rate_minor: i64,
    billing_overtime_rate_minor: i64,
    billing_holiday_rate_minor: i64,
    minimum_hours_applied_milli: i64,
    billable_amount_minor: i64,
    rate_snapshot_json: Value,
    assignment_cost_override_minor: Option<i64>,
}

async fn resolve_contract_billing_for_timesheet(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    project_id: Option<i64>,
    contract_id: Option<i64>,
    work_date: &str,
    parsed_date: NaiveDate,
    trade_hint: Option<&str>,
    assignment_id_hint: Option<i64>,
    is_holiday: bool,
    day_status: &str,
    is_billable: bool,
    reg_milli: i64,
    ot_milli: i64,
    policy: &OrgWorkforcePolicy,
) -> Result<Option<ComputedContractBilling>, AppError> {
    let has_contracts_tbl = {
        let stmt = db
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contracts'")
            .await?;
        let mut rows = stmt.query(()).await?;
        let exists = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        exists
    };
    if !has_contracts_tbl {
        return Ok(None);
    }

    let resolved_contract_id = match contract_id {
        Some(cid) => Some(cid),
        None => {
            if let Some(pid) = project_id {
                let stmt = db
                    .prepare(
                        "SELECT id FROM contracts
                         WHERE org_id = ? AND project_id = ? AND contract_type = 'CLIENT' AND archived_at IS NULL
                         ORDER BY id ASC LIMIT 1",
                    )
                    .await?;
                let mut rows = stmt.query([org_id, pid]).await?;
                let found = rows.next().await?.and_then(|r| r.get::<i64>(0).ok());
                while rows.next().await?.is_some() {}
                found
            } else {
                None
            }
        }
    };

    let Some(cid) = resolved_contract_id else {
        return Ok(None);
    };
    let contract = crate::db::verify_child(db, org_id, "contracts", cid).await?;
    let c_project_id = contract
        .get("project_id")
        .and_then(Value::as_i64)
        .or(project_id)
        .unwrap_or(0);
    let billing_model = contract
        .get("billing_model")
        .and_then(Value::as_str)
        .unwrap_or("FIXED_PRICE");
    let billing_category = crate::db::contracts::canonical_billing_category(billing_model);

    let assignment = if c_project_id > 0 {
        crate::db::assignments::find_active_assignment_for_worker(
            db,
            org_id,
            c_project_id,
            employee_id,
            work_date,
            assignment_id_hint,
        )
        .await?
    } else {
        None
    };

    let assignment_id = assignment
        .as_ref()
        .and_then(|a| a.get("id"))
        .and_then(Value::as_i64)
        .or(assignment_id_hint);
    let assignment_trade = assignment
        .as_ref()
        .and_then(|a| a.get("trade"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let trade = trade_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(assignment_trade)
        .unwrap_or("")
        .to_string();
    let assign_bill_override = assignment
        .as_ref()
        .and_then(|a| a.get("billing_rate_override_minor"))
        .and_then(Value::as_i64);
    let assign_cost_override = assignment
        .as_ref()
        .and_then(|a| a.get("cost_rate_override_minor"))
        .and_then(Value::as_i64);
    let assign_rate_id = assignment
        .as_ref()
        .and_then(|a| a.get("contract_trade_rate_id"))
        .and_then(Value::as_i64);

    if billing_category == "LUMP_SUM" {
        return Ok(Some(ComputedContractBilling {
            trade,
            assignment_id,
            billing_rate_minor: 0,
            billing_overtime_rate_minor: 0,
            billing_holiday_rate_minor: 0,
            minimum_hours_applied_milli: 0,
            billable_amount_minor: 0,
            rate_snapshot_json: json!({
                "version": 1,
                "contract_id": cid,
                "billing_category": billing_category,
                "assignment_id": assignment_id,
                "trade": assignment_trade.unwrap_or(""),
                "lump_sum_cost_only": true,
            }),
            assignment_cost_override_minor: assign_cost_override,
        }));
    }

    // Resolve trade rate row from contract_trade_rates
    let has_rates_tbl = {
        let stmt = db
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'contract_trade_rates'")
            .await?;
        let mut rows = stmt.query(()).await?;
        let exists = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        exists
    };
    let rate_row = if has_rates_tbl {
        if let Some(rid) = assign_rate_id {
            let r = crate::db::verify_child(db, org_id, "contract_trade_rates", rid).await?;
            if r.get("contract_id").and_then(Value::as_i64) == Some(cid)
                && r.get("archived_at").is_none_or(Value::is_null)
            {
                Some(r)
            } else {
                None
            }
        } else if !trade.is_empty() {
            let stmt = db
                .prepare(
                    "SELECT * FROM contract_trade_rates
                     WHERE org_id = ?1 AND contract_id = ?2 AND LOWER(TRIM(trade)) = LOWER(TRIM(?3))
                       AND archived_at IS NULL
                     ORDER BY id ASC LIMIT 1",
                )
                .await?;
            let mut rows = stmt
                .query([
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(cid),
                    LibsqlValue::Text(trade.clone()),
                ])
                .await?;
            let r = match rows.next().await? {
                Some(row) => Some(row_to_json(&row)?),
                None => None,
            };
            while rows.next().await?.is_some() {}
            r
        } else {
            let stmt = db
                .prepare(
                    "SELECT * FROM contract_trade_rates
                     WHERE org_id = ?1 AND contract_id = ?2 AND archived_at IS NULL
                     ORDER BY id ASC LIMIT 2",
                )
                .await?;
            let mut rows = stmt.query([org_id, cid]).await?;
            let first = rows.next().await?.map(|r| row_to_json(&r)).transpose()?;
            let second = rows.next().await?;
            while rows.next().await?.is_some() {}
            if second.is_none() { first } else { None }
        }
    } else {
        None
    };

    let normal_rate_minor = assign_bill_override.unwrap_or_else(|| {
        rate_row
            .as_ref()
            .and_then(|r| r.get("normal_rate_minor"))
            .and_then(Value::as_i64)
            .unwrap_or(0)
    });
    let ot_mult_milli = (policy.ot_multiplier * 1000.0).round() as i64;
    let overtime_rate_minor = rate_row
        .as_ref()
        .and_then(|r| r.get("overtime_rate_minor"))
        .and_then(Value::as_i64)
        .filter(|&v| v > 0)
        .unwrap_or_else(|| {
            if billing_category == "HOURLY" {
                round_div_half_away(normal_rate_minor as i128 * ot_mult_milli as i128, 1000)
            } else {
                0
            }
        });
    let holiday_rate_minor = rate_row
        .as_ref()
        .and_then(|r| r.get("holiday_rate_minor"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let holiday_ot_rate_minor = rate_row
        .as_ref()
        .and_then(|r| r.get("holiday_ot_rate_minor"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let extra_day_rate_minor = rate_row
        .as_ref()
        .and_then(|r| r.get("extra_day_rate_minor"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let minimum_hours_milli = rate_row
        .as_ref()
        .and_then(|r| r.get("minimum_hours_milli"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let std_daily_milli = rate_row
        .as_ref()
        .and_then(|r| r.get("standard_hours_per_day_milli"))
        .and_then(Value::as_i64)
        .filter(|&v| v > 0)
        .unwrap_or_else(|| (policy.std_daily * 1000.0).round().max(1000.0) as i64);
    let part_day_rule = rate_row
        .as_ref()
        .and_then(|r| r.get("part_day_rule"))
        .and_then(Value::as_str)
        .unwrap_or("PRO_RATA_HOURS")
        .to_ascii_uppercase();
    let half_day_threshold_milli = rate_row
        .as_ref()
        .and_then(|r| r.get("half_day_threshold_milli"))
        .and_then(Value::as_i64)
        .filter(|&v| v > 0)
        .unwrap_or(std_daily_milli / 2);

    let bill_unworked_public_holidays = contract
        .get("bill_unworked_public_holidays")
        .and_then(Value::as_i64)
        .map(|v| v != 0)
        .unwrap_or(true);
    let bill_worked_holiday_premium = contract
        .get("bill_worked_holiday_premium")
        .and_then(Value::as_i64)
        .map(|v| v != 0)
        .unwrap_or(true);

    let scheduled_work_day = !policy.is_rest_day(parsed_date);
    let month_working_days = working_days_in_month(
        parsed_date.year(),
        parsed_date.month(),
        &policy.work_days_of_week,
    );
    let effective_trade = if trade.is_empty() {
        rate_row
            .as_ref()
            .and_then(|r| r.get("trade"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    } else {
        trade
    };
    let rate_id = rate_row
        .as_ref()
        .and_then(|r| r.get("id"))
        .and_then(Value::as_i64);
    let currency = contract
        .get("currency")
        .and_then(Value::as_str)
        .unwrap_or("AED")
        .to_string();

    if !is_billable {
        return Ok(Some(ComputedContractBilling {
            trade: effective_trade.clone(),
            assignment_id,
            billing_rate_minor: 0,
            billing_overtime_rate_minor: 0,
            billing_holiday_rate_minor: 0,
            minimum_hours_applied_milli: 0,
            billable_amount_minor: 0,
            rate_snapshot_json: json!({
                "version": 1,
                "contract_id": cid,
                "billing_category": billing_category,
                "currency": currency,
                "trade": effective_trade,
                "trade_rate_id": rate_id,
                "assignment_id": assignment_id,
                "day_status": day_status,
                "is_holiday": is_holiday,
                "is_billable": false,
                "billable_amount_minor": 0,
            }),
            assignment_cost_override_minor: assign_cost_override,
        }));
    }

    let mut min_applied_milli = 0_i64;
    let mut billable_reg_milli = reg_milli;
    let mut eff_reg_rate = normal_rate_minor;
    let mut eff_ot_rate = overtime_rate_minor;
    let mut eff_hol_rate = if bill_worked_holiday_premium {
        holiday_rate_minor
    } else {
        0
    };
    let mut monthly_day_credit_milli = 0_i64;
    let mut supplement_minor = 0_i64;
    let billable_amount_minor: i64;

    match billing_category {
        "HOURLY" => {
            if day_status == "WORKED" && (reg_milli > 0 || ot_milli > 0) {
                if minimum_hours_milli > 0 && reg_milli > 0 && reg_milli < minimum_hours_milli {
                    billable_reg_milli = minimum_hours_milli;
                    min_applied_milli = minimum_hours_milli - reg_milli;
                }
                if is_holiday && bill_worked_holiday_premium {
                    if holiday_rate_minor > 0 {
                        eff_reg_rate = holiday_rate_minor;
                    }
                    if holiday_ot_rate_minor > 0 {
                        eff_ot_rate = holiday_ot_rate_minor;
                    }
                }
                let reg_amt =
                    round_div_half_away(billable_reg_milli as i128 * eff_reg_rate as i128, 1000);
                let ot_amt = round_div_half_away(ot_milli as i128 * eff_ot_rate as i128, 1000);
                billable_amount_minor = reg_amt + ot_amt;
            } else {
                billable_reg_milli = 0;
                billable_amount_minor = 0;
            }
        }
        "DAILY" => {
            if day_status == "WORKED" && (reg_milli > 0 || ot_milli > 0) {
                let day_rate =
                    if is_holiday && bill_worked_holiday_premium && holiday_rate_minor > 0 {
                        holiday_rate_minor
                    } else {
                        normal_rate_minor
                    };
                eff_reg_rate = day_rate;
                if is_holiday && bill_worked_holiday_premium && holiday_ot_rate_minor > 0 {
                    eff_ot_rate = holiday_ot_rate_minor;
                }
                let base_amt = if reg_milli == 0 {
                    0
                } else if reg_milli >= std_daily_milli {
                    day_rate
                } else {
                    match part_day_rule.as_str() {
                        "FULL_DAY_MINIMUM" => day_rate,
                        "HALF_OR_FULL_DAY" => {
                            if reg_milli <= half_day_threshold_milli {
                                round_div_half_away(day_rate as i128, 2)
                            } else {
                                day_rate
                            }
                        }
                        _ => round_div_half_away(
                            reg_milli as i128 * day_rate as i128,
                            std_daily_milli as i128,
                        ),
                    }
                };
                let ot_amt = round_div_half_away(ot_milli as i128 * eff_ot_rate as i128, 1000);
                billable_amount_minor = base_amt + ot_amt;
            } else {
                billable_reg_milli = 0;
                billable_amount_minor = 0;
            }
        }
        "MONTHLY" => {
            let extra_day = if extra_day_rate_minor > 0 {
                extra_day_rate_minor
            } else {
                round_div_half_away(normal_rate_minor as i128, month_working_days as i128)
            };
            if is_holiday && bill_worked_holiday_premium && holiday_ot_rate_minor > 0 {
                eff_ot_rate = holiday_ot_rate_minor;
            }
            if scheduled_work_day {
                match day_status {
                    "PAID_HOLIDAY_OFF" => {
                        monthly_day_credit_milli = if bill_unworked_public_holidays {
                            1000
                        } else {
                            0
                        };
                    }
                    "ABSENT" => {
                        monthly_day_credit_milli = 0;
                    }
                    _ => {
                        if reg_milli > 0 || ot_milli > 0 {
                            let day_frac_milli = std::cmp::min(
                                1000,
                                round_div_half_away(
                                    reg_milli as i128 * 1000,
                                    std_daily_milli as i128,
                                ),
                            );
                            monthly_day_credit_milli = day_frac_milli;
                            let hol_supp = if is_holiday
                                && bill_worked_holiday_premium
                                && holiday_rate_minor > 0
                                && reg_milli > 0
                            {
                                round_div_half_away(
                                    day_frac_milli as i128 * holiday_rate_minor as i128,
                                    1000,
                                )
                            } else {
                                0
                            };
                            let ot_amt =
                                round_div_half_away(ot_milli as i128 * eff_ot_rate as i128, 1000);
                            supplement_minor = hol_supp + ot_amt;
                        }
                    }
                }
            } else if day_status == "WORKED" && (reg_milli > 0 || ot_milli > 0) {
                let day_frac_milli = std::cmp::min(
                    1000,
                    round_div_half_away(reg_milli as i128 * 1000, std_daily_milli as i128),
                );
                let rest_rate =
                    if is_holiday && bill_worked_holiday_premium && holiday_rate_minor > 0 {
                        holiday_rate_minor
                    } else {
                        extra_day
                    };
                let rest_amt =
                    round_div_half_away(day_frac_milli as i128 * rest_rate as i128, 1000);
                let ot_amt = round_div_half_away(ot_milli as i128 * eff_ot_rate as i128, 1000);
                supplement_minor = rest_amt + ot_amt;
            }
            let base_preview = round_div_half_away(
                normal_rate_minor as i128 * monthly_day_credit_milli as i128,
                (month_working_days * 1000) as i128,
            );
            billable_amount_minor = base_preview + supplement_minor;
            eff_reg_rate = normal_rate_minor;
            if !bill_worked_holiday_premium {
                eff_hol_rate = 0;
            }
        }
        _ => return Ok(None),
    }

    let snapshot = json!({
        "version": 1,
        "contract_id": cid,
        "billing_category": billing_category,
        "currency": currency,
        "trade": effective_trade,
        "trade_rate_id": rate_id,
        "assignment_id": assignment_id,
        "normal_rate_minor": normal_rate_minor,
        "overtime_rate_minor": overtime_rate_minor,
        "holiday_rate_minor": holiday_rate_minor,
        "holiday_ot_rate_minor": holiday_ot_rate_minor,
        "extra_day_rate_minor": extra_day_rate_minor,
        "minimum_hours_milli": minimum_hours_milli,
        "standard_hours_per_day_milli": std_daily_milli,
        "part_day_rule": part_day_rule,
        "half_day_threshold_milli": half_day_threshold_milli,
        "bill_unworked_public_holidays": bill_unworked_public_holidays,
        "bill_worked_holiday_premium": bill_worked_holiday_premium,
        "scheduled_work_day": scheduled_work_day,
        "month_working_days": month_working_days,
        "work_year_month": &work_date[..7],
        "day_status": day_status,
        "is_holiday": is_holiday,
        "regular_hours_milli": reg_milli,
        "overtime_hours_milli": ot_milli,
        "billable_regular_hours_milli": billable_reg_milli,
        "minimum_hours_applied_milli": min_applied_milli,
        "monthly_day_credit_milli": monthly_day_credit_milli,
        "supplement_minor": supplement_minor,
        "billing_rate_minor": eff_reg_rate,
        "billing_overtime_rate_minor": eff_ot_rate,
        "billing_holiday_rate_minor": eff_hol_rate,
        "billable_amount_minor": billable_amount_minor,
    });

    Ok(Some(ComputedContractBilling {
        trade: effective_trade,
        assignment_id,
        billing_rate_minor: eff_reg_rate,
        billing_overtime_rate_minor: eff_ot_rate,
        billing_holiday_rate_minor: eff_hol_rate,
        minimum_hours_applied_milli: min_applied_milli,
        billable_amount_minor,
        rate_snapshot_json: snapshot,
        assignment_cost_override_minor: assign_cost_override,
    }))
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct OrgWorkforcePolicy {
    pub work_week_schedule: String,
    pub week_start_day: u32,
    pub work_days_of_week: Vec<u32>,
    pub std_daily: f64,
    pub std_weekly: f64,
    pub max_daily: f64,
    pub max_weekly: f64,
    pub max_enforcement: String,
    pub allow_rest_day_logging: bool,
    pub overtime_mode: String,
    pub ot_multiplier: f64,
    pub weekend_ot_multiplier: f64,
    pub half_day_threshold: f64,
    pub team_lead_approval: bool,
    pub require_timesheet_approval_for_payroll: bool,
}

impl Default for OrgWorkforcePolicy {
    fn default() -> Self {
        Self {
            work_week_schedule: "mon_fri".to_string(),
            week_start_day: 0,
            work_days_of_week: vec![0, 1, 2, 3, 4],
            std_daily: 8.0,
            std_weekly: 40.0,
            max_daily: 24.0,
            max_weekly: 0.0,
            max_enforcement: "hard_block".to_string(),
            allow_rest_day_logging: true,
            overtime_mode: "daily".to_string(),
            ot_multiplier: 1.5,
            weekend_ot_multiplier: 1.5,
            half_day_threshold: 4.0,
            team_lead_approval: false,
            require_timesheet_approval_for_payroll: false,
        }
    }
}

impl OrgWorkforcePolicy {
    pub fn is_rest_day(&self, date: NaiveDate) -> bool {
        let wd = date.weekday().num_days_from_monday();
        !self.work_days_of_week.contains(&wd)
    }

    pub fn week_window(&self, date: NaiveDate) -> (NaiveDate, NaiveDate) {
        let wd = i64::from(date.weekday().num_days_from_monday());
        let start_wd = i64::from(self.week_start_day % 7);
        let offset = (wd - start_wd).rem_euclid(7);
        let start = date - Duration::days(offset);
        (start, start + Duration::days(6))
    }

    pub fn snapshot_json(&self) -> Value {
        json!({
            "std_daily": self.std_daily,
            "std_weekly": self.std_weekly,
            "ot_multiplier": self.ot_multiplier,
            "weekend_ot_multiplier": self.weekend_ot_multiplier,
            "overtime_mode": self.overtime_mode,
            "work_week_schedule": self.work_week_schedule,
            "week_start_day": self.week_start_day,
        })
    }
}

fn parse_meta_object(val: Option<&Value>) -> serde_json::Map<String, Value> {
    match val {
        Some(Value::Object(m)) => m.clone(),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        _ => serde_json::Map::new(),
    }
}

fn meta_f64(map: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    match map.get(key) {
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    }
}

fn meta_bool(map: &serde_json::Map<String, Value>, key: &str) -> Option<bool> {
    map.get(key).and_then(|v| v.as_bool())
}

fn preset_work_days(schedule: &str) -> (Vec<u32>, u32) {
    match schedule {
        "sun_thu" => (vec![6, 0, 1, 2, 3], 6),
        "sun_fri" => (vec![6, 0, 1, 2, 3, 4], 6),
        "mon_sat" => (vec![0, 1, 2, 3, 4, 5], 0),
        _ => (vec![0, 1, 2, 3, 4], 0),
    }
}

fn default_schedule_from_meta(meta: &serde_json::Map<String, Value>) -> &'static str {
    let raw = meta
        .get("country")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_uppercase();
    if matches!(
        raw.as_str(),
        "AE" | "ARE" | "UAE" | "UNITED ARAB EMIRATES" | "SA" | "SAU" | "SAUDI ARABIA"
    ) {
        "sun_thu"
    } else if matches!(raw.as_str(), "IN" | "IND" | "INDIA") {
        "mon_sat"
    } else {
        "mon_fri"
    }
}

pub fn policy_from_meta_json(raw_meta: Option<&Value>) -> OrgWorkforcePolicy {
    let meta = parse_meta_object(raw_meta);
    let schedule = meta
        .get("work_week_schedule")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| default_schedule_from_meta(&meta).to_string());

    let (preset_days, preset_start) = preset_work_days(&schedule);
    let work_days_of_week = meta
        .get("work_days_of_week")
        .and_then(|v| v.as_array())
        .map(|arr| {
            let mut days: Vec<u32> = arr
                .iter()
                .filter_map(|x| x.as_u64().and_then(|d| u32::try_from(d).ok()))
                .filter(|d| *d < 7)
                .collect();
            days.sort_unstable();
            days.dedup();
            days
        })
        .filter(|days| !days.is_empty())
        .unwrap_or(preset_days);

    let week_start_day = meta
        .get("week_start_day")
        .and_then(|v| v.as_u64())
        .and_then(|d| u32::try_from(d).ok())
        .filter(|d| *d == 0 || *d == 6)
        .unwrap_or(preset_start);

    let std_daily = meta_f64(&meta, "standard_hours_per_day")
        .filter(|v| *v > 0.0 && *v <= 24.0)
        .unwrap_or(8.0);
    let default_weekly = ((work_days_of_week.len() as f64) * std_daily).max(std_daily);
    let std_weekly = meta_f64(&meta, "standard_hours_per_week")
        .filter(|v| *v > 0.0 && *v <= 168.0)
        .unwrap_or(default_weekly);

    let max_daily = meta_f64(&meta, "max_hours_per_day")
        .filter(|v| *v > 0.0 && *v <= 24.0)
        .unwrap_or(24.0);
    let max_weekly = meta_f64(&meta, "max_hours_per_week")
        .filter(|v| *v >= 0.0 && *v <= 168.0)
        .unwrap_or(0.0);

    let max_enforcement = match meta
        .get("max_hours_enforcement")
        .and_then(|v| v.as_str())
        .unwrap_or("hard_block")
    {
        "admin_override" => "admin_override".to_string(),
        _ => "hard_block".to_string(),
    };

    let allow_rest_day_logging = meta_bool(&meta, "allow_rest_day_logging").unwrap_or(true);
    let overtime_mode = match meta
        .get("overtime_calculation_mode")
        .and_then(|v| v.as_str())
        .unwrap_or("daily")
    {
        "weekly" => "weekly".to_string(),
        "both" => "both".to_string(),
        _ => "daily".to_string(),
    };

    let ot_multiplier = meta_f64(&meta, "overtime_multiplier")
        .filter(|v| *v >= 1.0 && *v <= 5.0)
        .unwrap_or(1.5);
    let weekend_ot_multiplier = meta_f64(&meta, "weekend_overtime_multiplier")
        .filter(|v| *v >= 1.0 && *v <= 5.0)
        .unwrap_or(ot_multiplier);
    let half_day_threshold = meta_f64(&meta, "half_day_hours_threshold")
        .filter(|v| *v > 0.0 && *v <= std_daily)
        .unwrap_or((std_daily / 2.0).max(0.5));

    OrgWorkforcePolicy {
        work_week_schedule: schedule,
        week_start_day,
        work_days_of_week,
        std_daily,
        std_weekly,
        max_daily,
        max_weekly,
        max_enforcement,
        allow_rest_day_logging,
        overtime_mode,
        ot_multiplier,
        weekend_ot_multiplier,
        half_day_threshold,
        team_lead_approval: meta_bool(&meta, "team_lead_approval").unwrap_or(false),
        require_timesheet_approval_for_payroll: meta_bool(
            &meta,
            "require_timesheet_approval_for_payroll",
        )
        .unwrap_or(false),
    }
}

pub async fn load_org_workforce_policy(
    db: &Connection,
    org_id: i64,
) -> Result<OrgWorkforcePolicy, AppError> {
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    let meta = match rows.next().await? {
        Some(r) => r
            .get::<String>(0)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok()),
        None => None,
    };
    while rows.next().await?.is_some() {}
    Ok(policy_from_meta_json(meta.as_ref()))
}

pub async fn is_period_locked_by_payroll(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT 1 FROM payroll_runs pr \
             JOIN payslips ps ON ps.payroll_run_id = pr.id AND ps.org_id = pr.org_id \
             WHERE pr.org_id = ? AND ps.employee_id = ? \
             AND pr.status IN ('APPROVED', 'PAID') \
             AND ps.period_start <= ? AND ps.period_end >= ? LIMIT 1",
            libsql::params![org_id, employee_id, work_date, work_date],
        )
        .await?;
    let locked = rows.next().await?.is_some();
    while rows.next().await?.is_some() {}
    Ok(locked)
}

pub fn is_sunday(work_date: &str) -> bool {
    let s = if work_date.len() >= 10 {
        &work_date[..10]
    } else {
        work_date
    };
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        d.weekday() == chrono::Weekday::Sun
    } else {
        false
    }
}

pub fn sunday_cost_factor(rate_res: &Value, work_date: &str) -> f64 {
    let rate_source = rate_res
        .get("rate_source")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if rate_source != "PAY_AGREEMENT" || !is_sunday(work_date) {
        return 1.0;
    }
    let meta = rate_res.get("meta_json");
    let mult = if let Some(m) = meta {
        if let Some(s) = m.as_str() {
            let parsed: Value = serde_json::from_str(s).unwrap_or(Value::Null);
            parsed
                .get("sunday_multiplier")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
        } else {
            m.get("sunday_multiplier")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
        }
    } else {
        0.0
    };
    if mult > 0.0 { mult } else { 1.0 }
}

pub async fn resolve_worker_rate(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    project_id: Option<i64>,
    location: Option<&str>,
    role: Option<&str>,
    pay_basis: Option<&str>,
) -> Result<Value, AppError> {
    resolve_worker_rate_with_scope(
        db,
        org_id,
        employee_id,
        work_date,
        project_id,
        location,
        role,
        pay_basis,
        "BOTH",
    )
    .await
}

pub async fn resolve_worker_rate_with_scope(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    project_id: Option<i64>,
    location: Option<&str>,
    role: Option<&str>,
    _pay_basis: Option<&str>,
    rate_scope: &str,
) -> Result<Value, AppError> {
    let date_str = if work_date.trim().is_empty() {
        crate::db::customer_accounts::org_today(db, org_id).await?
    } else {
        work_date.to_string()
    };
    let norm_scope = match rate_scope.trim().to_uppercase().as_str() {
        "COST" => "COST",
        "PAY" => "PAY",
        _ => "BOTH",
    };
    let has_rate_scope =
        crate::db::workforce_policy::table_has_column(db, "pay_rate_rules", "rate_scope").await?;
    let scope_clause = if has_rate_scope && norm_scope != "BOTH" {
        format!(" AND UPPER(COALESCE(rate_scope, 'BOTH')) IN ('BOTH', '{norm_scope}')")
    } else {
        String::new()
    };

    // 1. Worker + Project rate
    if let Some(pid) = project_id {
        let sql = format!(
            "SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id = ? AND project_id = ? \
             AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?){scope_clause} \
             ORDER BY effective_from DESC, id DESC LIMIT 1"
        );
        let stmt = db.prepare(&sql).await?;
        let mut rows = stmt
            .query([
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Integer(pid),
                libsql::Value::Text(date_str.clone()),
                libsql::Value::Text(date_str.clone()),
            ])
            .await?;
        if let Some(r) = rows.next().await? {
            let row_val = row_to_json(&r)?;
            let rate_m = row_val
                .get("rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot_rate_m = row_val
                .get("overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let raw_curr = row_val
                .get("currency")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let curr = raw_curr.unwrap_or("₹");
            return Ok(json!({
                "rate_minor": rate_m,
                "overtime_rate_minor": ot_rate_m,
                "currency": curr,
                "cost_currency": raw_curr.and_then(|c| crate::db::documents::normalize_currency(Some(c))),
                "rate_source": "WORKER_PROJECT_OVERRIDE",
                "source": "WORKER_PROJECT_OVERRIDE",
                "rate_scope": row_val.get("rate_scope").and_then(|v| v.as_str()).unwrap_or("BOTH"),
                "rule_used": format!("Project override (project_id={})", pid),
                "rule": format!("Project override (project_id={})", pid),
            }));
        }
    }

    // 2. Worker + Site rate
    if let Some(loc) = location.filter(|s| !s.trim().is_empty()) {
        let sql = format!(
            "SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id = ? AND location = ? \
             AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?){scope_clause} \
             ORDER BY effective_from DESC, id DESC LIMIT 1"
        );
        let stmt = db.prepare(&sql).await?;
        let mut rows = stmt
            .query([
                libsql::Value::Integer(org_id),
                libsql::Value::Integer(employee_id),
                libsql::Value::Text(loc.to_string()),
                libsql::Value::Text(date_str.clone()),
                libsql::Value::Text(date_str.clone()),
            ])
            .await?;
        if let Some(r) = rows.next().await? {
            let row_val = row_to_json(&r)?;
            let rate_m = row_val
                .get("rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot_rate_m = row_val
                .get("overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let raw_curr = row_val
                .get("currency")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let curr = raw_curr.unwrap_or("₹");
            return Ok(json!({
                "rate_minor": rate_m,
                "overtime_rate_minor": ot_rate_m,
                "currency": curr,
                "cost_currency": raw_curr.and_then(|c| crate::db::documents::normalize_currency(Some(c))),
                "rate_source": "WORKER_SITE_OVERRIDE",
                "source": "WORKER_SITE_OVERRIDE",
                "rate_scope": row_val.get("rate_scope").and_then(|v| v.as_str()).unwrap_or("BOTH"),
                "rule_used": format!("Site override (location={})", loc),
                "rule": format!("Site override (location={})", loc),
            }));
        }
    }

    // 3. Worker Pay Agreement
    let comp =
        crate::db::employees::get_active_compensation(db, org_id, employee_id, Some(&date_str))
            .await?;
    if let Some(c) = comp {
        let rate_m = c.get("rate_minor").and_then(|v| v.as_i64()).unwrap_or(0);
        let ot_rate_m = c
            .get("overtime_rate_minor")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let raw_curr = c
            .get("currency")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let curr = raw_curr.unwrap_or("₹");
        let pay_type = c
            .get("pay_type")
            .and_then(|v| v.as_str())
            .unwrap_or("hourly");
        let meta = c.get("meta_json").cloned().unwrap_or(json!({}));
        let std_day = c
            .get("standard_hours_per_day")
            .and_then(|v| v.as_f64())
            .unwrap_or(8.0);
        let std_week = c
            .get("standard_hours_per_week")
            .and_then(|v| v.as_f64())
            .unwrap_or(40.0);
        let wh_basis = c
            .get("working_hours_basis")
            .and_then(Value::as_str)
            .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
            .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
        let ot_basis = c
            .get("overtime_rates_basis")
            .and_then(Value::as_str)
            .and_then(|s| crate::db::workforce_policy::normalize_policy_basis(Some(s)))
            .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
        return Ok(json!({
            "rate_minor": rate_m,
            "overtime_rate_minor": ot_rate_m,
            "currency": curr,
            "cost_currency": raw_curr.and_then(|s| crate::db::documents::normalize_currency(Some(s))),
            "rate_source": "PAY_AGREEMENT",
            "source": "PAY_AGREEMENT",
            "rule_used": format!("Pay Agreement ({})", pay_type),
            "rule": format!("Pay Agreement ({})", pay_type),
            "pay_type": pay_type,
            "standard_hours_per_day": std_day,
            "standard_hours_per_week": std_week,
            "working_hours_basis": wh_basis,
            "overtime_rates_basis": ot_basis,
            "meta_json": meta,
        }));
    }

    // 4. Trade / Role rate
    if let Some(r) = role.filter(|s| !s.trim().is_empty()) {
        let stmt = db
            .prepare(
                "SELECT * FROM pay_rate_rules WHERE org_id = ? AND employee_id IS NULL AND role = ? \
                 AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) \
                 ORDER BY effective_from DESC, id DESC LIMIT 1",
            )
            .await
            ?;
        let mut rows = stmt
            .query([
                libsql::Value::Integer(org_id),
                libsql::Value::Text(r.to_string()),
                libsql::Value::Text(date_str.clone()),
                libsql::Value::Text(date_str.clone()),
            ])
            .await?;
        if let Some(row) = rows.next().await? {
            let row_val = row_to_json(&row)?;
            let rate_m = row_val
                .get("rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let ot_rate_m = row_val
                .get("overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let raw_curr = row_val
                .get("currency")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let curr = raw_curr.unwrap_or("₹");
            return Ok(json!({
                "rate_minor": rate_m,
                "overtime_rate_minor": ot_rate_m,
                "currency": curr,
                "cost_currency": raw_curr.and_then(|c| crate::db::documents::normalize_currency(Some(c))),
                "rate_source": "TRADE_ROLE_RATE",
                "source": "TRADE_ROLE_RATE",
                "rule_used": format!("Role rate (role={})", r),
                "rule": format!("Role rate (role={})", r),
            }));
        }
    }

    // 5. Organization default fallback
    let emp = crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let sal = emp.get("salary").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let base_m = (sal * 100.0).round() as i64;

    Ok(json!({
        "rate_minor": base_m,
        "overtime_rate_minor": (base_m as f64 * 1.5).round() as i64,
        "currency": "₹",
        "cost_currency": Value::Null,
        "rate_source": "EMPLOYEE_RECORD_SALARY",
        "source": "EMPLOYEE_RECORD_SALARY",
        "rule_used": "Employee profile monthly salary",
        "rule": "Employee profile monthly salary",
        "pay_type": "monthly_salary",
        "standard_hours_per_day": 8.0,
        "standard_hours_per_week": 40.0,
    }))
}

pub struct ResolvedTimesheetRates {
    pub cost_rate_minor: i64,
    pub cost_currency: Option<String>,
    pub cost_pay_type: String,
    pub cost_overtime_rate_minor: i64,
    pub billing_rate_minor: i64,
    pub billing_overtime_rate_minor: i64,
    pub regular_hours: f64,
    pub overtime_hours: f64,
    pub cost_amount_minor: i64,
    pub billable_amount_minor: i64,
    pub rest_factor: f64,
}

fn timesheet_cost_block_message(pay_type: &str, is_admin: bool) -> String {
    if is_admin {
        format!(
            "Cannot calculate timesheet cost for pay type '{}' because this pay agreement does not support automatic timesheet costing. Switch to a supported pay type, add an effective project or site rate override for this worker, use an assignment cost override, or enter a manual cost rate (owners and admins only).",
            pay_type.trim()
        )
    } else {
        "This timesheet cannot be saved because your workspace pay configuration requires owner or admin review before hours can be costed. Your entered hours were not saved; ask an owner or admin to review the pay agreement.".to_string()
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn resolve_timesheet_rates_with_policy(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    total_hours: f64,
    regular_hours: Option<f64>,
    overtime_hours: Option<f64>,
    billing_rate_minor: Option<i64>,
    billing_overtime_rate_minor: Option<i64>,
    is_billable: bool,
    project_id: Option<i64>,
    location: Option<&str>,
    policy: &OrgWorkforcePolicy,
    existing_snapshot: Option<&Value>,
) -> Result<ResolvedTimesheetRates, AppError> {
    let (rates, _) = resolve_timesheet_rates_inner(
        db,
        org_id,
        employee_id,
        work_date,
        total_hours,
        regular_hours,
        overtime_hours,
        billing_rate_minor,
        billing_overtime_rate_minor,
        is_billable,
        project_id,
        location,
        policy,
        existing_snapshot,
        false,
        true,
    )
    .await?;
    Ok(rates)
}

#[allow(clippy::too_many_arguments)]
async fn resolve_timesheet_rates_inner(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    total_hours: f64,
    regular_hours: Option<f64>,
    overtime_hours: Option<f64>,
    billing_rate_minor: Option<i64>,
    billing_overtime_rate_minor: Option<i64>,
    is_billable: bool,
    project_id: Option<i64>,
    location: Option<&str>,
    policy: &OrgWorkforcePolicy,
    existing_snapshot: Option<&Value>,
    allow_unsupported_pay_agreement_cost: bool,
    is_admin: bool,
) -> Result<(ResolvedTimesheetRates, Option<String>), AppError> {
    let emp = crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let role = emp.get("role").and_then(|v| v.as_str());

    let rate_res = resolve_worker_rate_with_scope(
        db,
        org_id,
        employee_id,
        work_date,
        project_id,
        location,
        role,
        Some("hourly"),
        "COST",
    )
    .await?;

    let snapshot_map = existing_snapshot.and_then(|v| v.as_object());
    let snap_daily = snapshot_map.and_then(|m| meta_f64(m, "std_daily"));
    let snap_ot_mult = snapshot_map.and_then(|m| meta_f64(m, "ot_multiplier"));
    let snap_weekend_mult = snapshot_map.and_then(|m| meta_f64(m, "weekend_ot_multiplier"));

    let mut cost_rate_minor = rate_res
        .get("rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut cost_ot_rate_minor = rate_res
        .get("overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let pay_type = rate_res
        .get("pay_type")
        .and_then(|v| v.as_str())
        .unwrap_or("hourly")
        .to_lowercase();
    let rate_source = rate_res
        .get("rate_source")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let rate_wh_basis = rate_res
        .get("working_hours_basis")
        .and_then(|v| v.as_str())
        .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
    let rate_ot_basis = rate_res
        .get("overtime_rates_basis")
        .and_then(|v| v.as_str())
        .unwrap_or(crate::db::workforce_policy::BASIS_LEGACY_PINNED);
    if rate_source == "PAY_AGREEMENT"
        && rate_ot_basis == crate::db::workforce_policy::BASIS_INHERIT_ORG
    {
        // Derive overtime hourly rate from organization multiplier rather than stale agreement columns.
        cost_ot_rate_minor = 0;
    }
    let threshold = if rate_source == "PAY_AGREEMENT"
        && rate_wh_basis != crate::db::workforce_policy::BASIS_INHERIT_ORG
    {
        rate_res
            .get("standard_hours_per_day")
            .and_then(|v| v.as_f64())
            .or(snap_daily)
            .unwrap_or(policy.std_daily)
    } else {
        snap_daily.unwrap_or(policy.std_daily)
    };
    let ot_mult = snap_ot_mult.unwrap_or(policy.ot_multiplier);
    let weekend_mult = snap_weekend_mult.unwrap_or(policy.weekend_ot_multiplier);

    let unsupported_cost_pay_type = if rate_source == "PAY_AGREEMENT"
        && !crate::db::employees::is_supported_timesheet_cost_pay_type(&pay_type)
    {
        if !allow_unsupported_pay_agreement_cost {
            return Err(AppError::BadRequest(timesheet_cost_block_message(
                &pay_type, is_admin,
            )));
        }
        Some(pay_type.clone())
    } else {
        None
    };

    if unsupported_cost_pay_type.is_some() {
        // Never fabricate hourly/daily costs from an unsupported pay agreement fallback.
        cost_rate_minor = 0;
        cost_ot_rate_minor = 0;
    } else if cost_rate_minor > 0 {
        let raw_cost_rate = cost_rate_minor;
        if pay_type == "monthly_salary" || pay_type == "monthly_with_lop" {
            let std_week = if rate_source == "PAY_AGREEMENT"
                && rate_wh_basis != crate::db::workforce_policy::BASIS_INHERIT_ORG
            {
                rate_res
                    .get("standard_hours_per_week")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(policy.std_weekly)
            } else {
                policy.std_weekly
            };
            let monthly_hours = if std_week > 0.0 {
                std_week * 52.0 / 12.0
            } else {
                173.33
            };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / monthly_hours).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor =
                    1.max(((cost_ot_rate_minor as f64) / monthly_hours).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if pay_type == "annual_salary" {
            let std_week = if rate_source == "PAY_AGREEMENT"
                && rate_wh_basis != crate::db::workforce_policy::BASIS_INHERIT_ORG
            {
                rate_res
                    .get("standard_hours_per_week")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(policy.std_weekly)
            } else {
                policy.std_weekly
            };
            let annual_hours = if std_week > 0.0 {
                std_week * 52.0
            } else {
                2080.0
            };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / annual_hours).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor =
                    1.max(((cost_ot_rate_minor as f64) / annual_hours).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if pay_type == "daily" || pay_type == "shift" {
            let std_day = if threshold > 0.0 {
                threshold
            } else {
                policy.std_daily
            };
            cost_rate_minor = 1.max(((cost_rate_minor as f64) / std_day).round() as i64);
            if cost_ot_rate_minor >= (raw_cost_rate / 2) {
                cost_ot_rate_minor = 1.max(((cost_ot_rate_minor as f64) / std_day).round() as i64);
            } else if cost_ot_rate_minor <= 0 {
                cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
            }
            cost_ot_rate_minor = cost_ot_rate_minor.max(cost_rate_minor);
        } else if cost_ot_rate_minor <= 0 {
            cost_ot_rate_minor = ((cost_rate_minor as f64) * ot_mult).round() as i64;
        }
    }

    let (reg, ot) = if let (Some(r), Some(o)) = (regular_hours, overtime_hours) {
        (0.0f64.max(r), 0.0f64.max(o))
    } else {
        let tot = 0.0f64.max(total_hours);
        if tot > threshold {
            (threshold, tot - threshold)
        } else {
            (tot, 0.0)
        }
    };

    let bill_rate = billing_rate_minor.unwrap_or(0);
    let bill_ot_rate = billing_overtime_rate_minor
        .unwrap_or_else(|| ((bill_rate as f64) * ot_mult).round() as i64);

    let sun_factor = sunday_cost_factor(&rate_res, work_date);
    let rest_factor = if (sun_factor - 1.0).abs() > 0.0001 {
        sun_factor
    } else if rate_source != "PAY_AGREEMENT"
        && NaiveDate::parse_from_str(work_date, "%Y-%m-%d")
            .map(|d| policy.is_rest_day(d))
            .unwrap_or(false)
        && (weekend_mult - ot_mult).abs() > 0.0001
    {
        weekend_mult
    } else {
        1.0
    };
    let cost_amount_minor = if (rest_factor - 1.0).abs() > 0.0001 {
        ((reg + ot) * (cost_rate_minor as f64) * rest_factor).round() as i64
    } else {
        (reg * (cost_rate_minor as f64) + ot * (cost_ot_rate_minor as f64)).round() as i64
    };

    let billable_amount_minor = if is_billable {
        (reg * (bill_rate as f64) + ot * (bill_ot_rate as f64)).round() as i64
    } else {
        0
    };

    let cost_currency = rate_res
        .get("cost_currency")
        .and_then(|v| v.as_str())
        .and_then(|c| crate::db::documents::normalize_currency(Some(c)));
    Ok((
        ResolvedTimesheetRates {
            cost_rate_minor,
            cost_currency,
            cost_pay_type: pay_type,
            cost_overtime_rate_minor: cost_ot_rate_minor,
            billing_rate_minor: bill_rate,
            billing_overtime_rate_minor: bill_ot_rate,
            regular_hours: reg,
            overtime_hours: ot,
            cost_amount_minor,
            billable_amount_minor,
            rest_factor,
        },
        unsupported_cost_pay_type,
    ))
}

#[allow(clippy::too_many_arguments)]
pub async fn resolve_timesheet_rates(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    total_hours: f64,
    regular_hours: Option<f64>,
    overtime_hours: Option<f64>,
    billing_rate_minor: Option<i64>,
    billing_overtime_rate_minor: Option<i64>,
    is_billable: bool,
    project_id: Option<i64>,
    location: Option<&str>,
) -> Result<ResolvedTimesheetRates, AppError> {
    let policy =
        if work_date.len() == 10 && NaiveDate::parse_from_str(work_date, "%Y-%m-%d").is_ok() {
            let resolved = crate::db::workforce_policy::resolve_workforce_policy(
                db,
                org_id,
                Some(employee_id),
                work_date,
                true,
            )
            .await?;
            crate::db::workforce_policy::resolved_to_org_policy(&resolved)
        } else {
            load_org_workforce_policy(db, org_id).await?
        };
    resolve_timesheet_rates_with_policy(
        db,
        org_id,
        employee_id,
        work_date,
        total_hours,
        regular_hours,
        overtime_hours,
        billing_rate_minor,
        billing_overtime_rate_minor,
        is_billable,
        project_id,
        location,
        &policy,
        None,
    )
    .await
}

pub fn shape_timesheet(row: Value, is_admin: bool) -> Value {
    let mut map = match row {
        Value::Object(m) => m,
        _ => return row,
    };

    if let Some(Value::String(s)) = map.get("meta_json") {
        let parsed: Value = serde_json::from_str(s).unwrap_or(json!({}));
        map.insert("meta_json".to_string(), parsed);
    }

    if let Some(Value::String(s)) = map.get("rate_snapshot_json") {
        let parsed: Value = serde_json::from_str(s).unwrap_or(json!({}));
        map.insert("rate_snapshot_json".to_string(), parsed);
    }

    let cost_rate_m = map
        .get("cost_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let cost_ot_m = map
        .get("cost_overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let bill_rate_m = map
        .get("billing_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let bill_ot_m = map
        .get("billing_overtime_rate_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let cost_amt_m = map
        .get("cost_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let bill_amt_m = map
        .get("billable_amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    map.insert("cost_rate".to_string(), json!((cost_rate_m as f64) / 100.0));
    map.insert(
        "cost_overtime_rate".to_string(),
        json!((cost_ot_m as f64) / 100.0),
    );
    map.insert(
        "billing_rate".to_string(),
        json!((bill_rate_m as f64) / 100.0),
    );
    map.insert(
        "billing_overtime_rate".to_string(),
        json!((bill_ot_m as f64) / 100.0),
    );
    map.insert(
        "cost_amount".to_string(),
        json!((cost_amt_m as f64) / 100.0),
    );
    map.insert(
        "billable_amount".to_string(),
        json!((bill_amt_m as f64) / 100.0),
    );

    if !is_admin {
        map.insert("cost_rate".to_string(), Value::Null);
        map.insert("cost_rate_minor".to_string(), Value::Null);
        map.insert("cost_overtime_rate".to_string(), Value::Null);
        map.insert("cost_overtime_rate_minor".to_string(), Value::Null);
        map.insert("cost_amount".to_string(), Value::Null);
        map.insert("cost_amount_minor".to_string(), Value::Null);
        map.insert("cost_pay_type".to_string(), Value::Null);
        map.insert("cost_holiday_rate_minor".to_string(), Value::Null);
        if let Some(Value::Object(snap)) = map.get_mut("rate_snapshot_json") {
            snap.remove("cost_rate_minor");
            snap.remove("cost_overtime_rate_minor");
            snap.remove("cost_amount_minor");
        }
    }

    Value::Object(map)
}

#[allow(clippy::too_many_arguments)]
pub async fn list_timesheets_paginated(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    start_date: Option<&str>,
    end_date: Option<&str>,
    status: Option<&str>,
    is_admin: bool,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let mut sql = String::from(
        "SELECT t.*, e.name AS employee_name, e.employee_code, e.worker_type, \
         COALESCE(p.name, '') AS project_name \
         FROM timesheets t \
         JOIN employees e ON e.id = t.employee_id \
         LEFT JOIN projects p ON p.id = t.project_id \
         WHERE t.org_id = ? AND t.archived_at IS NULL",
    );
    let mut params = vec![libsql::Value::Integer(org_id)];

    if let Some(emp_id) = employee_id {
        sql.push_str(" AND t.employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(pid) = project_id {
        sql.push_str(" AND t.project_id = ?");
        params.push(libsql::Value::Integer(pid));
    }
    if let Some(sd) = start_date {
        sql.push_str(" AND t.work_date >= ?");
        params.push(libsql::Value::Text(sd.to_string()));
    }
    if let Some(ed) = end_date {
        sql.push_str(" AND t.work_date <= ?");
        params.push(libsql::Value::Text(ed.to_string()));
    }
    if let Some(st) = status {
        sql.push_str(" AND t.status = ?");
        params.push(libsql::Value::Text(st.to_string()));
    }
    sql.push_str(" ORDER BY t.work_date DESC, t.id DESC");
    crate::db::append_pagination(&mut sql, &mut params, limit, offset);

    let stmt = db.prepare(&sql).await?;
    let mut rows = stmt.query(params).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(shape_timesheet(row_to_json(&r)?, is_admin));
    }
    Ok(out)
}

pub async fn get_timesheet(
    db: &Connection,
    org_id: i64,
    timesheet_id: i64,
    is_admin: bool,
) -> Result<Value, AppError> {
    let row = crate::db::verify_child(db, org_id, "timesheets", timesheet_id).await?;

    let stmt = db
        .prepare(
            "SELECT e.name AS employee_name, e.employee_code, e.worker_type, \
             COALESCE(p.name, '') AS project_name \
             FROM timesheets t \
             JOIN employees e ON e.id = t.employee_id \
             LEFT JOIN projects p ON p.id = t.project_id \
             WHERE t.id = ? AND t.org_id = ?",
        )
        .await?;
    let mut rows = stmt.query([timesheet_id, org_id]).await?;

    let mut full = if let Value::Object(m) = row {
        m
    } else {
        serde_json::Map::new()
    };
    if let Some(r) = rows.next().await? {
        let meta_map = row_to_json_map(&r)?;
        for (k, v) in meta_map {
            full.insert(k, v);
        }
    }

    Ok(shape_timesheet(Value::Object(full), is_admin))
}

/// A single worker cannot log more than a day's worth of hours on one date,
/// across all of their rows (projects) combined.
pub const MAX_HOURS_PER_DAY: f64 = 24.0;
const MAX_BREAK_MINUTES: i64 = 24 * 60;
const MAX_WEEK_ENTRIES: usize = 200;

/// Field-level checks shared by the single-entry and week saves.
pub fn validate_entry_fields(
    work_date: &str,
    total_hours: f64,
    break_minutes: i64,
) -> Result<(), AppError> {
    if work_date.len() != 10 || NaiveDate::parse_from_str(work_date, "%Y-%m-%d").is_err() {
        return Err(AppError::BadRequest(
            "work_date must be a valid date (YYYY-MM-DD)".to_string(),
        ));
    }
    if !total_hours.is_finite() || !(0.0..=MAX_HOURS_PER_DAY).contains(&total_hours) {
        return Err(AppError::BadRequest(format!(
            "total_hours must be between 0 and {MAX_HOURS_PER_DAY}"
        )));
    }
    if !(0..=MAX_BREAK_MINUTES).contains(&break_minutes) {
        return Err(AppError::BadRequest(format!(
            "break_minutes must be between 0 and {MAX_BREAK_MINUTES}"
        )));
    }
    Ok(())
}

/// Rows already claimed by a multi-row save, so the per-day cap sees the
/// rows being written together and ignores the rows they replace.
#[derive(Default)]
pub struct BatchContext {
    pub exclude_ids: HashSet<i64>,
    pub pending_hours: HashMap<(i64, String), f64>,
    pub pending_day_regular: HashMap<(i64, String), f64>,
    pub pending_week_hours: HashMap<(i64, String), f64>,
    pub pending_week_regular: HashMap<(i64, String), f64>,
    pub pending_entries: Vec<PendingTimeEntry>,
    pub override_reason: Option<String>,
    pub policy_provenance: Option<Value>,
    pub entry_index: Option<usize>,
    pub row_index: Option<usize>,
}

/// Authoritative regular/overtime split shared by preview and save (client splits are never trusted).
pub fn split_hours_for_policy(
    tot_hours: f64,
    ot_mode: &str,
    std_daily: f64,
    std_weekly: f64,
    prior_day_reg: f64,
    prior_week_reg: f64,
) -> (f64, f64) {
    let total = tot_hours.max(0.0);
    let reg = match ot_mode {
        "weekly" => {
            let rem_week = (std_weekly - prior_week_reg).max(0.0);
            total.min(rem_week)
        }
        "both" => {
            let rem_day = (std_daily - prior_day_reg).max(0.0);
            let rem_week = (std_weekly - prior_week_reg).max(0.0);
            total.min(rem_day).min(rem_week)
        }
        _ => {
            let rem_day = (std_daily - prior_day_reg).max(0.0);
            total.min(rem_day)
        }
    };
    (reg, (total - reg).max(0.0))
}

async fn daily_regular_excluding(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    exclude_ids: &HashSet<i64>,
) -> Result<f64, AppError> {
    let stmt = db
        .prepare(
            "SELECT id, regular_hours FROM timesheets \
             WHERE org_id = ? AND employee_id = ? AND work_date = ? \
               AND (archived_at IS NULL OR status IN ('APPROVED', 'CLIENT_SIGNED', 'LOCKED') OR invoice_id IS NOT NULL)",
        )
        .await?;
    let mut rows = stmt
        .query(libsql::params![org_id, employee_id, work_date])
        .await?;
    let mut sum = 0.0;
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        if !exclude_ids.contains(&id) {
            sum += r.get::<f64>(1)?;
        }
    }
    Ok(sum)
}

fn check_expected_policy_token(
    payload: &Value,
    resolved: &crate::db::workforce_policy::ResolvedWorkforcePolicy,
) -> Result<(), AppError> {
    if let Some(expected) = payload
        .get("expected_policy_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        && expected != resolved.policy_token
    {
        return Err(AppError::ConflictDetail(json!({
            "code": "POLICY_CHANGED",
            "message": "The worker's working-hours policy changed while this form was open. Review the updated policy and confirm before saving.",
            "current_policy_token": resolved.policy_token,
            "changed_summary": format!(
                "{}h/day, {}h/week ({} overtime) — {}",
                resolved.working_hours.standard_hours_per_day,
                resolved.working_hours.standard_hours_per_week,
                resolved.working_hours.overtime_calculation_mode,
                resolved
                    .working_hours
                    .source_label
                    .as_deref()
                    .unwrap_or(&resolved.working_hours.source)
            ),
        })));
    }
    Ok(())
}

fn policy_provenance_json(
    resolved: &crate::db::workforce_policy::ResolvedWorkforcePolicy,
) -> Value {
    json!({
        "org_policy_version_id": resolved.org_policy_version_id,
        "org_policy_version_number": resolved.org_policy_version_number,
        "working_hours_source": resolved.working_hours.source,
        "working_hours_source_label": resolved.working_hours.source_label,
        "policy_token": resolved.policy_token,
        "as_of_date": resolved.as_of_date,
    })
}

/// A validated, rate-resolved write that has not been executed yet.
pub struct PreparedSave {
    pub id: Option<i64>,
    sql: String,
    params: Vec<libsql::Value>,
    event_payload: Value,
    cap_override_event: Option<Value>,
    approval_reset_event: Option<Value>,
}

impl PreparedSave {
    fn queue(self, uow: &mut UnitOfWork<'_>, user_id: i64, single: bool) {
        let mut payload = self.event_payload;
        let emp_id = payload
            .get("employee_id")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        match self.id {
            Some(tid) => {
                uow.add(self.sql, self.params);
                uow.event("timesheet.updated", "timesheets", tid, payload);
                if let Some(reset_ev) = self.approval_reset_event {
                    uow.event("timesheet.approval_reset", "timesheets", tid, reset_ev);
                }
                if let Some(ov) = self.cap_override_event {
                    uow.event("timesheet.cap_overridden", "timesheets", tid, ov);
                }
            }
            None => {
                uow.add(self.sql, self.params);
                if single {
                    payload["created_by"] = json!(user_id);
                    uow.event(
                        "timesheet.created",
                        "timesheets",
                        crate::db::uow::EntityId::Latest("timesheets"),
                        payload,
                    );
                }
                if let Some(ov) = self.cap_override_event {
                    uow.event("timesheet.cap_overridden", "employees", emp_id, ov);
                }
            }
        }
    }
}

async fn logged_hours_excluding(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    work_date: &str,
    exclude_ids: &HashSet<i64>,
) -> Result<f64, AppError> {
    let stmt = db
        .prepare(
            "SELECT id, total_hours FROM timesheets \
             WHERE org_id = ? AND employee_id = ? AND work_date = ? AND (archived_at IS NULL OR status IN ('APPROVED', 'CLIENT_SIGNED', 'LOCKED') OR invoice_id IS NOT NULL)",
        )
        .await?;
    let mut rows = stmt
        .query(libsql::params![org_id, employee_id, work_date])
        .await?;
    let mut sum = 0.0;
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        if !exclude_ids.contains(&id) {
            sum += r.get::<f64>(1)?;
        }
    }
    Ok(sum)
}

async fn weekly_totals_excluding(
    db: &Connection,
    org_id: i64,
    employee_id: i64,
    start_date: &str,
    end_date: &str,
    exclude_ids: &HashSet<i64>,
) -> Result<(f64, f64), AppError> {
    let stmt = db
        .prepare(
            "SELECT id, total_hours, regular_hours FROM timesheets \
             WHERE org_id = ? AND employee_id = ? AND work_date >= ? AND work_date <= ? \
             AND (archived_at IS NULL OR status IN ('APPROVED', 'CLIENT_SIGNED', 'LOCKED') OR invoice_id IS NOT NULL)",
        )
        .await?;
    let mut rows = stmt
        .query(libsql::params![org_id, employee_id, start_date, end_date])
        .await?;
    let mut tot = 0.0;
    let mut reg = 0.0;
    while let Some(r) = rows.next().await? {
        let id: i64 = r.get(0)?;
        if !exclude_ids.contains(&id) {
            tot += r.get::<f64>(1)?;
            reg += r.get::<f64>(2)?;
        }
    }
    Ok((tot, reg))
}

fn cap_detail_error(
    code: &str,
    work_date: &str,
    row_index: Option<usize>,
    entry_index: Option<usize>,
    attempted_total: f64,
    max_allowed: f64,
    message: String,
) -> AppError {
    let field = entry_index
        .map(|i| format!("entries[{i}].hours"))
        .unwrap_or_else(|| "total_hours".to_string());
    AppError::UnprocessableDetail(json!({
        "code": code,
        "date": work_date,
        "row_index": row_index,
        "field": field,
        "attempted_total": (attempted_total * 100.0).round() / 100.0,
        "max_allowed": (max_allowed * 100.0).round() / 100.0,
        "message": message,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn prepare_timesheet_save(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    timesheet_id: Option<i64>,
    user_id: i64,
    is_admin: bool,
    batch: &mut BatchContext,
) -> Result<PreparedSave, AppError> {
    let emp_id = payload.get("employee_id").and_then(Value::as_i64);
    let work_date = payload
        .get("work_date")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.len() == 10 && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok());
    let policy = if let (Some(eid), Some(wd)) = (emp_id, work_date) {
        let resolved =
            crate::db::workforce_policy::resolve_workforce_policy(db, org_id, Some(eid), wd, false)
                .await?;
        check_expected_policy_token(payload, &resolved)?;
        batch.policy_provenance = Some(policy_provenance_json(&resolved));
        crate::db::workforce_policy::resolved_to_org_policy(&resolved)
    } else {
        load_org_workforce_policy(db, org_id).await?
    };
    prepare_timesheet_save_with_policy(
        db,
        org_id,
        payload,
        timesheet_id,
        user_id,
        is_admin,
        batch,
        &policy,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn prepare_timesheet_save_with_policy(
    db: &Connection,
    org_id: i64,
    payload: &Value,
    timesheet_id: Option<i64>,
    user_id: i64,
    is_admin: bool,
    batch: &mut BatchContext,
    policy: &OrgWorkforcePolicy,
) -> Result<PreparedSave, AppError> {
    let employee_id = payload
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let existing = if let Some(tid) = timesheet_id {
        let ex = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if ex.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before editing it.".into(),
            ));
        }
        let ex_status = ex.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if ex.get("invoice_id").is_some_and(|v| !v.is_null()) {
            return Err(AppError::CustomForbidden(
                "Billed timesheets are locked and cannot be modified".to_string(),
            ));
        }
        if ex_status == "LOCKED" {
            return Err(AppError::CustomForbidden(
                "Period locked: locked timesheets cannot be modified".to_string(),
            ));
        }
        if (ex_status == "APPROVED" || ex_status == "CLIENT_SIGNED") && !is_admin {
            return Err(AppError::CustomForbidden(
                "Approved or client-signed timesheets can only be edited by administrators"
                    .to_string(),
            ));
        }
        Some(ex)
    } else {
        None
    };

    let employee = crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let same_employee = existing
        .as_ref()
        .and_then(|row| row.get("employee_id"))
        .and_then(Value::as_i64)
        == Some(employee_id);
    if !same_employee && employee.get("status").and_then(Value::as_str) == Some("Archived") {
        return Err(AppError::Conflict(
            "Restore this employee before assigning a timesheet.".into(),
        ));
    }
    for (field, table) in [("project_id", "projects"), ("contract_id", "contracts")] {
        if let Some(id) = payload.get(field).and_then(Value::as_i64) {
            let linked = crate::db::verify_child(db, org_id, table, id).await?;
            let unchanged = existing
                .as_ref()
                .and_then(|row| row.get(field))
                .and_then(Value::as_i64)
                == Some(id);
            if !unchanged
                && linked
                    .get("archived_at")
                    .is_some_and(|value| !value.is_null())
            {
                return Err(AppError::Conflict(
                    "Restore the linked record before assigning it to a timesheet.".into(),
                ));
            }
        }
    }

    let mut tot_hours = payload
        .get("total_hours")
        .and_then(|v| v.as_f64())
        .unwrap_or_else(|| {
            payload
                .get("total_hours_milli")
                .and_then(|v| v.as_i64())
                .map(|m| (m as f64) / 1000.0)
                .unwrap_or(0.0)
        });
    if tot_hours < 0.0 {
        return Err(AppError::BadRequest(format!(
            "total_hours must be between 0 and {MAX_HOURS_PER_DAY}"
        )));
    }
    if tot_hours <= 0.0 {
        if let (Some(st), Some(et)) = (
            payload.get("start_time").and_then(|v| v.as_str()),
            payload.get("end_time").and_then(|v| v.as_str()),
        ) {
            let s_parts: Vec<&str> = st.split(':').collect();
            let e_parts: Vec<&str> = et.split(':').collect();
            if s_parts.len() >= 2 && e_parts.len() >= 2 {
                if let (Ok(sh), Ok(sm), Ok(eh), Ok(em)) = (
                    s_parts[0].parse::<i64>(),
                    s_parts[1].parse::<i64>(),
                    e_parts[0].parse::<i64>(),
                    e_parts[1].parse::<i64>(),
                ) {
                    let brk = payload
                        .get("break_minutes")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                    let mut diff_m = (eh * 60 + em) - (sh * 60 + sm) - brk;
                    if diff_m < 0 {
                        diff_m += 24 * 60;
                    }
                    tot_hours = ((diff_m as f64) / 60.0 * 100.0).round() / 100.0;
                }
            }
        }
    }

    let day_status = payload
        .get("day_status")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            existing
                .as_ref()
                .and_then(|row| row.get("day_status"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_uppercase())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "WORKED".to_string());
    if !matches!(
        day_status.as_str(),
        "WORKED" | "PAID_HOLIDAY_OFF" | "ABSENT"
    ) {
        return Err(AppError::UnprocessableEntity(
            "day_status must be WORKED, PAID_HOLIDAY_OFF, or ABSENT".to_string(),
        ));
    }
    if day_status != "WORKED" && tot_hours > 0.0 {
        return Err(AppError::UnprocessableEntity(
            "total_hours must be 0 when day_status is PAID_HOLIDAY_OFF or ABSENT".to_string(),
        ));
    }

    let is_holiday = payload
        .get("is_holiday")
        .and_then(|v| match v {
            Value::Bool(b) => Some(*b),
            Value::Number(n) => Some(n.as_i64().unwrap_or(0) != 0),
            _ => None,
        })
        .unwrap_or_else(|| {
            existing
                .as_ref()
                .and_then(|row| row.get("is_holiday"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                != 0
        });

    let work_date = payload
        .get("work_date")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let break_minutes = payload
        .get("break_minutes")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    validate_entry_fields(work_date, tot_hours, break_minutes)?;

    let start_time_raw = payload.get("start_time").and_then(|v| v.as_str());
    let end_time_raw = payload.get("end_time").and_then(|v| v.as_str());
    let parsed_window = parse_time_window(start_time_raw, end_time_raw)?;

    if is_period_locked_by_payroll(db, org_id, employee_id, work_date).await? {
        return Err(AppError::CustomForbidden(
            "Period locked by approved payroll run".to_string(),
        ));
    }
    if let Some(ex_date) = existing
        .as_ref()
        .and_then(|ex| ex.get("work_date").and_then(|v| v.as_str()))
    {
        if ex_date != work_date
            && is_period_locked_by_payroll(db, org_id, employee_id, ex_date).await?
        {
            return Err(AppError::CustomForbidden(
                "Period locked by approved payroll run".to_string(),
            ));
        }
    }

    let mut exclude_ids = batch.exclude_ids.clone();
    if let Some(tid) = timesheet_id {
        exclude_ids.insert(tid);
    }
    let project_id = payload.get("project_id").and_then(|v| v.as_i64());
    let contract_id = payload.get("contract_id").and_then(|v| v.as_i64());
    check_overlap_and_duplicate(
        db,
        org_id,
        employee_id,
        work_date,
        project_id,
        parsed_window,
        batch,
        &exclude_ids,
    )
    .await?;

    let day_key = (employee_id, work_date.to_string());
    let already_logged = logged_hours_excluding(db, org_id, employee_id, work_date, &exclude_ids)
        .await?
        + batch.pending_hours.get(&day_key).copied().unwrap_or(0.0);
    let day_total = already_logged + tot_hours;
    if day_total > MAX_HOURS_PER_DAY + 1e-9 {
        return Err(AppError::BadRequest(format!(
            "A worker cannot log more than {MAX_HOURS_PER_DAY} hours on {work_date} \
             ({already_logged} h already logged)"
        )));
    }

    let parsed_date = NaiveDate::parse_from_str(work_date, "%Y-%m-%d").map_err(|_| {
        AppError::BadRequest("work_date must be a valid date (YYYY-MM-DD)".to_string())
    })?;
    if !policy.allow_rest_day_logging
        && tot_hours > 0.0
        && policy.is_rest_day(parsed_date)
        && !is_admin
    {
        return Err(cap_detail_error(
            "REST_DAY_RESTRICTED",
            work_date,
            batch.row_index,
            batch.entry_index,
            tot_hours,
            0.0,
            format!("Rest-day logging is turned off by workspace policy ({work_date})."),
        ));
    }

    let (week_start_d, week_end_d) = policy.week_window(parsed_date);
    let week_start_str = week_start_d.format("%Y-%m-%d").to_string();
    let week_end_str = week_end_d.format("%Y-%m-%d").to_string();
    let week_key = (employee_id, week_start_str.clone());
    let (db_week_tot, db_week_reg) = if policy.max_weekly > 0.0 || policy.overtime_mode != "daily" {
        weekly_totals_excluding(
            db,
            org_id,
            employee_id,
            &week_start_str,
            &week_end_str,
            &exclude_ids,
        )
        .await?
    } else {
        (0.0, 0.0)
    };
    let week_total = db_week_tot
        + batch
            .pending_week_hours
            .get(&week_key)
            .copied()
            .unwrap_or(0.0)
        + tot_hours;
    let prior_week_reg = db_week_reg
        + batch
            .pending_week_regular
            .get(&week_key)
            .copied()
            .unwrap_or(0.0);

    let daily_exceeded =
        policy.max_daily < MAX_HOURS_PER_DAY && day_total > policy.max_daily + 1e-9;
    let weekly_exceeded = policy.max_weekly > 0.0 && week_total > policy.max_weekly + 1e-9;

    let mut override_record: Option<Value> = None;
    let mut cap_override_event: Option<Value> = None;
    if daily_exceeded || weekly_exceeded {
        let entry_reason = payload
            .get("override_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                batch
                    .override_reason
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
            });
        let (code, attempted, cap, msg) = if daily_exceeded {
            (
                "CAP_EXCEEDED",
                day_total,
                policy.max_daily,
                format!(
                    "Daily total of {:.2}h on {} exceeds maximum allowed limit of {:.2}h.",
                    day_total, work_date, policy.max_daily
                ),
            )
        } else {
            (
                "WEEK_CAP_EXCEEDED",
                week_total,
                policy.max_weekly,
                format!(
                    "Weekly total of {:.2}h (week of {}) exceeds maximum allowed limit of {:.2}h.",
                    week_total, week_start_str, policy.max_weekly
                ),
            )
        };

        if policy.max_enforcement == "admin_override" && is_admin {
            let Some(reason) = entry_reason else {
                return Err(cap_detail_error(
                    "OVERRIDE_REASON_REQUIRED",
                    work_date,
                    batch.row_index,
                    batch.entry_index,
                    attempted,
                    cap,
                    format!("{msg} Provide an override reason to save above the limit."),
                ));
            };
            override_record = Some(json!({
                "overridden_by": user_id,
                "overridden_at": Utc::now().to_rfc3339(),
                "reason": reason,
                "daily_cap": policy.max_daily,
                "weekly_cap": policy.max_weekly,
                "attempted_hours": (attempted * 100.0).round() / 100.0,
            }));
            cap_override_event = Some(json!({
                "employee_id": employee_id,
                "work_date": work_date,
                "reason": reason,
                "attempted_hours": (attempted * 100.0).round() / 100.0,
                "daily_cap": policy.max_daily,
                "weekly_cap": policy.max_weekly,
            }));
        } else {
            return Err(cap_detail_error(
                code,
                work_date,
                batch.row_index,
                batch.entry_index,
                attempted,
                cap,
                msg,
            ));
        }
    }

    batch.pending_entries.push(PendingTimeEntry {
        employee_id,
        work_date: work_date.to_string(),
        project_id,
        window: parsed_window,
    });
    *batch.pending_hours.entry(day_key.clone()).or_insert(0.0) += tot_hours;
    if policy.max_weekly > 0.0 || policy.overtime_mode != "daily" {
        *batch
            .pending_week_hours
            .entry(week_key.clone())
            .or_insert(0.0) += tot_hours;
    }

    let is_billable = payload
        .get("is_billable")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    let location = payload
        .get("location")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let notes = payload.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let billing_category = payload
        .get("billing_category")
        .and_then(|v| v.as_str())
        .unwrap_or("standard");
    let start_time = start_time_raw;
    let end_time = end_time_raw;

    let existing_meta = existing
        .as_ref()
        .map(|ex| parse_meta_object(ex.get("meta_json")))
        .unwrap_or_default();
    let existing_snapshot = existing_meta.get("policy_snapshot").cloned();
    let active_ot_mode = existing_snapshot
        .as_ref()
        .and_then(|v| v.get("overtime_mode"))
        .and_then(|v| v.as_str())
        .unwrap_or(policy.overtime_mode.as_str());
    let active_std_daily = existing_snapshot
        .as_ref()
        .and_then(|v| v.as_object())
        .and_then(|m| meta_f64(m, "std_daily"))
        .unwrap_or(policy.std_daily);
    let active_std_weekly = existing_snapshot
        .as_ref()
        .and_then(|v| v.as_object())
        .and_then(|m| meta_f64(m, "std_weekly"))
        .unwrap_or(policy.std_weekly);

    // B3: server-authoritative OT split; client-submitted regular/overtime splits are never trusted.
    let db_day_reg =
        daily_regular_excluding(db, org_id, employee_id, work_date, &exclude_ids).await?;
    let prior_day_reg = db_day_reg
        + batch
            .pending_day_regular
            .get(&day_key)
            .copied()
            .unwrap_or(0.0);
    let (server_reg, server_ot) = split_hours_for_policy(
        tot_hours,
        active_ot_mode,
        active_std_daily,
        active_std_weekly,
        prior_day_reg,
        prior_week_reg,
    );
    let (computed_reg, computed_ot) = (Some(server_reg), Some(server_ot));

    let (rates, unsupported_cost_pay_type) = resolve_timesheet_rates_inner(
        db,
        org_id,
        employee_id,
        work_date,
        tot_hours,
        computed_reg,
        computed_ot,
        payload.get("billing_rate_minor").and_then(|v| v.as_i64()),
        payload
            .get("billing_overtime_rate_minor")
            .and_then(|v| v.as_i64()),
        is_billable,
        project_id,
        Some(location),
        policy,
        existing_snapshot.as_ref(),
        true,
        is_admin,
    )
    .await?;

    *batch.pending_day_regular.entry(day_key).or_insert(0.0) += rates.regular_hours;
    *batch.pending_week_regular.entry(week_key).or_insert(0.0) += rates.regular_hours;

    let total_hours_milli = (tot_hours * 1000.0).round() as i64;
    let regular_hours_milli = (rates.regular_hours * 1000.0).round() as i64;
    let overtime_hours_milli = (rates.overtime_hours * 1000.0).round() as i64;

    let trade_hint = payload.get("trade").and_then(|v| v.as_str()).or_else(|| {
        existing
            .as_ref()
            .and_then(|e| e.get("trade"))
            .and_then(|v| v.as_str())
    });
    let assignment_hint = payload
        .get("assignment_id")
        .and_then(|v| v.as_i64())
        .or_else(|| {
            existing
                .as_ref()
                .and_then(|e| e.get("assignment_id"))
                .and_then(|v| v.as_i64())
        });

    let contract_billing = resolve_contract_billing_for_timesheet(
        db,
        org_id,
        employee_id,
        project_id,
        contract_id,
        work_date,
        parsed_date,
        trade_hint,
        assignment_hint,
        is_holiday,
        &day_status,
        is_billable,
        regular_hours_milli,
        overtime_hours_milli,
        policy,
    )
    .await?;

    let active_ot_mult = existing_snapshot
        .as_ref()
        .and_then(|v| v.as_object())
        .and_then(|m| meta_f64(m, "ot_multiplier"))
        .unwrap_or(policy.ot_multiplier);
    let active_ot_mult_milli = (active_ot_mult * 1000.0).round() as i64;

    let mut cost_rate_m = rates.cost_rate_minor;
    let mut cost_ot_m = rates.cost_overtime_rate_minor;
    // B4: preserve resolved sunday_multiplier / weekend_ot_multiplier costing factor when no override replaces it.
    let mut cost_amount_m = if day_status != "WORKED" {
        0
    } else if (rates.rest_factor - 1.0).abs() > 0.0001 {
        let rest_factor_milli = (rates.rest_factor * 1000.0).round() as i128;
        let total_milli = (regular_hours_milli + overtime_hours_milli) as i128;
        round_div_half_away(
            total_milli * (cost_rate_m as i128) * rest_factor_milli,
            1_000_000,
        )
    } else {
        round_div_half_away(regular_hours_milli as i128 * cost_rate_m as i128, 1000)
            + round_div_half_away(overtime_hours_milli as i128 * cost_ot_m as i128, 1000)
    };

    let mut effective_cost_currency = rates.cost_currency.clone();
    if let Some(ov_cost) = contract_billing
        .as_ref()
        .and_then(|cb| cb.assignment_cost_override_minor)
    {
        // Assignment cost override does not carry a separate cost currency; do not infer from billing currency.
        effective_cost_currency = None;
        cost_rate_m = ov_cost;
        cost_ot_m = round_div_half_away(cost_rate_m as i128 * active_ot_mult_milli as i128, 1000);
        cost_amount_m = if day_status == "WORKED" {
            round_div_half_away(regular_hours_milli as i128 * cost_rate_m as i128, 1000)
                + round_div_half_away(overtime_hours_milli as i128 * cost_ot_m as i128, 1000)
        } else {
            0
        };
    }

    if is_admin {
        if let Some(cr) = payload.get("cost_rate_minor").and_then(|v| v.as_i64()) {
            // Manual cost-rate override uses explicit payload cost_currency only; never infers org/billing currency.
            effective_cost_currency = payload
                .get("cost_currency")
                .and_then(|v| v.as_str())
                .and_then(|c| crate::db::documents::normalize_currency(Some(c)));
            cost_rate_m = cr;
            cost_ot_m = payload
                .get("cost_overtime_rate_minor")
                .and_then(|v| v.as_i64())
                .unwrap_or_else(|| {
                    round_div_half_away(cost_rate_m as i128 * active_ot_mult_milli as i128, 1000)
                });
            cost_amount_m = if day_status == "WORKED" {
                round_div_half_away(regular_hours_milli as i128 * cost_rate_m as i128, 1000)
                    + round_div_half_away(overtime_hours_milli as i128 * cost_ot_m as i128, 1000)
            } else {
                0
            };
        }
    }

    let has_assignment_cost_override = contract_billing
        .as_ref()
        .and_then(|cb| cb.assignment_cost_override_minor)
        .is_some();
    let has_manual_cost_override = is_admin
        && payload
            .get("cost_rate_minor")
            .and_then(|v| v.as_i64())
            .is_some();
    if let Some(ref bad_pay_type) = unsupported_cost_pay_type
        && !has_assignment_cost_override
        && !has_manual_cost_override
    {
        return Err(AppError::BadRequest(timesheet_cost_block_message(
            bad_pay_type,
            is_admin,
        )));
    }

    // Client billing keeps contract public holiday settings separate from worker pay.
    let (
        eff_bill_rate_m,
        eff_bill_ot_m,
        eff_bill_hol_m,
        eff_bill_amt_m,
        min_hours_applied_milli,
        resolved_trade,
        resolved_assignment_id,
        rate_snapshot_val,
    ) = if let Some(ref cb) = contract_billing {
        let mut snap = cb.rate_snapshot_json.clone();
        if let Some(obj) = snap.as_object_mut() {
            if let Some(bill_cur) = obj
                .get("currency")
                .and_then(|v| v.as_str())
                .and_then(|c| crate::db::documents::normalize_currency(Some(c)))
            {
                obj.insert("billing_currency".to_string(), json!(bill_cur));
            }
            if let Some(ref cc) = effective_cost_currency {
                obj.insert("cost_currency".to_string(), json!(cc));
            }
            obj.insert("cost_rate_minor".to_string(), json!(cost_rate_m));
            obj.insert("cost_overtime_rate_minor".to_string(), json!(cost_ot_m));
            obj.insert("cost_amount_minor".to_string(), json!(cost_amount_m));
        }
        (
            cb.billing_rate_minor,
            cb.billing_overtime_rate_minor,
            cb.billing_holiday_rate_minor,
            cb.billable_amount_minor,
            cb.minimum_hours_applied_milli,
            cb.trade.clone(),
            cb.assignment_id,
            snap,
        )
    } else {
        (
            rates.billing_rate_minor,
            rates.billing_overtime_rate_minor,
            0,
            rates.billable_amount_minor,
            0,
            trade_hint.unwrap_or("").trim().to_string(),
            assignment_hint,
            json!({
                "version": 1,
                "cost_currency": effective_cost_currency,
                "billing_rate_minor": rates.billing_rate_minor,
                "billing_overtime_rate_minor": rates.billing_overtime_rate_minor,
                "cost_rate_minor": cost_rate_m,
                "cost_overtime_rate_minor": cost_ot_m,
                "billable_amount_minor": rates.billable_amount_minor,
                "cost_amount_minor": cost_amount_m,
            }),
        )
    };

    let mut meta_map = if payload.get("meta_json").is_some() {
        parse_meta_object(payload.get("meta_json"))
    } else {
        existing_meta.clone()
    };
    let snapshot_val = existing_snapshot.unwrap_or_else(|| {
        let mut snap = policy.snapshot_json();
        if let (Some(obj), Some(Value::Object(prov))) =
            (snap.as_object_mut(), batch.policy_provenance.as_ref())
        {
            for (k, v) in prov {
                obj.insert(k.clone(), v.clone());
            }
        }
        snap
    });
    meta_map
        .entry("policy_snapshot".to_string())
        .or_insert(snapshot_val);
    if let Some(ov) = override_record {
        meta_map.insert("cap_override".to_string(), ov);
    } else if !daily_exceeded && !weekly_exceeded {
        meta_map.remove("cap_override");
    }
    let was_approved_or_signed = existing.as_ref().is_some_and(|ex| {
        matches!(
            ex.get("status").and_then(|v| v.as_str()).unwrap_or(""),
            "APPROVED" | "CLIENT_SIGNED"
        )
    });
    if was_approved_or_signed {
        meta_map.insert(
            "approval_reset_at".to_string(),
            json!(Utc::now().to_rfc3339()),
        );
    } else if let Some(prev_reset) = existing_meta.get("approval_reset_at") {
        meta_map
            .entry("approval_reset_at".to_string())
            .or_insert_with(|| prev_reset.clone());
    }
    let meta_str = Value::Object(meta_map).to_string();

    let opt_i64 = |v: Option<i64>| v.map(libsql::Value::Integer).unwrap_or(libsql::Value::Null);
    let opt_text = |v: Option<&str>| {
        v.map(|s| libsql::Value::Text(s.to_string()))
            .unwrap_or(libsql::Value::Null)
    };
    let ts_cols = timesheet_columns(db).await?;
    let has_p3_cols = ts_cols.contains("rate_snapshot_json");

    let mut params = vec![
        libsql::Value::Integer(employee_id),
        opt_i64(project_id),
        opt_i64(contract_id),
        libsql::Value::Text(work_date.to_string()),
        opt_text(start_time),
        opt_text(end_time),
        libsql::Value::Integer(break_minutes),
        libsql::Value::Real(tot_hours),
        libsql::Value::Real(rates.regular_hours),
        libsql::Value::Real(rates.overtime_hours),
        libsql::Value::Integer(if is_billable { 1 } else { 0 }),
        libsql::Value::Text(billing_category.to_string()),
        libsql::Value::Integer(cost_rate_m),
        libsql::Value::Text(rates.cost_pay_type),
        libsql::Value::Integer(cost_ot_m),
        libsql::Value::Integer(eff_bill_rate_m),
        libsql::Value::Integer(eff_bill_ot_m),
        libsql::Value::Integer(cost_amount_m),
        libsql::Value::Integer(eff_bill_amt_m),
        libsql::Value::Text(notes.to_string()),
        libsql::Value::Text(location.to_string()),
        libsql::Value::Text(meta_str),
    ];

    let rate_snap_str = rate_snapshot_val.to_string();
    let mut p3_cols_sql = String::new();
    if has_p3_cols {
        params.push(libsql::Value::Text(resolved_trade.clone()));
        params.push(opt_i64(resolved_assignment_id));
        params.push(libsql::Value::Integer(if is_holiday { 1 } else { 0 }));
        params.push(libsql::Value::Text(day_status.clone()));
        params.push(libsql::Value::Integer(total_hours_milli));
        params.push(libsql::Value::Integer(regular_hours_milli));
        params.push(libsql::Value::Integer(overtime_hours_milli));
        params.push(libsql::Value::Integer(min_hours_applied_milli));
        params.push(libsql::Value::Integer(eff_bill_hol_m));
        params.push(libsql::Value::Integer(0));
        p3_cols_sql = ", trade = ?, assignment_id = ?, is_holiday = ?, day_status = ?, \
             total_hours_milli = ?, regular_hours_milli = ?, overtime_hours_milli = ?, \
             minimum_hours_applied_milli = ?, billing_holiday_rate_minor = ?, cost_holiday_rate_minor = ?"
            .to_string();
    }

    let event_payload = json!({
        "employee_id": employee_id,
        "project_id": project_id,
        "contract_id": contract_id,
        "work_date": work_date,
        "total_hours": tot_hours
    });

    if let Some(ex) = existing {
        let tid = ex.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let ex_status = ex.get("status").and_then(|v| v.as_str()).unwrap_or("");
        let was_approved_or_signed = ex_status == "APPROVED" || ex_status == "CLIENT_SIGNED";

        let approval_reset_event = if was_approved_or_signed {
            Some(json!({
                "prev_status": ex_status,
                "had_client_signature": ex.get("client_signed_at").is_some_and(|v| !v.is_null()),
                "had_signature_waiver": ex.get("signature_waived_at").is_some_and(|v| !v.is_null()),
                "prev_total_hours": ex.get("total_hours"),
                "new_total_hours": tot_hours,
                "prev_policy_snapshot": existing_meta.get("policy_snapshot"),
                "prev_rate_snapshot": ex.get("rate_snapshot_json"),
                "reset_by": user_id,
            }))
        } else {
            None
        };

        let status_clause = if was_approved_or_signed {
            if has_p3_cols {
                params.push(libsql::Value::Text("{}".to_string()));
                ", status = 'DRAFT', approved_at = NULL, approved_by_user_id = NULL, \
                 client_signed_at = NULL, client_signed_by = '', client_signed_recorded_by_user_id = NULL, \
                 client_signature_attachment_id = NULL, signature_waived_at = NULL, \
                 signature_waived_by_user_id = NULL, signature_waiver_reason = '', rate_snapshot_json = ?, \
                 rejection_reason = ''"
            } else {
                ", status = 'DRAFT', approved_at = NULL, approved_by_user_id = NULL, rejection_reason = ''"
            }
        } else if is_admin {
            if has_p3_cols {
                params.push(libsql::Value::Text(rate_snap_str));
                params.push(libsql::Value::Integer(user_id));
                ", rate_snapshot_json = ?, status = 'APPROVED', approved_at = (datetime('now')), approved_by_user_id = ?, rejection_reason = ''"
            } else {
                params.push(libsql::Value::Integer(user_id));
                ", status = 'APPROVED', approved_at = (datetime('now')), approved_by_user_id = ?, rejection_reason = ''"
            }
        } else if has_p3_cols {
            params.push(libsql::Value::Text(rate_snap_str));
            ", rate_snapshot_json = ?"
        } else {
            ""
        };

        params.push(libsql::Value::Integer(org_id));
        params.push(libsql::Value::Integer(tid));
        let sql = format!(
            "UPDATE timesheets SET \
                employee_id = ?, project_id = ?, contract_id = ?, work_date = ?, \
                start_time = ?, end_time = ?, break_minutes = ?, total_hours = ?, \
                regular_hours = ?, overtime_hours = ?, is_billable = ?, billing_category = ?, \
                cost_rate_minor = ?, cost_pay_type = ?, cost_overtime_rate_minor = ?, \
                billing_rate_minor = ?, billing_overtime_rate_minor = ?, \
                cost_amount_minor = ?, billable_amount_minor = ?, notes = ?, location = ?, \
                meta_json = ?{p3_cols_sql}, updated_at = (datetime('now')){status_clause} \
             WHERE org_id = ? AND id = ?"
        );
        Ok(PreparedSave {
            id: Some(tid),
            sql,
            params,
            event_payload,
            cap_override_event,
            approval_reset_event,
        })
    } else {
        let mut insert_params = vec![libsql::Value::Integer(org_id)];
        insert_params.extend(params);
        let p3_col_names = if has_p3_cols {
            insert_params.push(libsql::Value::Text(rate_snap_str));
            ", trade, assignment_id, is_holiday, day_status, total_hours_milli, \
             regular_hours_milli, overtime_hours_milli, minimum_hours_applied_milli, \
             billing_holiday_rate_minor, cost_holiday_rate_minor, rate_snapshot_json"
        } else {
            ""
        };
        let p3_placeholders = if has_p3_cols {
            ", ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?"
        } else {
            ""
        };
        let status_sql = if is_admin {
            insert_params.push(libsql::Value::Integer(user_id));
            "'APPROVED', (datetime('now')), ?"
        } else {
            "'DRAFT', NULL, NULL"
        };
        let sql = format!(
            "INSERT INTO timesheets ( \
                org_id, employee_id, project_id, contract_id, work_date, start_time, end_time, \
                break_minutes, total_hours, regular_hours, overtime_hours, \
                is_billable, billing_category, cost_rate_minor, cost_pay_type, \
                cost_overtime_rate_minor, billing_rate_minor, billing_overtime_rate_minor, \
                cost_amount_minor, billable_amount_minor, notes, location, meta_json{p3_col_names}, \
                status, approved_at, approved_by_user_id \
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?{p3_placeholders}, {status_sql})"
        );
        Ok(PreparedSave {
            id: None,
            sql,
            params: insert_params,
            event_payload,
            cap_override_event,
            approval_reset_event: None,
        })
    }
}

pub async fn save_timesheet(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: &Value,
    timesheet_id: Option<i64>,
    is_admin: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;
    let mut batch = BatchContext {
        override_reason: payload
            .get("override_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ..Default::default()
    };
    let prepared = prepare_timesheet_save(
        &tx,
        org_id,
        payload,
        timesheet_id,
        user_id,
        is_admin,
        &mut batch,
    )
    .await?;
    let mut uow = UnitOfWork::new(&tx, org_id);
    let existing_id = prepared.id;
    prepared.queue(&mut uow, user_id, true);
    let committed_id = uow.commit_in_transaction().await?;
    tx.commit().await?;
    get_timesheet(db, org_id, existing_id.unwrap_or(committed_id), is_admin).await
}

pub async fn import_timesheets(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: &Value,
    is_admin: bool,
) -> Result<Value, AppError> {
    let dry_run = payload
        .get("dry_run")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let rows = payload
        .get("rows")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if rows.is_empty() || rows.len() > 500 {
        return Err(AppError::UnprocessableEntity(
            "Timesheet import accepts 1 to 500 rows per request".to_string(),
        ));
    }
    let duplicates = payload
        .get("duplicates")
        .and_then(|v| v.as_str())
        .unwrap_or("update");

    // Resolve lookup maps for employees and projects
    let mut emp_by_code: HashMap<String, i64> = HashMap::new();
    let mut emp_by_name: HashMap<String, i64> = HashMap::new();
    let mut e_rows = db
        .query(
            "SELECT id, employee_code, name FROM employees WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    while let Some(r) = e_rows.next().await? {
        let j = row_to_json(&r)?;
        let eid = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let code = j
            .get("employee_code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let name = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !code.is_empty() {
            emp_by_code.entry(code).or_insert(eid);
        }
        if !name.is_empty() {
            emp_by_name.entry(name).or_insert(eid);
        }
    }

    let mut proj_by_name: HashMap<String, i64> = HashMap::new();
    let mut p_rows = db
        .query(
            "SELECT id, name FROM projects WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    while let Some(r) = p_rows.next().await? {
        let j = row_to_json(&r)?;
        let pid = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let name = j
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !name.is_empty() {
            proj_by_name.entry(name).or_insert(pid);
        }
    }

    let get_str = |r: &Value, k: &str| -> String {
        r.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let get_f64 = |r: &Value, k: &str| -> Option<f64> {
        match r.get(k) {
            Some(Value::Number(n)) => n.as_f64(),
            Some(Value::String(s)) if !s.trim().is_empty() => s.trim().parse::<f64>().ok(),
            _ => None,
        }
    };

    struct ValidTimesheetRow {
        idx: usize,
        employee_id: i64,
        project_id: Option<i64>,
        work_date: String,
        payload: Value,
    }

    let mut errors: Vec<Value> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    let mut validated: Vec<Option<ValidTimesheetRow>> = Vec::with_capacity(rows.len());

    for (idx, r) in rows.iter().enumerate() {
        let emp_code = get_str(r, "employee_code").to_lowercase();
        let emp_name = {
            let n = get_str(r, "employee_name").to_lowercase();
            if n.is_empty() {
                get_str(r, "employee").to_lowercase()
            } else {
                n
            }
        };
        let emp_id = r
            .get("employee_id")
            .and_then(|v| v.as_i64())
            .filter(|&id| id > 0)
            .or_else(|| {
                (!emp_code.is_empty())
                    .then(|| emp_by_code.get(&emp_code).copied())
                    .flatten()
            })
            .or_else(|| {
                (!emp_name.is_empty())
                    .then(|| emp_by_name.get(&emp_name).copied())
                    .flatten()
            });
        let Some(eid) = emp_id else {
            errors.push(json!({
                "index": idx,
                "field": "employee_code",
                "message": "Employee could not be matched by employee_code or employee_name",
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        };

        let work_date = get_str(r, "work_date");
        if NaiveDate::parse_from_str(&work_date, "%Y-%m-%d").is_err() {
            errors.push(json!({
                "index": idx,
                "field": "work_date",
                "message": "work_date must use YYYY-MM-DD format",
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        }

        let Some(total_hours) = get_f64(r, "total_hours").filter(|&h| h > 0.0 && h <= 24.0) else {
            errors.push(json!({
                "index": idx,
                "field": "total_hours",
                "message": "total_hours must be greater than 0 and at most 24",
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        };

        let proj_str = {
            let p1 = get_str(r, "project_name").to_lowercase();
            if p1.is_empty() {
                get_str(r, "project").to_lowercase()
            } else {
                p1
            }
        };
        let project_id = r
            .get("project_id")
            .and_then(|v| v.as_i64())
            .filter(|&id| id > 0)
            .or_else(|| {
                (!proj_str.is_empty())
                    .then(|| proj_by_name.get(&proj_str).copied())
                    .flatten()
            });
        if !proj_str.is_empty() && project_id.is_none() {
            errors.push(json!({
                "index": idx,
                "field": "project",
                "message": format!("Project '{}' not found", proj_str),
            }));
            results.push(json!({ "index": idx, "action": "error", "timesheet_id": Value::Null }));
            validated.push(None);
            continue;
        }

        let is_billable = match r.get("is_billable") {
            Some(Value::Bool(b)) => *b,
            Some(Value::String(s)) => {
                let l = s.trim().to_ascii_lowercase();
                !matches!(l.as_str(), "no" | "false" | "0" | "n")
            }
            _ => true,
        };

        let billing_category = {
            let bc = get_str(r, "billing_category");
            if bc.is_empty() {
                "standard".to_string()
            } else {
                bc
            }
        };

        let ts_payload = json!({
            "employee_id": eid,
            "project_id": project_id,
            "work_date": work_date,
            "total_hours": total_hours,
            "regular_hours": get_f64(r, "regular_hours"),
            "overtime_hours": get_f64(r, "overtime_hours"),
            "is_billable": is_billable,
            "billing_category": billing_category,
            "location": get_str(r, "location"),
            "notes": get_str(r, "notes"),
        });

        validated.push(Some(ValidTimesheetRow {
            idx,
            employee_id: eid,
            project_id,
            work_date,
            payload: ts_payload,
        }));
    }

    // Existing (employee_id, project_id_or_0, work_date) index for duplicate resolution
    let mut existing_map: HashMap<(i64, i64, String), (i64, String)> = HashMap::new();
    let mut ts_rows = db
        .query(
            "SELECT id, employee_id, COALESCE(project_id, 0) AS pid, work_date, status FROM timesheets WHERE org_id = ?",
            [libsql::Value::Integer(org_id)],
        )
        .await?;
    while let Some(r) = ts_rows.next().await? {
        let j = row_to_json(&r)?;
        let tid = j.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let eid = j.get("employee_id").and_then(|v| v.as_i64()).unwrap_or(0);
        let pid = j.get("pid").and_then(|v| v.as_i64()).unwrap_or(0);
        let wd = j
            .get("work_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let st = j
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("DRAFT")
            .to_string();
        existing_map.insert((eid, pid, wd), (tid, st));
    }

    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut skipped = 0_i64;
    let will_commit = !dry_run && errors.is_empty();

    if will_commit {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .await?;
        let mut batch = BatchContext::default();
        let mut uow = UnitOfWork::new(&tx, org_id);

        for item in validated.into_iter().flatten() {
            let key = (
                item.employee_id,
                item.project_id.unwrap_or(0),
                item.work_date.clone(),
            );
            if let Some((tid, st)) = existing_map.get(&key).cloned() {
                if duplicates == "skip"
                    || st == "LOCKED"
                    || st == "APPROVED"
                    || st == "CLIENT_SIGNED"
                {
                    skipped += 1;
                    results
                        .push(json!({ "index": item.idx, "action": "skip", "timesheet_id": tid }));
                    continue;
                }
                let prepared = prepare_timesheet_save(
                    &tx,
                    org_id,
                    &item.payload,
                    Some(tid),
                    user_id,
                    is_admin,
                    &mut batch,
                )
                .await?;
                prepared.queue(&mut uow, user_id, true);
                updated += 1;
                results.push(json!({ "index": item.idx, "action": "update", "timesheet_id": tid }));
            } else {
                let prepared = prepare_timesheet_save(
                    &tx,
                    org_id,
                    &item.payload,
                    None,
                    user_id,
                    is_admin,
                    &mut batch,
                )
                .await?;
                prepared.queue(&mut uow, user_id, true);
                created += 1;
                results.push(
                    json!({ "index": item.idx, "action": "create", "timesheet_id": Value::Null }),
                );
            }
        }

        uow.commit_in_transaction().await?;
        crate::db::events::emit_event(
            &tx,
            org_id,
            "timesheet.imported",
            "timesheets",
            org_id,
            Some(&json!({ "created": created, "updated": updated, "skipped": skipped })),
            Some(user_id),
        )
        .await?;
        tx.commit().await?;
    } else {
        for item in validated.into_iter().flatten() {
            let key = (
                item.employee_id,
                item.project_id.unwrap_or(0),
                item.work_date,
            );
            if let Some((tid, st)) = existing_map.get(&key) {
                if duplicates == "skip"
                    || st == "LOCKED"
                    || st == "APPROVED"
                    || st == "CLIENT_SIGNED"
                {
                    skipped += 1;
                    results
                        .push(json!({ "index": item.idx, "action": "skip", "timesheet_id": tid }));
                } else {
                    updated += 1;
                    results.push(
                        json!({ "index": item.idx, "action": "update", "timesheet_id": tid }),
                    );
                }
            } else {
                created += 1;
                results.push(
                    json!({ "index": item.idx, "action": "create", "timesheet_id": Value::Null }),
                );
            }
        }
    }

    Ok(json!({
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "warnings": [],
        "results": results,
    }))
}

/// Saves one worker's whole week (creates, edits and removals) inside a single
/// immediate write transaction, so parallel project saves cannot bypass caps.
pub async fn preview_timesheet_week(
    db: &Connection,
    org_id: i64,
    payload: &Value,
) -> Result<Value, AppError> {
    let employee_id = payload
        .get("employee_id")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;
    let week_start = payload
        .get("week_start")
        .and_then(Value::as_str)
        .unwrap_or("");
    let start = crate::db::workforce_policy::parse_ymd(week_start, "week_start")?;
    let week_end_str = (start + chrono::Duration::days(6))
        .format("%Y-%m-%d")
        .to_string();
    let period_versions = crate::db::workforce_policy::check_period_policy_versions(
        db,
        org_id,
        week_start,
        &week_end_str,
    )
    .await?;
    let mixed_versions = period_versions.len() > 1;
    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
        db,
        org_id,
        Some(employee_id),
        week_start,
        false,
    )
    .await?;
    let policy = crate::db::workforce_policy::resolved_to_org_policy(&resolved);

    let entries = payload
        .get("entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut exclude_ids: HashSet<i64> = payload
        .get("delete_ids")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_i64).collect())
        .unwrap_or_default();
    for entry in &entries {
        if let Some(tid) = entry.get("id").and_then(Value::as_i64) {
            exclude_ids.insert(tid);
        }
    }

    let (_, db_week_reg) = if policy.overtime_mode != "daily" {
        weekly_totals_excluding(
            db,
            org_id,
            employee_id,
            week_start,
            &week_end_str,
            &exclude_ids,
        )
        .await?
    } else {
        (0.0, 0.0)
    };
    let mut pending_week_reg = db_week_reg;
    let mut pending_day_reg: HashMap<String, f64> = HashMap::new();
    let mut preview_rows: Vec<Value> = Vec::new();
    let mut total_all = 0.0;
    let mut total_reg = 0.0;
    let mut total_ot = 0.0;

    for entry in &entries {
        let wd = entry.get("work_date").and_then(Value::as_str).unwrap_or("");
        let tot = entry
            .get("total_hours")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .max(0.0);
        if tot == 0.0 {
            continue;
        }
        let prior_day = if let Some(v) = pending_day_reg.get(wd) {
            *v
        } else {
            let db_d = daily_regular_excluding(db, org_id, employee_id, wd, &exclude_ids).await?;
            pending_day_reg.insert(wd.to_string(), db_d);
            db_d
        };
        let (reg, ot) = split_hours_for_policy(
            tot,
            &policy.overtime_mode,
            policy.std_daily,
            policy.std_weekly,
            prior_day,
            pending_week_reg,
        );
        pending_day_reg.insert(wd.to_string(), prior_day + reg);
        pending_week_reg += reg;
        total_all += tot;
        total_reg += reg;
        total_ot += ot;
        preview_rows.push(json!({
            "work_date": wd,
            "project_id": entry.get("project_id").and_then(Value::as_i64),
            "total_hours": (tot * 1000.0).round() / 1000.0,
            "regular_hours": (reg * 1000.0).round() / 1000.0,
            "overtime_hours": (ot * 1000.0).round() / 1000.0,
        }));
    }

    Ok(json!({
        "policy_token": resolved.policy_token,
        "mixed_versions": mixed_versions,
        "working_hours": resolved.working_hours,
        "workweek": resolved.workweek,
        "safety_limits": resolved.safety_limits,
        "warnings": resolved.warnings,
        "entries": preview_rows,
        "totals": {
            "total_hours": (total_all * 1000.0).round() / 1000.0,
            "regular_hours": (total_reg * 1000.0).round() / 1000.0,
            "overtime_hours": (total_ot * 1000.0).round() / 1000.0,
        }
    }))
}

pub async fn save_timesheet_week(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    payload: &Value,
    is_admin: bool,
) -> Result<Value, AppError> {
    let employee_id = payload
        .get("employee_id")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    crate::db::verify_child(db, org_id, "employees", employee_id).await?;

    let week_start = payload
        .get("week_start")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let start = if week_start.len() == 10 {
        NaiveDate::parse_from_str(week_start, "%Y-%m-%d").ok()
    } else {
        None
    }
    .ok_or_else(|| {
        AppError::BadRequest("week_start must be a valid date (YYYY-MM-DD)".to_string())
    })?;
    let week_end = start + chrono::Duration::days(6);
    let in_week = |d: &str| {
        NaiveDate::parse_from_str(d, "%Y-%m-%d")
            .map(|d| d >= start && d <= week_end)
            .unwrap_or(false)
    };

    let entries = payload
        .get("entries")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let delete_ids: Vec<i64> = payload
        .get("delete_ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_i64()).collect())
        .unwrap_or_default();
    if entries.len() + delete_ids.len() > MAX_WEEK_ENTRIES {
        return Err(AppError::BadRequest(format!(
            "A week save accepts at most {MAX_WEEK_ENTRIES} changes"
        )));
    }

    let mut batch = BatchContext {
        override_reason: payload
            .get("override_reason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ..Default::default()
    };
    let mut touched = HashSet::new();
    for tid in &delete_ids {
        if !touched.insert(*tid) {
            return Err(AppError::BadRequest(format!(
                "Timesheet {tid} appears more than once"
            )));
        }
        batch.exclude_ids.insert(*tid);
    }
    for entry in &entries {
        if let Some(tid) = entry.get("id").and_then(|v| v.as_i64()) {
            if !touched.insert(tid) {
                return Err(AppError::BadRequest(format!(
                    "Timesheet {tid} appears more than once"
                )));
            }
            batch.exclude_ids.insert(tid);
        }
    }

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;
    let week_end_str = week_end.format("%Y-%m-%d").to_string();
    let period_versions = crate::db::workforce_policy::check_period_policy_versions(
        &tx,
        org_id,
        week_start,
        &week_end_str,
    )
    .await?;
    if period_versions.len() > 1 {
        let boundaries: Vec<String> = period_versions
            .iter()
            .skip(1)
            .map(|v| format!("v{} ({})", v.version_number, v.effective_from))
            .collect();
        return Err(AppError::Conflict(format!(
            "This week spans multiple business default policy versions ({}). Split transitions inside a single week are blocked until transition-week rules are defined.",
            boundaries.join(", ")
        )));
    }
    let resolved_policy = crate::db::workforce_policy::resolve_workforce_policy(
        &tx,
        org_id,
        Some(employee_id),
        week_start,
        false,
    )
    .await?;
    check_expected_policy_token(payload, &resolved_policy)?;
    batch.policy_provenance = Some(policy_provenance_json(&resolved_policy));
    let policy = crate::db::workforce_policy::resolved_to_org_policy(&resolved_policy);
    let mut uow = UnitOfWork::new(&tx, org_id);
    let mut created = 0_i64;
    let mut updated = 0_i64;
    let mut deleted = 0_i64;

    for tid in &delete_ids {
        let row = crate::db::verify_child(&tx, org_id, "timesheets", *tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "This timesheet is already archived.".into(),
            ));
        }
        let owner = row.get("employee_id").and_then(|v| v.as_i64());
        let date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
        if owner != Some(employee_id) || !in_week(date) {
            return Err(AppError::BadRequest(format!(
                "Timesheet {tid} is not part of this worker's week"
            )));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "LOCKED"
            || status == "APPROVED"
            || status == "CLIENT_SIGNED"
            || row.get("invoice_id").is_some_and(|value| !value.is_null())
        {
            return Err(AppError::CustomForbidden(
                "Cannot delete approved, signed, or locked timesheets".to_string(),
            ));
        }
        if is_period_locked_by_payroll(&tx, org_id, employee_id, date).await? {
            return Err(AppError::CustomForbidden(
                "Period locked by approved payroll run".to_string(),
            ));
        }
        uow.add(
            "UPDATE timesheets SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ? AND archived_at IS NULL",
            vec![libsql::Value::Integer(org_id), libsql::Value::Integer(*tid)],
        );
        uow.event("timesheet.archived", "timesheets", *tid, json!({}));
        deleted += 1;
    }

    for (idx, entry) in entries.iter().enumerate() {
        let mut entry = entry.clone();
        let existing_id = entry.get("id").and_then(|v| v.as_i64());
        let date = entry
            .get("work_date")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !in_week(&date) {
            return Err(AppError::BadRequest(format!(
                "work_date {date} is outside the week starting {week_start}"
            )));
        }
        if let Some(tid) = existing_id {
            let row = crate::db::verify_child(&tx, org_id, "timesheets", tid).await?;
            let owner = row.get("employee_id").and_then(|v| v.as_i64());
            let old_date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
            if owner != Some(employee_id) || !in_week(old_date) {
                return Err(AppError::BadRequest(format!(
                    "Timesheet {tid} is not part of this worker's week"
                )));
            }
        }
        entry["employee_id"] = json!(employee_id);
        batch.entry_index = Some(idx);
        batch.row_index = entry
            .get("row_index")
            .and_then(|v| v.as_u64())
            .and_then(|v| usize::try_from(v).ok());
        let prepared = prepare_timesheet_save_with_policy(
            &tx,
            org_id,
            &entry,
            existing_id,
            user_id,
            is_admin,
            &mut batch,
            &policy,
        )
        .await?;
        if prepared.id.is_some() {
            updated += 1;
        } else {
            created += 1;
        }
        prepared.queue(&mut uow, user_id, false);
    }

    if created + updated + deleted > 0 {
        uow.event(
            "timesheet.week_saved",
            "employees",
            employee_id,
            json!({
                "week_start": week_start,
                "created": created,
                "updated": updated,
                "deleted": deleted,
                "saved_by": user_id
            }),
        );
        uow.commit_in_transaction().await?;
    } else {
        drop(uow);
    }
    tx.commit().await?;

    let end = week_end.format("%Y-%m-%d").to_string();
    let rows = list_timesheets_paginated(
        db,
        org_id,
        Some(employee_id),
        None,
        Some(week_start),
        Some(&end),
        None,
        is_admin,
        Some(MAX_WEEK_ENTRIES as i64 * 2),
        None,
    )
    .await?;
    Ok(json!({
        "entries": rows,
        "created": created,
        "updated": updated,
        "deleted": deleted,
    }))
}

pub async fn submit_timesheets(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_ids: &[i64],
) -> Result<i64, AppError> {
    let mut fallback_policy: Option<OrgWorkforcePolicy> = None;
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "DRAFT" || status == "REJECTED" {
            let mut meta = parse_meta_object(row.get("meta_json"));
            if !meta.contains_key("policy_snapshot") {
                let emp_id = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
                let wd = row.get("work_date").and_then(Value::as_str).unwrap_or("");
                let snap = if emp_id > 0
                    && wd.len() == 10
                    && NaiveDate::parse_from_str(wd, "%Y-%m-%d").is_ok()
                {
                    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
                        db,
                        org_id,
                        Some(emp_id),
                        wd,
                        false,
                    )
                    .await?;
                    let mut s = crate::db::workforce_policy::resolved_to_org_policy(&resolved)
                        .snapshot_json();
                    if let Value::Object(ref mut m) = s {
                        m.insert("provenance".to_string(), policy_provenance_json(&resolved));
                    }
                    s
                } else {
                    if fallback_policy.is_none() {
                        fallback_policy = Some(load_org_workforce_policy(db, org_id).await?);
                    }
                    fallback_policy.as_ref().unwrap().snapshot_json()
                };
                meta.insert("policy_snapshot".to_string(), snap);
            }
            let meta_str = Value::Object(meta).to_string();
            uow.add(
                "UPDATE timesheets SET status = 'SUBMITTED', submitted_at = (datetime('now')), \
                 rejection_reason = '', meta_json = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![
                    libsql::Value::Text(meta_str),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(tid),
                ],
            );
            uow.event("timesheet.submitted", "timesheets", tid, json!({}));
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn approve_timesheets(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    timesheet_ids: &[i64],
) -> Result<i64, AppError> {
    let mut fallback_policy: Option<OrgWorkforcePolicy> = None;
    let ts_cols = timesheet_columns(db).await?;
    let has_p3_cols = ts_cols.contains("rate_snapshot_json");
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "SUBMITTED" {
            let mut meta = parse_meta_object(row.get("meta_json"));
            meta.remove("approval_reset_at");
            if !meta.contains_key("policy_snapshot") {
                let emp_id = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
                let wd = row.get("work_date").and_then(Value::as_str).unwrap_or("");
                let snap = if emp_id > 0
                    && wd.len() == 10
                    && NaiveDate::parse_from_str(wd, "%Y-%m-%d").is_ok()
                {
                    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
                        db,
                        org_id,
                        Some(emp_id),
                        wd,
                        false,
                    )
                    .await?;
                    let mut s = crate::db::workforce_policy::resolved_to_org_policy(&resolved)
                        .snapshot_json();
                    if let Value::Object(ref mut m) = s {
                        m.insert("provenance".to_string(), policy_provenance_json(&resolved));
                    }
                    s
                } else {
                    if fallback_policy.is_none() {
                        fallback_policy = Some(load_org_workforce_policy(db, org_id).await?);
                    }
                    fallback_policy.as_ref().unwrap().snapshot_json()
                };
                meta.insert("policy_snapshot".to_string(), snap);
            }
            let meta_str = Value::Object(meta).to_string();

            if has_p3_cols {
                let emp_id = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
                let proj_id = row.get("project_id").and_then(Value::as_i64);
                let con_id = row.get("contract_id").and_then(Value::as_i64);
                let wd = row.get("work_date").and_then(Value::as_str).unwrap_or("");
                let trade_hint = row.get("trade").and_then(Value::as_str);
                let assign_hint = row.get("assignment_id").and_then(Value::as_i64);
                let is_hol = row.get("is_holiday").and_then(Value::as_i64).unwrap_or(0) != 0;
                let day_st = row
                    .get("day_status")
                    .and_then(Value::as_str)
                    .unwrap_or("WORKED");
                let is_bill = row.get("is_billable").and_then(Value::as_i64).unwrap_or(1) != 0;
                let reg_milli = row
                    .get("regular_hours_milli")
                    .and_then(Value::as_i64)
                    .filter(|&v| {
                        v > 0
                            || row
                                .get("regular_hours")
                                .and_then(Value::as_f64)
                                .unwrap_or(0.0)
                                == 0.0
                    })
                    .unwrap_or_else(|| {
                        (row.get("regular_hours")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.0)
                            * 1000.0)
                            .round() as i64
                    });
                let ot_milli = row
                    .get("overtime_hours_milli")
                    .and_then(Value::as_i64)
                    .filter(|&v| {
                        v > 0
                            || row
                                .get("overtime_hours")
                                .and_then(Value::as_f64)
                                .unwrap_or(0.0)
                                == 0.0
                    })
                    .unwrap_or_else(|| {
                        (row.get("overtime_hours")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.0)
                            * 1000.0)
                            .round() as i64
                    });

                let parsed_d = NaiveDate::parse_from_str(wd, "%Y-%m-%d").ok();
                let computed = if let Some(pd) = parsed_d {
                    let resolved = crate::db::workforce_policy::resolve_workforce_policy(
                        db,
                        org_id,
                        Some(emp_id),
                        wd,
                        false,
                    )
                    .await?;
                    let row_policy = crate::db::workforce_policy::resolved_to_org_policy(&resolved);
                    resolve_contract_billing_for_timesheet(
                        db,
                        org_id,
                        emp_id,
                        proj_id,
                        con_id,
                        wd,
                        pd,
                        trade_hint,
                        assign_hint,
                        is_hol,
                        day_st,
                        is_bill,
                        reg_milli,
                        ot_milli,
                        &row_policy,
                    )
                    .await?
                } else {
                    None
                };

                let prior_cost_currency = row
                    .get("rate_snapshot_json")
                    .and_then(|v| match v {
                        Value::Object(m) => Some(m.clone()),
                        Value::String(s) => {
                            serde_json::from_str::<serde_json::Map<String, Value>>(s).ok()
                        }
                        _ => None,
                    })
                    .and_then(|m| {
                        m.get("cost_currency")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    })
                    .and_then(|c| crate::db::documents::normalize_currency(Some(c.as_str())));

                if let Some(cb) = computed {
                    let mut snap = cb.rate_snapshot_json.clone();
                    let cost_rate_m = row
                        .get("cost_rate_minor")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let cost_ot_m = row
                        .get("cost_overtime_rate_minor")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    let cost_amt_m = row
                        .get("cost_amount_minor")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    if let Some(obj) = snap.as_object_mut() {
                        if let Some(bill_cur) = obj
                            .get("currency")
                            .and_then(|v| v.as_str())
                            .and_then(|c| crate::db::documents::normalize_currency(Some(c)))
                        {
                            obj.insert("billing_currency".to_string(), json!(bill_cur));
                        }
                        if let Some(ref cc) = prior_cost_currency {
                            obj.insert("cost_currency".to_string(), json!(cc));
                        }
                        obj.insert("cost_rate_minor".to_string(), json!(cost_rate_m));
                        obj.insert("cost_overtime_rate_minor".to_string(), json!(cost_ot_m));
                        obj.insert("cost_amount_minor".to_string(), json!(cost_amt_m));
                    }
                    uow.add(
                        "UPDATE timesheets SET status = 'APPROVED', approved_at = (datetime('now')), \
                         approved_by_user_id = ?, meta_json = ?, trade = ?, assignment_id = ?, \
                         billing_rate_minor = ?, billing_overtime_rate_minor = ?, billing_holiday_rate_minor = ?, \
                         minimum_hours_applied_milli = ?, billable_amount_minor = ?, rate_snapshot_json = ?, \
                         updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                        vec![
                            libsql::Value::Integer(user_id),
                            libsql::Value::Text(meta_str),
                            libsql::Value::Text(cb.trade),
                            cb.assignment_id
                                .map(libsql::Value::Integer)
                                .unwrap_or(libsql::Value::Null),
                            libsql::Value::Integer(cb.billing_rate_minor),
                            libsql::Value::Integer(cb.billing_overtime_rate_minor),
                            libsql::Value::Integer(cb.billing_holiday_rate_minor),
                            libsql::Value::Integer(cb.minimum_hours_applied_milli),
                            libsql::Value::Integer(cb.billable_amount_minor),
                            libsql::Value::Text(snap.to_string()),
                            libsql::Value::Integer(org_id),
                            libsql::Value::Integer(tid),
                        ],
                    );
                } else {
                    let fallback_snap = json!({
                        "version": 1,
                        "cost_currency": prior_cost_currency,
                        "billing_rate_minor": row.get("billing_rate_minor").and_then(Value::as_i64).unwrap_or(0),
                        "billing_overtime_rate_minor": row.get("billing_overtime_rate_minor").and_then(Value::as_i64).unwrap_or(0),
                        "cost_rate_minor": row.get("cost_rate_minor").and_then(Value::as_i64).unwrap_or(0),
                        "cost_overtime_rate_minor": row.get("cost_overtime_rate_minor").and_then(Value::as_i64).unwrap_or(0),
                        "billable_amount_minor": row.get("billable_amount_minor").and_then(Value::as_i64).unwrap_or(0),
                        "cost_amount_minor": row.get("cost_amount_minor").and_then(Value::as_i64).unwrap_or(0),
                    });
                    uow.add(
                        "UPDATE timesheets SET status = 'APPROVED', approved_at = (datetime('now')), \
                         approved_by_user_id = ?, meta_json = ?, rate_snapshot_json = ?, \
                         updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                        vec![
                            libsql::Value::Integer(user_id),
                            libsql::Value::Text(meta_str),
                            libsql::Value::Text(fallback_snap.to_string()),
                            libsql::Value::Integer(org_id),
                            libsql::Value::Integer(tid),
                        ],
                    );
                }
            } else {
                uow.add(
                    "UPDATE timesheets SET status = 'APPROVED', approved_at = (datetime('now')), \
                     approved_by_user_id = ?, meta_json = ?, updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                    vec![
                        libsql::Value::Integer(user_id),
                        libsql::Value::Text(meta_str),
                        libsql::Value::Integer(org_id),
                        libsql::Value::Integer(tid),
                    ],
                );
            }
            uow.event(
                "timesheet.approved",
                "timesheets",
                tid,
                json!({ "approved_by": user_id }),
            );
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn client_sign_timesheets(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    timesheet_ids: &[i64],
    client_signed_by: &str,
    attachment_id: Option<i64>,
    notes: Option<&str>,
) -> Result<Value, AppError> {
    if timesheet_ids.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Select at least one approved timesheet to mark client signed.".to_string(),
        ));
    }
    let signer = client_signed_by.trim();
    if signer.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "client_signed_by is required".to_string(),
        ));
    }

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;

    let mut attached_project_id: Option<i64> = None;
    if let Some(aid) = attachment_id {
        let att = crate::db::verify_child(&tx, org_id, "attachments", aid).await?;
        if att.get("archived_at").is_some_and(|v| !v.is_null())
            || att.get("deletion_started_at").is_some_and(|v| !v.is_null())
        {
            return Err(AppError::Conflict(
                "Restore the attachment before linking a signed timesheet sheet.".to_string(),
            ));
        }
        let owner_type = att.get("owner_type").and_then(Value::as_str).unwrap_or("");
        if !matches!(owner_type, "project" | "timesheet" | "document") {
            return Err(AppError::UnprocessableEntity(
                "Signed sheet attachment must belong to a project, timesheet, or document."
                    .to_string(),
            ));
        }
        if owner_type == "project" {
            attached_project_id = att.get("owner_id").and_then(Value::as_i64);
        }
    }

    let mut shared_project_id: Option<i64> = None;
    let mut rows_to_sign = Vec::with_capacity(timesheet_ids.len());
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(&tx, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before recording client signature.".to_string(),
            ));
        }
        if row.get("invoice_id").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(
                "Already billed timesheets cannot be re-signed.".to_string(),
            ));
        }
        let st = row.get("status").and_then(Value::as_str).unwrap_or("");
        if st != "APPROVED" {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} must be APPROVED before client sign-off (current status: {st})."
            )));
        }
        let pid = row.get("project_id").and_then(Value::as_i64);
        if let Some(att_pid) = attached_project_id
            && pid != Some(att_pid)
        {
            return Err(AppError::UnprocessableEntity(
                "Signed sheet attachment belongs to a different project.".to_string(),
            ));
        }
        if shared_project_id.is_none() {
            shared_project_id = pid;
        }
        rows_to_sign.push(tid);
    }

    let mut uow = UnitOfWork::new(&tx, org_id);
    for &tid in &rows_to_sign {
        uow.add(
            "UPDATE timesheets
             SET status = 'CLIENT_SIGNED',
                 client_signed_at = (datetime('now')),
                 client_signed_by = ?,
                 client_signed_recorded_by_user_id = ?,
                 client_signature_attachment_id = ?,
                 signature_waived_at = NULL,
                 signature_waived_by_user_id = NULL,
                 signature_waiver_reason = '',
                 updated_at = (datetime('now'))
             WHERE org_id = ? AND id = ? AND status = 'APPROVED' AND invoice_id IS NULL",
            vec![
                LibsqlValue::Text(signer.to_string()),
                LibsqlValue::Integer(user_id),
                attachment_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(tid),
            ],
        );
        uow.event(
            "timesheet.client_signed",
            "timesheets",
            tid,
            json!({
                "client_signed_by": signer,
                "attachment_id": attachment_id,
                "notes": notes.unwrap_or("").trim(),
            }),
        );
    }
    uow.commit_in_transaction().await?;

    if let (Some(aid), Some(pid)) = (attachment_id, shared_project_id.or(attached_project_id)) {
        let mut has_pd = false;
        let check_stmt = tx
            .prepare(
                "SELECT 1 FROM project_documents
                 WHERE org_id = ? AND project_id = ? AND doc_type = 'SIGNED_TIMESHEET'
                   AND attachment_id = ? AND archived_at IS NULL LIMIT 1",
            )
            .await?;
        let mut check_rows = check_stmt.query([org_id, pid, aid]).await?;
        if check_rows.next().await?.is_some() {
            has_pd = true;
        }
        while check_rows.next().await?.is_some() {}
        if !has_pd {
            let doc_title = format!("Signed timesheet ({signer})");
            tx.execute(
                "INSERT INTO project_documents (
                    org_id, project_id, doc_type, title, reference, attachment_id, notes, uploaded_by_user_id
                 ) VALUES (?, ?, 'SIGNED_TIMESHEET', ?, ?, ?, ?, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Integer(pid),
                    LibsqlValue::Text(doc_title),
                    LibsqlValue::Text(signer.to_string()),
                    LibsqlValue::Integer(aid),
                    LibsqlValue::Text(notes.unwrap_or("").trim().to_string()),
                    LibsqlValue::Integer(user_id),
                ],
            )
            .await?;
        }
    }

    tx.commit().await?;
    Ok(json!({
        "updated": rows_to_sign.len(),
        "status": "CLIENT_SIGNED",
        "timesheet_ids": rows_to_sign,
        "client_signed_by": signer,
        "attachment_id": attachment_id,
    }))
}

pub async fn waive_timesheet_signatures(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    timesheet_ids: &[i64],
    reason: &str,
) -> Result<Value, AppError> {
    if timesheet_ids.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Select at least one approved timesheet to waive signature.".to_string(),
        ));
    }
    let clean_reason = reason.trim();
    if clean_reason.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "Waiver reason is required".to_string(),
        ));
    }

    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .await?;

    let mut waived_ids = Vec::with_capacity(timesheet_ids.len());
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(&tx, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before recording a signature waiver.".to_string(),
            ));
        }
        if row.get("invoice_id").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(
                "Already billed timesheets cannot be waived.".to_string(),
            ));
        }
        let st = row.get("status").and_then(Value::as_str).unwrap_or("");
        if st == "CLIENT_SIGNED" || row.get("client_signed_at").is_some_and(|v| !v.is_null()) {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} already has a client signature."
            )));
        }
        if !matches!(st, "APPROVED" | "LOCKED") {
            return Err(AppError::Conflict(format!(
                "Timesheet {tid} must be APPROVED before waiving signature (current status: {st})."
            )));
        }
        waived_ids.push(tid);
    }

    let mut uow = UnitOfWork::new(&tx, org_id);
    for &tid in &waived_ids {
        // Never mark a waived timesheet CLIENT_SIGNED; keep existing APPROVED (or payroll LOCKED) status.
        uow.add(
            "UPDATE timesheets
             SET signature_waived_at = (datetime('now')),
                 signature_waived_by_user_id = ?,
                 signature_waiver_reason = ?,
                 updated_at = (datetime('now'))
             WHERE org_id = ? AND id = ? AND status IN ('APPROVED', 'LOCKED')
               AND invoice_id IS NULL AND client_signed_at IS NULL",
            vec![
                LibsqlValue::Integer(user_id),
                LibsqlValue::Text(clean_reason.to_string()),
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(tid),
            ],
        );
        uow.event(
            "timesheet.signature_waived",
            "timesheets",
            tid,
            json!({
                "reason": clean_reason,
                "waived_by_user_id": user_id,
            }),
        );
    }
    uow.commit_in_transaction().await?;
    tx.commit().await?;

    Ok(json!({
        "updated": waived_ids.len(),
        "signature_waived": true,
        "timesheet_ids": waived_ids,
        "reason": clean_reason,
    }))
}

pub async fn reject_timesheets(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_ids: &[i64],
    reason: &str,
) -> Result<i64, AppError> {
    if reason.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Rejection reason is required".to_string(),
        ));
    }
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "SUBMITTED" {
            uow.add(
                "UPDATE timesheets SET status = 'REJECTED', rejection_reason = ?, \
                 updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![
                    libsql::Value::Text(reason.trim().to_string()),
                    libsql::Value::Integer(org_id),
                    libsql::Value::Integer(tid),
                ],
            );
            uow.event(
                "timesheet.rejected",
                "timesheets",
                tid,
                json!({ "reason": reason.trim() }),
            );
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn lock_timesheets(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_ids: &[i64],
) -> Result<i64, AppError> {
    let mut count = 0;
    let mut uow = UnitOfWork::new(db, org_id);
    for &tid in timesheet_ids {
        let row = crate::db::verify_child(db, org_id, "timesheets", tid).await?;
        if row.get("archived_at").is_some_and(|value| !value.is_null()) {
            return Err(AppError::Conflict(
                "Restore this timesheet before changing its status.".into(),
            ));
        }
        let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if status == "APPROVED" {
            uow.add(
                "UPDATE timesheets SET status = 'LOCKED', updated_at = (datetime('now')) WHERE org_id = ? AND id = ?",
                vec![libsql::Value::Integer(org_id), libsql::Value::Integer(tid)],
            );
            uow.event("timesheet.locked", "timesheets", tid, json!({}));
            count += 1;
        }
    }
    if count > 0 {
        uow.commit().await?;
    }
    Ok(count)
}

pub async fn delete_timesheet(
    db: &Connection,
    org_id: i64,
    _user_id: i64,
    timesheet_id: i64,
    is_admin: bool,
) -> Result<(), AppError> {
    if !is_admin {
        return Err(AppError::Forbidden);
    }
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let row = crate::db::verify_child(&tx, org_id, "timesheets", timesheet_id).await?;
    if row.get("archived_at").is_none_or(Value::is_null) {
        return Err(AppError::BadRequest(
            "Archive this timesheet before deleting it.".into(),
        ));
    }
    let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let emp_id = row.get("employee_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let work_date = row.get("work_date").and_then(|v| v.as_str()).unwrap_or("");
    if status == "APPROVED"
        || status == "CLIENT_SIGNED"
        || status == "LOCKED"
        || row.get("invoice_id").is_some_and(|value| !value.is_null())
    {
        return Err(AppError::CustomForbidden(
            "Cannot delete approved, locked, or billed timesheets".into(),
        ));
    }
    if !work_date.is_empty() && is_period_locked_by_payroll(&tx, org_id, emp_id, work_date).await? {
        return Err(AppError::CustomForbidden(
            "Period locked by approved payroll run".into(),
        ));
    }
    tx.execute(
        "DELETE FROM timesheets WHERE org_id = ? AND id = ?",
        [org_id, timesheet_id],
    )
    .await?;
    crate::db::emit_event(
        &tx,
        org_id,
        "timesheet.deleted",
        "timesheets",
        timesheet_id,
        None,
        Some(_user_id),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn set_timesheet_archived(
    db: &Connection,
    org_id: i64,
    user_id: i64,
    timesheet_id: i64,
    archived: bool,
    is_admin: bool,
) -> Result<Value, AppError> {
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    let row = crate::db::verify_child(&tx, org_id, "timesheets", timesheet_id).await?;
    let is_archived = row.get("archived_at").is_some_and(|value| !value.is_null());
    if is_archived == archived {
        return Err(AppError::Conflict(
            "Timesheet is already in the requested state.".into(),
        ));
    }
    let status = row.get("status").and_then(Value::as_str).unwrap_or("");
    let is_billed = row.get("invoice_id").is_some_and(|value| !value.is_null());
    let processed =
        status == "APPROVED" || status == "CLIENT_SIGNED" || status == "LOCKED" || is_billed;
    if archived {
        if status == "LOCKED" || is_billed {
            return Err(AppError::CustomForbidden(
                "Locked or billed timesheets cannot be archived.".into(),
            ));
        }
        let emp_id = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
        let wd = row.get("work_date").and_then(Value::as_str).unwrap_or("");
        if !wd.is_empty() && is_period_locked_by_payroll(&tx, org_id, emp_id, wd).await? {
            return Err(AppError::CustomForbidden(
                "Period locked by approved payroll run".into(),
            ));
        }
        if processed && !is_admin {
            return Err(AppError::Forbidden);
        }
    }
    if !archived && !processed {
        let employee_id = row.get("employee_id").and_then(Value::as_i64).unwrap_or(0);
        let date = row.get("work_date").and_then(Value::as_str).unwrap_or("");
        let hours = row
            .get("total_hours")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let existing =
            logged_hours_excluding(&tx, org_id, employee_id, date, &HashSet::new()).await?;
        if existing + hours > MAX_HOURS_PER_DAY {
            return Err(AppError::Conflict(
                "Restoring this timesheet would exceed the daily hours limit.".into(),
            ));
        }
    }
    tx.execute(if archived { "UPDATE timesheets SET archived_at = datetime('now'), updated_at = datetime('now') WHERE org_id = ? AND id = ?" } else { "UPDATE timesheets SET archived_at = NULL, updated_at = datetime('now') WHERE org_id = ? AND id = ?" }, [org_id, timesheet_id]).await?;
    crate::db::emit_event(
        &tx,
        org_id,
        if archived {
            "timesheet.archived"
        } else {
            "timesheet.restored"
        },
        "timesheets",
        timesheet_id,
        None,
        Some(user_id),
    )
    .await?;
    tx.commit().await?;
    get_timesheet(db, org_id, timesheet_id, is_admin).await
}

pub async fn list_archived_timesheets(
    db: &Connection,
    org_id: i64,
    q: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<Value>, AppError> {
    let term = q
        .unwrap_or("")
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{term}%");
    let mut rows = db.query("SELECT t.id, t.work_date, t.total_hours, t.status, t.invoice_id, e.name AS employee_name FROM timesheets t JOIN employees e ON e.id = t.employee_id AND e.org_id = t.org_id WHERE t.org_id = ? AND t.archived_at IS NOT NULL AND (e.name LIKE ? ESCAPE '\\' OR t.work_date LIKE ? ESCAPE '\\') ORDER BY t.archived_at DESC, t.id DESC LIMIT ? OFFSET ?", (org_id, pattern.clone(), pattern, limit.map(|n| n.clamp(1, 101)).unwrap_or(-1), offset.unwrap_or(0).max(0))).await?;
    let mut records = Vec::new();
    while let Some(row) = rows.next().await? {
        records.push(row_to_json(&row)?);
    }
    Ok(records)
}

const MAX_SAFE_JS_INTEGER: i64 = 9_007_199_254_740_991;

fn validate_summary_date(label: &str, value: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").map_err(|_| {
        AppError::UnprocessableEntity(format!("Invalid {label}; expected YYYY-MM-DD."))
    })?;
    Ok(trimmed.to_string())
}

fn sql_safe_sum(value: libsql::Value, label: &str) -> Result<(Option<i64>, bool), AppError> {
    match value {
        libsql::Value::Integer(v) => {
            if v.unsigned_abs() <= MAX_SAFE_JS_INTEGER as u64 {
                Ok((Some(v), false))
            } else {
                Ok((None, true))
            }
        }
        libsql::Value::Null => Ok((Some(0), false)),
        // SQLite promotes overflowing integer SUM to REAL; never clamp or coerce to float.
        libsql::Value::Real(_) => Ok((None, true)),
        _ => Err(AppError::Internal(format!(
            "Unexpected SQL aggregate type for {label}"
        ))),
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn get_timesheets_summary(
    db: &Connection,
    org_id: i64,
    employee_id: Option<i64>,
    project_id: Option<i64>,
    start_date: Option<&str>,
    end_date: Option<&str>,
    status: Option<&str>,
    history: Option<&str>,
    is_admin: bool,
) -> Result<Value, AppError> {
    let history_policy = match history.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("processed_and_active") => "processed_and_active",
        Some("active_only") => "active_only",
        Some("all") => "all",
        Some(other) => {
            return Err(AppError::UnprocessableEntity(format!(
                "Invalid history policy '{other}'. Expected 'processed_and_active', 'active_only', or 'all'."
            )));
        }
    };

    let validated_start = start_date
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| validate_summary_date("start_date", s))
        .transpose()?;
    let validated_end = end_date
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| validate_summary_date("end_date", s))
        .transpose()?;
    if let (Some(sd), Some(ed)) = (validated_start.as_deref(), validated_end.as_deref())
        && sd > ed
    {
        return Err(AppError::UnprocessableEntity(
            "start_date must be on or before end_date.".to_string(),
        ));
    }

    if let Some(emp_id) = employee_id {
        crate::db::verify_child(db, org_id, "employees", emp_id).await?;
    }
    if let Some(pid) = project_id {
        crate::db::verify_child(db, org_id, "projects", pid).await?;
    }

    let ts_cols = timesheet_columns(db).await?;
    let has_archived = ts_cols.contains("archived_at");
    let has_invoice = ts_cols.contains("invoice_id");
    let tot_expr = if ts_cols.contains("total_hours_milli") {
        "total_hours_milli"
    } else {
        "CAST(ROUND(total_hours * 1000.0) AS INTEGER)"
    };
    let reg_expr = if ts_cols.contains("regular_hours_milli") {
        "regular_hours_milli"
    } else {
        "CAST(ROUND(regular_hours * 1000.0) AS INTEGER)"
    };
    let ot_expr = if ts_cols.contains("overtime_hours_milli") {
        "overtime_hours_milli"
    } else {
        "CAST(ROUND(overtime_hours * 1000.0) AS INTEGER)"
    };
    let has_snapshot = ts_cols.contains("rate_snapshot_json");
    let bill_cur_expr = if has_snapshot {
        "COALESCE(NULLIF(TRIM(CASE WHEN json_valid(rate_snapshot_json) THEN \
            COALESCE(NULLIF(TRIM(json_extract(rate_snapshot_json, '$.billing_currency')), ''), \
                     NULLIF(TRIM(json_extract(rate_snapshot_json, '$.currency')), '')) \
         END), ''), '')"
    } else {
        "''"
    };
    let cost_cur_expr = if has_snapshot {
        "COALESCE(NULLIF(TRIM(CASE WHEN json_valid(rate_snapshot_json) THEN \
            json_extract(rate_snapshot_json, '$.cost_currency') \
         END), ''), '')"
    } else {
        "''"
    };

    let mut where_sql = String::from("WHERE org_id = ?");
    let mut params = vec![libsql::Value::Integer(org_id)];

    match history_policy {
        "processed_and_active" if has_archived && has_invoice => {
            where_sql.push_str(
                " AND (archived_at IS NULL OR status IN ('APPROVED', 'CLIENT_SIGNED', 'LOCKED') OR invoice_id IS NOT NULL)",
            );
        }
        "processed_and_active" if has_archived => {
            where_sql.push_str(
                " AND (archived_at IS NULL OR status IN ('APPROVED', 'CLIENT_SIGNED', 'LOCKED'))",
            );
        }
        "active_only" if has_archived => {
            where_sql.push_str(" AND archived_at IS NULL");
        }
        "processed_and_active" | "active_only" | "all" => {}
        _ => unreachable!(),
    }

    if let Some(emp_id) = employee_id {
        where_sql.push_str(" AND employee_id = ?");
        params.push(libsql::Value::Integer(emp_id));
    }
    if let Some(pid) = project_id {
        where_sql.push_str(" AND project_id = ?");
        params.push(libsql::Value::Integer(pid));
    }
    if let Some(sd) = validated_start {
        where_sql.push_str(" AND work_date >= ?");
        params.push(libsql::Value::Text(sd));
    }
    if let Some(ed) = validated_end {
        where_sql.push_str(" AND work_date <= ?");
        params.push(libsql::Value::Text(ed));
    }
    if let Some(st) = status.map(str::trim).filter(|s| !s.is_empty()) {
        where_sql.push_str(" AND status = ?");
        params.push(libsql::Value::Text(st.to_uppercase()));
    }

    // 1. Totals aggregated in SQL using authoritative integer *_hours_milli columns (or rounded fallback on pre-M79 schemas).
    let totals_sql = format!(
        "SELECT \
            COUNT(*), \
            COUNT(DISTINCT employee_id), \
            COALESCE(SUM({tot_expr}), 0), \
            COALESCE(SUM({reg_expr}), 0), \
            COALESCE(SUM({ot_expr}), 0), \
            COALESCE(SUM(CASE WHEN is_billable != 0 THEN {tot_expr} ELSE 0 END), 0), \
            COALESCE(SUM(CASE WHEN is_billable = 0 THEN {tot_expr} ELSE 0 END), 0) \
         FROM timesheets {where_sql}"
    );
    let mut tot_rows = db.query(&totals_sql, params.clone()).await?;
    let tr = tot_rows.next().await?.ok_or_else(|| {
        AppError::Internal("Timesheets summary query returned no row".to_string())
    })?;
    let count: i64 = tr.get(0)?;
    let distinct_workers: i64 = tr.get(1)?;
    let (tot_milli, tot_ovf) = sql_safe_sum(tr.get_value(2)?, "total_hours_milli")?;
    let (reg_milli, reg_ovf) = sql_safe_sum(tr.get_value(3)?, "regular_hours_milli")?;
    let (ot_milli, ot_ovf) = sql_safe_sum(tr.get_value(4)?, "overtime_hours_milli")?;
    let (bill_h_milli, _) = sql_safe_sum(tr.get_value(5)?, "billable_hours_milli")?;
    let (non_bill_h_milli, _) = sql_safe_sum(tr.get_value(6)?, "non_billable_hours_milli")?;
    drop(tot_rows);

    // 1b. Billing totals grouped by authoritative billing currency (is_billable != 0 only).
    let billable_cur_sql = format!(
        "SELECT \
            {bill_cur_expr} AS bill_cur, \
            COUNT(*), \
            COALESCE(SUM(billable_amount_minor), 0) \
         FROM timesheets {where_sql} AND is_billable != 0 \
         GROUP BY bill_cur"
    );
    let mut b_rows = db.query(&billable_cur_sql, params.clone()).await?;
    let mut billable_by_currency: std::collections::BTreeMap<String, (Option<i64>, i64)> =
        std::collections::BTreeMap::new();
    let mut billable_entries_count: i64 = 0;
    let mut billable_missing_currency_count: i64 = 0;
    let mut billable_invalid_currency_count: i64 = 0;
    let mut bill_amt_ovf = false;

    while let Some(r) = b_rows.next().await? {
        let raw_cur: String = r.get(0)?;
        let cur_count: i64 = r.get(1)?;
        let (b_sum, b_ovf) = sql_safe_sum(r.get_value(2)?, "billable_amount_minor")?;
        billable_entries_count = billable_entries_count
            .checked_add(cur_count)
            .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
        if b_ovf {
            bill_amt_ovf = true;
        }
        if raw_cur.is_empty() {
            billable_missing_currency_count = billable_missing_currency_count
                .checked_add(cur_count)
                .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
            continue;
        }
        let Some(norm_cur) = crate::db::documents::normalize_currency(Some(raw_cur.as_str()))
        else {
            billable_invalid_currency_count = billable_invalid_currency_count
                .checked_add(cur_count)
                .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
            continue;
        };
        let b_entry = billable_by_currency.entry(norm_cur).or_insert((Some(0), 0));
        b_entry.0 = match (b_entry.0, b_sum) {
            (Some(acc), Some(add)) => acc
                .checked_add(add)
                .filter(|v| v.unsigned_abs() <= MAX_SAFE_JS_INTEGER as u64),
            _ => None,
        };
        b_entry.1 = b_entry
            .1
            .checked_add(cur_count)
            .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
    }
    drop(b_rows);

    let mut billable_usable_count: i64 = 0;
    let billable_groups: Vec<Value> = billable_by_currency
        .iter()
        .map(|(currency, (minor, grp_count))| {
            let ovf = minor.is_none();
            if ovf {
                bill_amt_ovf = true;
            } else {
                billable_usable_count = billable_usable_count.saturating_add(*grp_count);
            }
            json!({ "currency": currency, "minor": minor, "overflow": ovf, "count": grp_count })
        })
        .collect();
    let billable_completeness = if billable_entries_count == 0 {
        "empty"
    } else if billable_usable_count == 0 {
        "unavailable"
    } else if billable_usable_count < billable_entries_count {
        "partial"
    } else {
        "complete"
    };
    let single_billable = if billable_groups.len() == 1
        && billable_missing_currency_count == 0
        && billable_invalid_currency_count == 0
    {
        billable_by_currency.values().next().and_then(|(m, _)| *m)
    } else {
        None
    };

    // 1c. Labor-cost totals grouped by explicit persisted cost_currency only (admin/owner only).
    // Never falls back to billing contract currency (`rate_snapshot_json.currency`), current compensation, or org currency.
    let mut cost_by_currency: std::collections::BTreeMap<String, (Option<i64>, i64)> =
        std::collections::BTreeMap::new();
    let mut cost_missing_currency_count: i64 = 0;
    let mut cost_invalid_currency_count: i64 = 0;
    let mut cost_amt_ovf = false;
    let mut cost_usable_count: i64 = 0;
    let mut cost_groups: Vec<Value> = Vec::new();
    if is_admin {
        let cost_cur_sql = format!(
            "SELECT \
                {cost_cur_expr} AS cost_cur, \
                COUNT(*), \
                COALESCE(SUM(cost_amount_minor), 0) \
             FROM timesheets {where_sql} \
             GROUP BY cost_cur"
        );
        let mut c_rows = db.query(&cost_cur_sql, params.clone()).await?;
        while let Some(r) = c_rows.next().await? {
            let raw_cur: String = r.get(0)?;
            let cur_count: i64 = r.get(1)?;
            let (c_sum, c_ovf) = sql_safe_sum(r.get_value(2)?, "cost_amount_minor")?;
            if c_ovf {
                cost_amt_ovf = true;
            }
            if raw_cur.is_empty() {
                cost_missing_currency_count = cost_missing_currency_count
                    .checked_add(cur_count)
                    .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
                continue;
            }
            let Some(norm_cur) = crate::db::documents::normalize_currency(Some(raw_cur.as_str()))
            else {
                cost_invalid_currency_count = cost_invalid_currency_count
                    .checked_add(cur_count)
                    .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
                continue;
            };
            let c_entry = cost_by_currency.entry(norm_cur).or_insert((Some(0), 0));
            c_entry.0 = match (c_entry.0, c_sum) {
                (Some(acc), Some(add)) => acc
                    .checked_add(add)
                    .filter(|v| v.unsigned_abs() <= MAX_SAFE_JS_INTEGER as u64),
                _ => None,
            };
            c_entry.1 = c_entry
                .1
                .checked_add(cur_count)
                .ok_or_else(|| AppError::Internal("Timesheet count overflow".to_string()))?;
        }
        drop(c_rows);

        cost_groups = cost_by_currency
            .iter()
            .map(|(currency, (minor, grp_count))| {
                let ovf = minor.is_none();
                if ovf {
                    cost_amt_ovf = true;
                } else {
                    cost_usable_count = cost_usable_count.saturating_add(*grp_count);
                }
                json!({ "currency": currency, "minor": minor, "overflow": ovf, "count": grp_count })
            })
            .collect();
    }
    let cost_completeness = if count == 0 {
        "empty"
    } else if cost_usable_count == 0 {
        "unavailable"
    } else if cost_usable_count < count {
        "partial"
    } else {
        "complete"
    };
    let single_cost = if is_admin
        && cost_groups.len() == 1
        && cost_missing_currency_count == 0
        && cost_invalid_currency_count == 0
    {
        cost_by_currency.values().next().and_then(|(m, _)| *m)
    } else {
        None
    };

    // 2. Status breakdown in SQL.
    let status_sql = format!(
        "SELECT status, COUNT(*) FROM timesheets {where_sql} GROUP BY status ORDER BY status ASC"
    );
    let mut st_rows = db.query(&status_sql, params.clone()).await?;
    let mut by_status = serde_json::Map::new();
    while let Some(r) = st_rows.next().await? {
        let st: String = r.get(0)?;
        let c: i64 = r.get(1)?;
        by_status.insert(st, json!(c));
    }
    drop(st_rows);

    // 3. Daily breakdown in SQL (ordered chronologically).
    let daily_sql = format!(
        "SELECT \
            work_date, \
            COUNT(*), \
            COALESCE(SUM({tot_expr}), 0), \
            COALESCE(SUM({reg_expr}), 0), \
            COALESCE(SUM({ot_expr}), 0) \
         FROM timesheets {where_sql} \
         GROUP BY work_date \
         ORDER BY work_date ASC"
    );
    let mut d_rows = db.query(&daily_sql, params).await?;
    let mut daily_totals = Vec::new();
    while let Some(r) = d_rows.next().await? {
        let work_date: String = r.get(0)?;
        let day_entries: i64 = r.get(1)?;
        let (d_tot, _) = sql_safe_sum(r.get_value(2)?, "daily_total_hours_milli")?;
        let (d_reg, _) = sql_safe_sum(r.get_value(3)?, "daily_regular_hours_milli")?;
        let (d_ot, _) = sql_safe_sum(r.get_value(4)?, "daily_overtime_hours_milli")?;
        daily_totals.push(json!({
            "work_date": work_date,
            "entries_count": day_entries,
            "total_hours_milli": d_tot,
            "regular_hours_milli": d_reg,
            "overtime_hours_milli": d_ot,
            "total_hours": d_tot.map(|m| (m as f64) / 1000.0),
            "regular_hours": d_reg.map(|m| (m as f64) / 1000.0),
            "overtime_hours": d_ot.map(|m| (m as f64) / 1000.0),
        }));
    }
    drop(d_rows);

    let mut out = json!({
        "history_policy": history_policy,
        "entries_count": count,
        "distinct_workers_count": distinct_workers,
        "total_hours_milli": tot_milli,
        "regular_hours_milli": reg_milli,
        "overtime_hours_milli": ot_milli,
        "billable_hours_milli": bill_h_milli,
        "non_billable_hours_milli": non_bill_h_milli,
        "total_hours": tot_milli.map(|m| (m as f64) / 1000.0),
        "regular_hours": reg_milli.map(|m| (m as f64) / 1000.0),
        "overtime_hours": ot_milli.map(|m| (m as f64) / 1000.0),
        "billable_hours": bill_h_milli.map(|m| (m as f64) / 1000.0),
        "non_billable_hours": non_bill_h_milli.map(|m| (m as f64) / 1000.0),
        "billable_amount_minor": single_billable,
        "billable_by_currency": billable_groups,
        "billable_entries_count": billable_entries_count,
        "billable_completeness": billable_completeness,
        "billable_missing_currency_count": billable_missing_currency_count,
        "billable_invalid_currency_count": billable_invalid_currency_count,
        "missing_currency_count": billable_missing_currency_count,
        "invalid_currency_count": billable_invalid_currency_count,
        "status_breakdown": by_status,
        "daily_totals": daily_totals,
        "overflow": {
            "hours": tot_ovf || reg_ovf || ot_ovf,
            "billable": bill_amt_ovf,
            "cost": if is_admin { cost_amt_ovf } else { false },
        },
    });

    if is_admin {
        let obj = out.as_object_mut().expect("summary object");
        obj.insert("cost_amount_minor".to_string(), json!(single_cost));
        obj.insert("cost_by_currency".to_string(), json!(cost_groups));
        obj.insert("cost_completeness".to_string(), json!(cost_completeness));
        obj.insert(
            "cost_missing_currency_count".to_string(),
            json!(cost_missing_currency_count),
        );
        obj.insert(
            "cost_invalid_currency_count".to_string(),
            json!(cost_invalid_currency_count),
        );
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workforce_policy_defaults_and_sun_thu_rest_days() {
        let uae = json!({ "country": "AE" });
        let policy = policy_from_meta_json(Some(&uae));
        assert_eq!(policy.work_week_schedule, "sun_thu");
        assert_eq!(policy.week_start_day, 6);
        assert_eq!(policy.work_days_of_week, vec![6, 0, 1, 2, 3]);
        // 2026-03-06 is Friday, 2026-03-07 is Saturday, 2026-03-08 is Sunday.
        let fri = NaiveDate::from_ymd_opt(2026, 3, 6).unwrap();
        let sat = NaiveDate::from_ymd_opt(2026, 3, 7).unwrap();
        let sun = NaiveDate::from_ymd_opt(2026, 3, 8).unwrap();
        assert!(policy.is_rest_day(fri));
        assert!(policy.is_rest_day(sat));
        assert!(!policy.is_rest_day(sun));
        assert_eq!(
            policy.week_window(fri),
            (
                NaiveDate::from_ymd_opt(2026, 3, 1).unwrap(),
                NaiveDate::from_ymd_opt(2026, 3, 7).unwrap(),
            )
        );
    }

    #[test]
    fn workforce_policy_parses_caps_and_string_multipliers() {
        let meta = json!({
            "work_week_schedule": "mon_sat",
            "standard_hours_per_day": "8",
            "standard_hours_per_week": 48,
            "max_hours_per_day": 12,
            "max_hours_per_week": "60",
            "max_hours_enforcement": "admin_override",
            "overtime_multiplier": "1.75",
            "weekend_overtime_multiplier": "2.0",
            "allow_rest_day_logging": false,
            "overtime_calculation_mode": "both"
        });
        let policy = policy_from_meta_json(Some(&meta));
        assert_eq!(policy.week_start_day, 0);
        assert_eq!(policy.std_daily, 8.0);
        assert_eq!(policy.std_weekly, 48.0);
        assert_eq!(policy.max_daily, 12.0);
        assert_eq!(policy.max_weekly, 60.0);
        assert_eq!(policy.max_enforcement, "admin_override");
        assert!(!policy.allow_rest_day_logging);
        assert_eq!(policy.overtime_mode, "both");
        assert!((policy.ot_multiplier - 1.75).abs() < 1e-9);
        assert!((policy.weekend_ot_multiplier - 2.0).abs() < 1e-9);
    }
}
