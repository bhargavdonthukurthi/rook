use super::*;

pub fn check_date(d: &str) -> Result<String, AppError> {
    let trimmed = d.trim();
    if NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
        return Err(AppError::UnprocessableEntity(
            "must be a date in YYYY-MM-DD format".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn add_days(day_str: &str, days: i64) -> String {
    if let Ok(d) = NaiveDate::parse_from_str(day_str, "%Y-%m-%d") {
        (d + chrono::Duration::days(days))
            .format("%Y-%m-%d")
            .to_string()
    } else {
        day_str.to_string()
    }
}

pub fn days_between(later: &str, earlier: &str) -> i64 {
    if let (Ok(l), Ok(e)) = (
        NaiveDate::parse_from_str(later, "%Y-%m-%d"),
        NaiveDate::parse_from_str(earlier, "%Y-%m-%d"),
    ) {
        (l - e).num_days()
    } else {
        0
    }
}

pub(super) fn parse_json_value(raw: Option<&Value>, default: Value) -> Value {
    match raw {
        Some(Value::Object(_)) | Some(Value::Array(_)) => raw.unwrap().clone(),
        Some(Value::String(s)) if !s.trim().is_empty() => {
            serde_json::from_str::<Value>(s).unwrap_or(default)
        }
        _ => default,
    }
}

pub(super) fn validate_sale_quantity(quantity: f64) -> Result<i64, AppError> {
    if !quantity.is_finite() || quantity <= 0.0 {
        return Err(AppError::UnprocessableEntity(
            "quantity must be greater than 0".to_string(),
        ));
    }
    let scaled = quantity * 1000.0;
    let rounded = scaled.round();
    if (scaled - rounded).abs() > 1e-6 || rounded < 1.0 || rounded > (MAX_MINOR as f64) {
        return Err(AppError::UnprocessableEntity(
            "quantity must have at most 3 decimal places and be within allowed bounds".to_string(),
        ));
    }
    Ok(rounded as i64)
}

pub(super) fn validate_rate_opt(rate: Option<f64>) -> Result<Option<f64>, AppError> {
    match rate {
        None => Ok(None),
        Some(r) if r.is_finite() && (0.0..=100.0).contains(&r) => Ok(Some(r)),
        Some(_) => Err(AppError::UnprocessableEntity(
            "The tax rate must be between 0 and 100".to_string(),
        )),
    }
}

pub(super) fn normalize_opt_text(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(super) fn normalize_sale_method(
    method: Option<&str>,
    paid_now: i64,
) -> Result<String, AppError> {
    match method {
        None => Ok("cash".to_string()),
        Some(raw) => {
            let trimmed = raw.trim().to_ascii_lowercase();
            if trimmed.is_empty() && paid_now == 0 {
                return Ok("cash".to_string());
            }
            if ALLOWED_SALE_METHODS.contains(&trimmed.as_str()) {
                Ok(trimmed)
            } else {
                Err(AppError::UnprocessableEntity(format!(
                    "method must be one of: {}",
                    ALLOWED_SALE_METHODS.join(", ")
                )))
            }
        }
    }
}

pub(super) fn calculate_discount_minor(
    base_minor: i64,
    value: Option<f64>,
    is_percent: Option<bool>,
) -> Result<i64, AppError> {
    let Some(val) = value else {
        return Ok(0);
    };
    if !val.is_finite() || val < 0.0 {
        return Err(AppError::UnprocessableEntity(
            "discount must be a non-negative finite number".to_string(),
        ));
    }
    if base_minor <= 0 || val == 0.0 {
        return Ok(0);
    }
    let pct_mode = is_percent.unwrap_or(true);
    if pct_mode {
        if val > 100.0 {
            return Err(AppError::UnprocessableEntity(
                "percentage discount must be between 0 and 100".to_string(),
            ));
        }
        let pct_milli = (val * 1000.0).round() as i128;
        let disc = ((base_minor as i128 * pct_milli) + 50_000) / 100_000;
        Ok(disc.clamp(0, base_minor as i128) as i64)
    } else {
        let flat = val.round();
        if flat > (MAX_MINOR as f64) {
            return Err(AppError::UnprocessableEntity(
                "discount amount is too large".to_string(),
            ));
        }
        Ok((flat as i64).clamp(0, base_minor))
    }
}

pub(super) fn allocate_bill_discount(lines_net: &[i64], bill_discount_minor: i64) -> Vec<i64> {
    if lines_net.is_empty() || bill_discount_minor <= 0 {
        return vec![0; lines_net.len()];
    }
    let total_net: i128 = lines_net.iter().map(|&n| n.max(0) as i128).sum();
    if total_net <= 0 {
        return vec![0; lines_net.len()];
    }
    let effective = (bill_discount_minor.max(0) as i128).min(total_net);
    let mut allocated_sum: i128 = 0;
    let mut out = Vec::with_capacity(lines_net.len());

    for (i, &net_i64) in lines_net.iter().enumerate() {
        let net = net_i64.max(0) as i128;
        if i == lines_net.len() - 1 {
            let rem = (effective - allocated_sum).clamp(0, net);
            out.push(rem as i64);
        } else {
            let share = ((net * effective) / total_net).min(net);
            out.push(share as i64);
            allocated_sum += share;
        }
    }

    out
}

pub fn copy_pos_meta_fields(src: &Value, dest: &mut Map<String, Value>) {
    for &k in POS_META_KEYS {
        if let Some(v) = src.get(k)
            && !v.is_null()
        {
            dest.insert(k.to_string(), v.clone());
        }
    }
}

pub fn parse_lines(raw: &Value) -> Vec<Value> {
    let arr_val = match raw {
        Value::Array(arr) => Value::Array(arr.clone()),
        Value::String(s) => match serde_json::from_str::<Value>(s) {
            Ok(v @ Value::Array(_)) => v,
            _ => return Vec::new(),
        },
        _ => return Vec::new(),
    };
    let Value::Array(arr) = arr_val else {
        return Vec::new();
    };

    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        if let Value::Object(obj) = item {
            let desc = obj
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let qty = obj.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let unit_price = obj
                .get("unitPriceMinor")
                .or_else(|| obj.get("unit_price_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let amt = obj
                .get("amountMinor")
                .or_else(|| obj.get("amount_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let item_id = obj
                .get("itemId")
                .or_else(|| obj.get("item_id"))
                .and_then(|v| v.as_i64());

            let mut line = json!({
                "description": desc,
                "quantity": qty,
                "unit_price_minor": unit_price,
                "amount_minor": amt,
                "item_id": item_id,
            });
            if let Some(sku) = obj.get("sku").and_then(|v| v.as_str()) {
                line["sku"] = json!(sku);
            }
            if let Some(unit) = obj.get("unit").and_then(|v| v.as_str()) {
                line["unit"] = json!(unit);
            }
            if let Some(hsn) = obj
                .get("hsnCode")
                .or_else(|| obj.get("hsn_code"))
                .and_then(|v| v.as_str())
            {
                line["hsn_code"] = json!(hsn);
            }
            if let Some(dv) = obj
                .get("discountValue")
                .or_else(|| obj.get("discount_value"))
                .and_then(|v| v.as_f64())
            {
                let is_pct = obj
                    .get("discountIsPercent")
                    .or_else(|| obj.get("discount_is_percent"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                line["discount_value"] = json!(dv);
                line["discount_is_percent"] = json!(is_pct);
            }
            if let Some(dm) = obj
                .get("discountMinor")
                .or_else(|| obj.get("discount_minor"))
                .and_then(|v| v.as_i64())
            {
                line["discount_minor"] = json!(dm);
            }
            if let Some(taxable) = obj
                .get("taxableMinor")
                .or_else(|| obj.get("taxable_minor"))
                .and_then(|v| v.as_i64())
            {
                line["taxable_minor"] = json!(taxable);
            }
            if let Some(tm) = obj
                .get("taxMinor")
                .or_else(|| obj.get("tax_minor"))
                .and_then(|v| v.as_i64())
            {
                let tr = obj
                    .get("taxRate")
                    .or_else(|| obj.get("tax_rate"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                line["tax_minor"] = json!(tm);
                line["tax_rate"] = json!(tr);
            }
            out.push(line);
        }
    }
    out
}
