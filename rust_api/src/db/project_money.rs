use crate::db::documents::{MAX_MINOR, currency_exponent, from_minor, normalize_currency, to_minor};
use crate::error::AppError;
use libsql::Connection;
use serde_json::Value;

/// Convert a major-unit amount using the project's own currency, falling back
/// to the organization only when the project has no currency of its own.
pub(crate) async fn project_amount(
    db: &Connection,
    org_id: i64,
    project: &Value,
    amount: f64,
) -> Result<(i64, f64), AppError> {
    let project_currency = project.get("currency").and_then(Value::as_str)
        .map(str::trim).filter(|currency| !currency.is_empty());
    let currency = if let Some(currency) = project_currency {
        normalize_currency(Some(currency))
    } else {
        let mut rows = db.query("SELECT currency FROM orgs WHERE id = ?", [org_id]).await?;
        let raw = rows.next().await?.and_then(|row| row.get::<String>(0).ok());
        while rows.next().await?.is_some() {}
        normalize_currency(raw.as_deref())
    }.ok_or_else(|| AppError::UnprocessableEntity("Review the project currency before saving this amount.".into()))?;
    let exponent = currency_exponent(Some(&currency));
    if !amount.is_finite() || amount.abs() * 10_f64.powi(exponent) > MAX_MINOR as f64 {
        return Err(AppError::UnprocessableEntity("Project amount exceeds the supported limit.".into()));
    }
    let minor = to_minor(amount, exponent);
    Ok((minor, from_minor(minor, exponent)))
}
