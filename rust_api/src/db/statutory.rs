use chrono::NaiveDate;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value, json};

use crate::error::AppError;

fn parse_meta(raw: Option<&Value>) -> Value {
    match raw {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
        _ => json!({}),
    }
}

pub async fn load_org_statutory_context(
    db: &Connection,
    org_id: i64,
) -> Result<(String, Value), AppError> {
    let mut rows = db
        .query(
            "SELECT country, meta_json FROM organizations WHERE id = ? LIMIT 1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let mut country = String::new();
    let mut meta = json!({});
    if let Some(r) = rows.next().await? {
        country = r.get::<String>(0).unwrap_or_default();
        if let Ok(m_str) = r.get::<String>(1) {
            meta = serde_json::from_str(&m_str).unwrap_or_else(|_| json!({}));
        }
    }
    while rows.next().await?.is_some() {}
    let jurisdiction = meta
        .get("tax_jurisdiction")
        .and_then(Value::as_str)
        .or_else(|| meta.get("jurisdiction").and_then(Value::as_str))
        .unwrap_or(&country)
        .trim()
        .to_lowercase();
    Ok((jurisdiction, meta))
}

/// Appends jurisdiction-specific statutory deductions (India EPF/ESI/PT, UAE GPSSA)
/// and employer/gratuity provisions when explicitly enabled via `org_meta.enable_statutory_payroll`
/// or `comp_meta.statutory_enabled`.
pub fn append_statutory_items(
    jurisdiction: &str,
    org_meta: &Value,
    emp: &Value,
    comp: Option<&Value>,
    basic_pay: i64,
    gross_pay: i64,
    period_start: NaiveDate,
    period_end: NaiveDate,
    line_items: &mut Vec<Value>,
) {
    let comp_meta = parse_meta(comp.and_then(|c| c.get("meta_json")));
    let org_enabled = org_meta
        .get("enable_statutory_payroll")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let comp_enabled = comp_meta
        .get("statutory_enabled")
        .and_then(Value::as_bool)
        .unwrap_or(org_enabled);

    if !comp_enabled || gross_pay <= 0 {
        return;
    }

    let j = jurisdiction.trim().to_lowercase();
    if j == "india" || j == "in" {
        // 1. EPF (Employee Provident Fund) — default 12% employee + 12% employer on basic pay (optional 15,000 INR ceiling = 1,500,000 minor)
        let pf_enabled = comp_meta
            .get("pf_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if pf_enabled && basic_pay > 0 {
            let ceiling_enabled = comp_meta
                .get("pf_wage_ceiling_enabled")
                .and_then(Value::as_bool)
                .or_else(|| org_meta.get("pf_wage_ceiling_enabled").and_then(Value::as_bool))
                .unwrap_or(true);
            let pf_base = if ceiling_enabled {
                basic_pay.min(1_500_000)
            } else {
                basic_pay
            };
            let emp_bps = comp_meta
                .get("pf_employee_bps")
                .and_then(Value::as_i64)
                .unwrap_or(1200)
                .clamp(0, 5000);
            let er_bps = comp_meta
                .get("pf_employer_bps")
                .and_then(Value::as_i64)
                .unwrap_or(1200)
                .clamp(0, 5000);
            let emp_pf = ((pf_base as f64) * (emp_bps as f64) / 10_000.0).round() as i64;
            let er_pf = ((pf_base as f64) * (er_bps as f64) / 10_000.0).round() as i64;
            if emp_pf > 0 {
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": "EPF Employee Contribution",
                    "amount_minor": emp_pf,
                    "unit": "STATUTORY",
                    "quantity": (emp_bps as f64) / 100.0,
                    "base_rate_minor": pf_base,
                    "multiplier": (emp_bps as f64) / 10_000.0,
                    "effective_rate_minor": emp_pf,
                    "rate_source": "STATUTORY_INDIA_EPF",
                    "rule_used": format!("India EPF Employee ({:.2}%)", (emp_bps as f64) / 100.0),
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_epf",
                    "reference_id": Value::Null,
                }));
            }
            if er_pf > 0 {
                line_items.push(json!({
                    "category": "EMPLOYER_CONTRIBUTION",
                    "name": "EPF Employer Contribution",
                    "amount_minor": er_pf,
                    "unit": "STATUTORY",
                    "quantity": (er_bps as f64) / 100.0,
                    "base_rate_minor": pf_base,
                    "multiplier": (er_bps as f64) / 10_000.0,
                    "effective_rate_minor": er_pf,
                    "rate_source": "STATUTORY_INDIA_EPF",
                    "rule_used": format!("India EPF Employer ({:.2}%)", (er_bps as f64) / 100.0),
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_epf_employer",
                    "reference_id": Value::Null,
                }));
            }
        }

        // 2. ESI (Employee State Insurance) — applies when gross <= 21,000 INR (2,100,000 minor): 0.75% employee, 3.25% employer
        let esi_enabled = comp_meta
            .get("esi_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if esi_enabled && gross_pay <= 2_100_000 {
            let emp_esi = ((gross_pay as f64) * 75.0 / 10_000.0).round() as i64;
            let er_esi = ((gross_pay as f64) * 325.0 / 10_000.0).round() as i64;
            if emp_esi > 0 {
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": "ESI Employee Contribution",
                    "amount_minor": emp_esi,
                    "unit": "STATUTORY",
                    "quantity": 0.75,
                    "base_rate_minor": gross_pay,
                    "multiplier": 0.0075,
                    "effective_rate_minor": emp_esi,
                    "rate_source": "STATUTORY_INDIA_ESI",
                    "rule_used": "India ESI Employee (0.75%)",
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_esi",
                    "reference_id": Value::Null,
                }));
            }
            if er_esi > 0 {
                line_items.push(json!({
                    "category": "EMPLOYER_CONTRIBUTION",
                    "name": "ESI Employer Contribution",
                    "amount_minor": er_esi,
                    "unit": "STATUTORY",
                    "quantity": 3.25,
                    "base_rate_minor": gross_pay,
                    "multiplier": 0.0325,
                    "effective_rate_minor": er_esi,
                    "rate_source": "STATUTORY_INDIA_ESI",
                    "rule_used": "India ESI Employer (3.25%)",
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_esi_employer",
                    "reference_id": Value::Null,
                }));
            }
        }

        // 3. Professional Tax (PT) — configurable `pt_minor` or default 200 INR (20,000 minor) when gross > 15,000 INR (1,500,000 minor)
        let pt_enabled = comp_meta
            .get("pt_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if pt_enabled && gross_pay > 1_500_000 {
            let pt_minor = comp_meta
                .get("pt_minor")
                .and_then(Value::as_i64)
                .or_else(|| org_meta.get("pt_minor").and_then(Value::as_i64))
                .unwrap_or(20_000)
                .max(0);
            if pt_minor > 0 {
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": "Professional Tax (PT)",
                    "amount_minor": pt_minor,
                    "unit": "STATUTORY",
                    "quantity": 1.0,
                    "base_rate_minor": pt_minor,
                    "multiplier": 1.0,
                    "effective_rate_minor": pt_minor,
                    "rate_source": "STATUTORY_INDIA_PT",
                    "rule_used": "India Professional Tax",
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_pt",
                    "reference_id": Value::Null,
                }));
            }
        }
    } else if j == "uae" || j == "ae" {
        // 1. UAE End-of-Service Gratuity monthly accrual provision (informational, does not deduct from net pay)
        let gratuity_enabled = comp_meta
            .get("gratuity_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if gratuity_enabled && basic_pay > 0 {
            let hire_str = emp
                .get("hire_date")
                .and_then(Value::as_str)
                .or_else(|| emp.get("joining_date").and_then(Value::as_str))
                .unwrap_or("");
            let tenure_years = NaiveDate::parse_from_str(hire_str, "%Y-%m-%d")
                .ok()
                .map(|hd| ((period_end - hd).num_days().max(0) as f64) / 365.25)
                .unwrap_or(1.0);
            let days_per_year = if tenure_years >= 5.0 { 30.0 } else { 21.0 };
            let period_days = ((period_end - period_start).num_days() + 1).max(1) as f64;
            let daily_basic = (basic_pay as f64) / 30.0;
            let accrual = (daily_basic * days_per_year * (period_days / 365.0)).round() as i64;
            if accrual > 0 {
                line_items.push(json!({
                    "category": "PROVISION",
                    "name": "UAE Gratuity Accrual (Provision)",
                    "amount_minor": accrual,
                    "unit": "STATUTORY",
                    "quantity": days_per_year,
                    "base_rate_minor": basic_pay,
                    "multiplier": period_days / 365.0,
                    "effective_rate_minor": accrual,
                    "rate_source": "STATUTORY_UAE_GRATUITY",
                    "rule_used": format!("UAE EOSB ({:.0} days/yr @ {:.2} yrs tenure)", days_per_year, tenure_years),
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_uae_gratuity",
                    "reference_id": Value::Null,
                }));
            }
        }

        // 2. GPSSA Pension for UAE Nationals (5% employee, 12.5% employer)
        let is_uae_national = comp_meta
            .get("uae_national")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if is_uae_national && gross_pay > 0 {
            let emp_gpssa = ((gross_pay as f64) * 500.0 / 10_000.0).round() as i64;
            let er_gpssa = ((gross_pay as f64) * 1250.0 / 10_000.0).round() as i64;
            if emp_gpssa > 0 {
                line_items.push(json!({
                    "category": "DEDUCTION",
                    "name": "GPSSA Pension (Employee 5%)",
                    "amount_minor": emp_gpssa,
                    "unit": "STATUTORY",
                    "quantity": 5.0,
                    "base_rate_minor": gross_pay,
                    "multiplier": 0.05,
                    "effective_rate_minor": emp_gpssa,
                    "rate_source": "STATUTORY_UAE_GPSSA",
                    "rule_used": "UAE GPSSA Employee (5%)",
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_gpssa",
                    "reference_id": Value::Null,
                }));
            }
            if er_gpssa > 0 {
                line_items.push(json!({
                    "category": "EMPLOYER_CONTRIBUTION",
                    "name": "GPSSA Pension (Employer 12.5%)",
                    "amount_minor": er_gpssa,
                    "unit": "STATUTORY",
                    "quantity": 12.5,
                    "base_rate_minor": gross_pay,
                    "multiplier": 0.125,
                    "effective_rate_minor": er_gpssa,
                    "rate_source": "STATUTORY_UAE_GPSSA",
                    "rule_used": "UAE GPSSA Employer (12.5%)",
                    "source_type": "statutory",
                    "source_ids": [],
                    "work_dates": [],
                    "reference_type": "statutory_gpssa_employer",
                    "reference_id": Value::Null,
                }));
            }
        }
    }
}
