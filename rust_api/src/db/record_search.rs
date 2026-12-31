use crate::{db::row_to_json, error::AppError};
use libsql::{Connection, Value as SqlValue};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Default, Deserialize)]
pub struct RecordSearch {
    pub q: Option<String>,
    /// Picker search: every word must match at least one searchable field.
    pub match_words: Option<bool>,
    pub exact_name: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub id: Option<i64>,
    pub ids: Option<String>,
    pub client_id: Option<i64>,
    pub include_unassigned_projects: Option<bool>,
    pub archived: Option<bool>,
    pub include_archived: Option<bool>,
    pub exclude_walk_in: Option<bool>,
    pub status: Option<String>,
    pub sort: Option<String>,
    pub desc: Option<bool>,
    #[serde(skip)]
    pub search_client_name: bool,
    /// Raw repeated `cf.*` / `cf_*` query pairs parsed by `routes::projects::search_projects`.
    #[serde(skip)]
    pub raw_cf_params: Vec<(String, String)>,
}

const MAX_CF_FILTERS: usize = 20;
const MAX_CF_SELECT_VALUES: usize = 20;
const UNAVAILABLE_CF_ERROR: &str = "One or more custom-field filters are unavailable.";

/// Strict finite decimal representation for `cf_min`/`cf_max` matching JSON/SQLite IEEE-754 double storage.
fn parse_cf_number(raw: &str, label: &str) -> Result<f64, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::UnprocessableEntity(format!(
            "Invalid number for custom-field filter '{label}'."
        )));
    }
    let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
    let valid_syntax = match digits.split_once('.') {
        Some((int_part, frac_part)) => {
            !int_part.is_empty()
                && !frac_part.is_empty()
                && int_part.bytes().all(|b| b.is_ascii_digit())
                && frac_part.bytes().all(|b| b.is_ascii_digit())
        }
        None => !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()),
    };
    if !valid_syntax {
        return Err(AppError::UnprocessableEntity(format!(
            "Invalid number for custom-field filter '{label}'."
        )));
    }
    let parsed = trimmed.parse::<f64>().map_err(|_| {
        AppError::UnprocessableEntity(format!("Invalid number for custom-field filter '{label}'."))
    })?;
    if !parsed.is_finite() {
        return Err(AppError::UnprocessableEntity(format!(
            "Number out of supported range for custom-field filter '{label}'."
        )));
    }
    Ok(if parsed == 0.0 { 0.0 } else { parsed })
}

/// Strict calendar-date parser (`YYYY-MM-DD`, years `0001..=9999`) for `cf_from`/`cf_to`.
fn parse_cf_date(raw: &str, label: &str) -> Result<String, AppError> {
    use chrono::Datelike;
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    let format_ok = bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit());
    let parsed = if format_ok {
        chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").ok()
    } else {
        None
    };
    let Some(date) = parsed else {
        return Err(AppError::UnprocessableEntity(format!(
            "Custom-field filter '{label}' must be a valid YYYY-MM-DD date."
        )));
    };
    if !(1..=9999).contains(&date.year()) {
        return Err(AppError::UnprocessableEntity(format!(
            "Custom-field filter '{label}' must be between 0001-01-01 and 9999-12-31."
        )));
    }
    Ok(trimmed.to_string())
}

pub async fn page(
    db: &Connection,
    org: i64,
    kind: &str,
    params: RecordSearch,
) -> Result<Value, AppError> {
    let (table, columns) = match kind {
        "clients" => (
            "clients",
            "name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR contact_name LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\' OR tax_id LIKE ? ESCAPE '\\' OR (CASE WHEN json_type(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END) = 'object' AND json_type(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, '$.display_name') = 'text' THEN json_extract(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END, '$.display_name') ELSE NULL END) LIKE ? ESCAPE '\\'",
        ),
        "projects" => (
            "projects",
            "name LIKE ? ESCAPE '\\' OR tagline LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\'",
        ),
        _ => return Err(AppError::NotFound),
    };
    let mut where_sql = String::from("org_id = ?");
    let mut args = vec![SqlValue::Integer(org)];
    if !params.include_archived.unwrap_or(false) {
        where_sql.push_str(if params.archived.unwrap_or(false) {
            " AND archived_at IS NOT NULL"
        } else {
            " AND archived_at IS NULL"
        });
    }
    if kind == "clients" && params.exclude_walk_in.unwrap_or(false) {
        where_sql.push_str(" AND (CASE WHEN json_valid(meta_json) THEN json_type(meta_json, '$.walk_in') END) IS NOT 'true'");
    }
    if let Some(id) = params.id {
        where_sql.push_str(" AND id = ?");
        args.push(SqlValue::Integer(id));
    }
    if let Some(ids) = params.ids {
        let values = ids
            .split(',')
            .map(str::parse::<i64>)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| AppError::BadRequest("Invalid record IDs".into()))?;
        if values.is_empty() || values.len() > 100 || values.iter().any(|id| *id <= 0) {
            return Err(AppError::BadRequest(
                "Choose between 1 and 100 valid IDs".into(),
            ));
        }
        let placeholders = vec!["?"; values.len()].join(",");
        where_sql.push_str(&format!(" AND id IN ({placeholders})"));
        args.extend(values.into_iter().map(SqlValue::Integer));
    }
    if kind == "projects"
        && let Some(id) = params.client_id
    {
        if params.include_unassigned_projects.unwrap_or(false) {
            where_sql.push_str(" AND (client_id = ? OR client_id IS NULL)");
        } else {
            where_sql.push_str(" AND client_id = ?");
        }
        args.push(SqlValue::Integer(id));
    }
    if kind == "clients"
        && let Some(name) = params
            .exact_name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
    {
        where_sql.push_str(" AND (LOWER(TRIM(name)) = LOWER(?) OR LOWER(TRIM(CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END)) = LOWER(?))");
        args.push(SqlValue::Text(name.to_string()));
        args.push(SqlValue::Text(name.to_string()));
    }
    if let Some(status) = params.status.filter(|s| !s.is_empty()) {
        where_sql.push_str(" AND status = ?");
        args.push(SqlValue::Text(status));
    }
    let trimmed_q = params
        .q
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let has_cf_params = kind == "projects" && !params.raw_cf_params.is_empty();
    let project_defs = if kind == "projects" && (trimmed_q.is_some() || has_cf_params) {
        Some(crate::db::custom_fields::list_definitions(db, org, "project").await?)
    } else {
        None
    };

    if has_cf_params {
        use std::collections::{BTreeMap, HashMap, HashSet};
        let defs = project_defs.as_deref().unwrap_or(&[]);
        let def_by_key: HashMap<&str, &crate::db::custom_fields::CustomFieldDefinition> =
            defs.iter().map(|d| (d.field_key.as_str(), d)).collect();

        let mut cf_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut cf_min_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut cf_max_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut cf_from_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut cf_to_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut distinct_keys: HashSet<String> = HashSet::new();

        for (raw_key, raw_val) in &params.raw_cf_params {
            if let Some(field_key) = raw_key.strip_prefix("cf.") {
                if field_key.is_empty() {
                    return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
                }
                distinct_keys.insert(field_key.to_string());
                cf_map
                    .entry(field_key.to_string())
                    .or_default()
                    .push(raw_val.clone());
            } else if let Some(field_key) = raw_key.strip_prefix("cf_min.") {
                if field_key.is_empty() {
                    return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
                }
                distinct_keys.insert(field_key.to_string());
                cf_min_map
                    .entry(field_key.to_string())
                    .or_default()
                    .push(raw_val.clone());
            } else if let Some(field_key) = raw_key.strip_prefix("cf_max.") {
                if field_key.is_empty() {
                    return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
                }
                distinct_keys.insert(field_key.to_string());
                cf_max_map
                    .entry(field_key.to_string())
                    .or_default()
                    .push(raw_val.clone());
            } else if let Some(field_key) = raw_key.strip_prefix("cf_from.") {
                if field_key.is_empty() {
                    return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
                }
                distinct_keys.insert(field_key.to_string());
                cf_from_map
                    .entry(field_key.to_string())
                    .or_default()
                    .push(raw_val.clone());
            } else if let Some(field_key) = raw_key.strip_prefix("cf_to.") {
                if field_key.is_empty() {
                    return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
                }
                distinct_keys.insert(field_key.to_string());
                cf_to_map
                    .entry(field_key.to_string())
                    .or_default()
                    .push(raw_val.clone());
            } else {
                // Reject unsupported cf_* operators uniformly.
                return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
            }
        }
        if distinct_keys.len() > MAX_CF_FILTERS {
            return Err(AppError::UnprocessableEntity(
                "Too many custom-field filters supplied.".into(),
            ));
        }

        let safe_cf_obj = "CASE WHEN json_type(CASE WHEN json_valid(projects.meta_json) THEN projects.meta_json ELSE '{}' END, '$.custom_fields') = 'object' \
                           THEN json_extract(CASE WHEN json_valid(projects.meta_json) THEN projects.meta_json ELSE '{}' END, '$.custom_fields') \
                           ELSE '{}' END";

        for (field_key, raw_values) in cf_map {
            let def = def_by_key
                .get(field_key.as_str())
                .ok_or_else(|| AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()))?;
            match def.field_type.as_str() {
                "select" => {
                    if raw_values.is_empty() || raw_values.len() > MAX_CF_SELECT_VALUES {
                        return Err(AppError::UnprocessableEntity(
                            "Select filter accepts between 1 and 20 values.".into(),
                        ));
                    }
                    let mut seen = HashSet::new();
                    let mut deduped = Vec::new();
                    for val in raw_values {
                        if !def.options.iter().any(|opt| opt == &val) {
                            return Err(AppError::UnprocessableEntity(format!(
                                "Invalid option for custom-field filter '{}'.",
                                def.label
                            )));
                        }
                        if seen.insert(val.clone()) {
                            deduped.push(val);
                        }
                    }
                    let placeholders = vec!["?"; deduped.len()].join(", ");
                    where_sql.push_str(&format!(
                        " AND EXISTS ( \
                            SELECT 1 FROM json_each({safe_cf_obj}) cf \
                            WHERE cf.key = ? \
                              AND (CASE WHEN cf.type = 'text' THEN cf.value ELSE NULL END) IN ({placeholders}) \
                        )"
                    ));
                    args.push(SqlValue::Text(field_key));
                    for val in deduped {
                        args.push(SqlValue::Text(val));
                    }
                }
                "boolean" => {
                    if raw_values.len() != 1 {
                        return Err(AppError::UnprocessableEntity(
                            "Boolean filter accepts exactly one true or false value.".into(),
                        ));
                    }
                    let token = match raw_values[0].as_str() {
                        "true" => "true",
                        "false" => "false",
                        _ => {
                            return Err(AppError::UnprocessableEntity(
                                "Boolean filter value must be true or false.".into(),
                            ));
                        }
                    };
                    where_sql.push_str(&format!(
                        " AND EXISTS ( \
                            SELECT 1 FROM json_each({safe_cf_obj}) cf \
                            WHERE cf.key = ? \
                              AND cf.type = ? \
                        )"
                    ));
                    args.push(SqlValue::Text(field_key));
                    args.push(SqlValue::Text(token.to_string()));
                }
                _ => {
                    return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
                }
            }
        }

        // Number range filters (cf_min.<key>, cf_max.<key>)
        let num_keys: HashSet<String> = cf_min_map
            .keys()
            .chain(cf_max_map.keys())
            .cloned()
            .collect();
        let mut sorted_num_keys: Vec<String> = num_keys.into_iter().collect();
        sorted_num_keys.sort();
        for field_key in sorted_num_keys {
            let def = def_by_key
                .get(field_key.as_str())
                .ok_or_else(|| AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()))?;
            if def.field_type != "number" {
                return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
            }
            let min_val = match cf_min_map.get(&field_key) {
                None => None,
                Some(vals) if vals.len() == 1 => Some(parse_cf_number(&vals[0], &def.label)?),
                Some(_) => {
                    return Err(AppError::UnprocessableEntity(format!(
                        "Duplicate minimum boundary for custom-field filter '{}'.",
                        def.label
                    )));
                }
            };
            let max_val = match cf_max_map.get(&field_key) {
                None => None,
                Some(vals) if vals.len() == 1 => Some(parse_cf_number(&vals[0], &def.label)?),
                Some(_) => {
                    return Err(AppError::UnprocessableEntity(format!(
                        "Duplicate maximum boundary for custom-field filter '{}'.",
                        def.label
                    )));
                }
            };
            if let (Some(lo), Some(hi)) = (min_val, max_val)
                && lo > hi
            {
                return Err(AppError::UnprocessableEntity(format!(
                    "Minimum cannot be greater than maximum for custom-field filter '{}'.",
                    def.label
                )));
            }
            let num_expr = "CASE WHEN cf.type IN ('integer', 'real') THEN cf.value ELSE NULL END";
            let mut clauses = Vec::new();
            args.push(SqlValue::Text(field_key));
            if let Some(lo) = min_val {
                clauses.push(format!("({num_expr}) >= ?"));
                args.push(SqlValue::Real(lo));
            }
            if let Some(hi) = max_val {
                clauses.push(format!("({num_expr}) <= ?"));
                args.push(SqlValue::Real(hi));
            }
            where_sql.push_str(&format!(
                " AND EXISTS ( \
                    SELECT 1 FROM json_each({safe_cf_obj}) cf \
                    WHERE cf.key = ? AND {} \
                )",
                clauses.join(" AND ")
            ));
        }

        // Date range filters (cf_from.<key>, cf_to.<key>)
        let date_keys: HashSet<String> = cf_from_map
            .keys()
            .chain(cf_to_map.keys())
            .cloned()
            .collect();
        let mut sorted_date_keys: Vec<String> = date_keys.into_iter().collect();
        sorted_date_keys.sort();
        for field_key in sorted_date_keys {
            let def = def_by_key
                .get(field_key.as_str())
                .ok_or_else(|| AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()))?;
            if def.field_type != "date" {
                return Err(AppError::UnprocessableEntity(UNAVAILABLE_CF_ERROR.into()));
            }
            let from_val = match cf_from_map.get(&field_key) {
                None => None,
                Some(vals) if vals.len() == 1 => Some(parse_cf_date(&vals[0], &def.label)?),
                Some(_) => {
                    return Err(AppError::UnprocessableEntity(format!(
                        "Duplicate start date for custom-field filter '{}'.",
                        def.label
                    )));
                }
            };
            let to_val = match cf_to_map.get(&field_key) {
                None => None,
                Some(vals) if vals.len() == 1 => Some(parse_cf_date(&vals[0], &def.label)?),
                Some(_) => {
                    return Err(AppError::UnprocessableEntity(format!(
                        "Duplicate end date for custom-field filter '{}'.",
                        def.label
                    )));
                }
            };
            if let (Some(from), Some(to)) = (&from_val, &to_val)
                && from > to
            {
                return Err(AppError::UnprocessableEntity(format!(
                    "Start date cannot be after end date for custom-field filter '{}'.",
                    def.label
                )));
            }
            let y = "CAST(substr(cf.value, 1, 4) AS INTEGER)";
            let m = "CAST(substr(cf.value, 6, 2) AS INTEGER)";
            let d = "CAST(substr(cf.value, 9, 2) AS INTEGER)";
            let date_expr = format!(
                "CASE WHEN cf.type = 'text' \
                  AND length(cf.value) = 10 \
                  AND cf.value GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
                  AND {y} BETWEEN 1 AND 9999 \
                  AND {m} BETWEEN 1 AND 12 \
                  AND {d} >= 1 \
                  AND {d} <= CASE \
                    WHEN {m} IN (4, 6, 9, 11) THEN 30 \
                    WHEN {m} = 2 THEN CASE \
                      WHEN ({y} % 400 = 0 OR ({y} % 4 = 0 AND {y} % 100 <> 0)) THEN 29 \
                      ELSE 28 \
                    END \
                    ELSE 31 \
                  END \
                 THEN cf.value ELSE NULL END"
            );
            let mut clauses = Vec::new();
            args.push(SqlValue::Text(field_key));
            if let Some(from) = from_val {
                clauses.push(format!("({date_expr}) >= ?"));
                args.push(SqlValue::Text(from));
            }
            if let Some(to) = to_val {
                clauses.push(format!("({date_expr}) <= ?"));
                args.push(SqlValue::Text(to));
            }
            where_sql.push_str(&format!(
                " AND EXISTS ( \
                    SELECT 1 FROM json_each({safe_cf_obj}) cf \
                    WHERE cf.key = ? AND {} \
                )",
                clauses.join(" AND ")
            ));
        }
    }

    if let Some(q) = trimmed_q {
        let terms: Vec<&str> = if params.match_words.unwrap_or(false) {
            let terms: Vec<&str> = q.split_whitespace().collect();
            if terms.len() > 8 || q.len() > 256 {
                return Err(AppError::BadRequest("Search supports up to eight words and 256 bytes.".into()));
            }
            terms
        } else {
            vec![q.as_str()]
        };
        for term in terms {
            let escaped = term
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let pattern = format!("%{escaped}%");
            where_sql.push_str(&format!(" AND ({columns}"));
            let client_name = kind == "projects" && params.search_client_name;
            if client_name {
                where_sql.push_str(" OR EXISTS (SELECT 1 FROM clients c WHERE c.id = projects.client_id AND c.org_id = projects.org_id AND (c.name LIKE ? ESCAPE '\\' OR (CASE WHEN json_valid(c.meta_json) THEN json_extract(c.meta_json, '$.display_name') END) LIKE ? ESCAPE '\\'))");
            }
            let mut eligible_custom_keys: Vec<String> = Vec::new();
            if kind == "projects" {
                let safe_meta =
                    "CASE WHEN json_valid(projects.meta_json) THEN projects.meta_json ELSE '{}' END";
                for key in ["po_number", "site_address"] {
                    where_sql.push_str(&format!(
                        " OR (CASE WHEN json_type({safe_meta}) = 'object' \
                         AND json_type({safe_meta}, '$.{key}') = 'text' \
                         THEN json_extract({safe_meta}, '$.{key}') \
                         ELSE NULL END) LIKE ? ESCAPE '\\'"
                    ));
                }
                let defs = project_defs.as_deref().unwrap_or(&[]);
                eligible_custom_keys = defs
                    .iter()
                    .filter(|d| matches!(d.field_type.as_str(), "text" | "select"))
                    .map(|d| d.field_key.clone())
                    .collect();
                if !eligible_custom_keys.is_empty() {
                    let placeholders = vec!["?"; eligible_custom_keys.len()].join(", ");
                    where_sql.push_str(&format!(
                        " OR EXISTS ( \
                            SELECT 1 FROM json_each( \
                                CASE WHEN json_type({safe_meta}, '$.custom_fields') = 'object' \
                                     THEN json_extract({safe_meta}, '$.custom_fields') \
                                     ELSE '{{}}' END \
                            ) cf \
                            WHERE cf.key IN ({placeholders}) \
                              AND (CASE WHEN cf.type = 'text' THEN cf.value ELSE NULL END) LIKE ? ESCAPE '\\' \
                        )"
                    ));
                }
            }
            where_sql.push(')');
            let count = if kind == "clients" {
                7
            } else if client_name {
                5
            } else {
                3
            };
            for _ in 0..count {
                args.push(SqlValue::Text(pattern.clone()));
            }
            if kind == "projects" {
                // po_number, site_address
                args.push(SqlValue::Text(pattern.clone()));
                args.push(SqlValue::Text(pattern.clone()));
                if !eligible_custom_keys.is_empty() {
                    for key in eligible_custom_keys {
                        args.push(SqlValue::Text(key));
                    }
                    args.push(SqlValue::Text(pattern));
                }
            }
        }
    }
    let order = match (kind, params.sort.as_deref()) {
        (_, Some("created_at")) => "created_at",
        ("clients", Some("name")) => {
            "COALESCE(NULLIF(TRIM(CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.display_name') END), ''), name) COLLATE NOCASE"
        }
        ("clients", Some("contact_name")) => "contact_name COLLATE NOCASE",
        ("clients", Some("email")) => "email COLLATE NOCASE",
        ("clients", Some("phone")) => "phone COLLATE NOCASE",
        ("clients", Some("status")) => "status COLLATE NOCASE",
        ("projects", Some("tagline")) => "tagline COLLATE NOCASE",
        ("projects", Some("start_date")) => "start_date",
        ("projects", Some("status")) => "status COLLATE NOCASE",
        ("projects", Some("contract_value")) => "contract_value_minor",
        _ => "name COLLATE NOCASE",
    };
    let direction = if params.desc.unwrap_or(false) {
        "DESC"
    } else {
        "ASC"
    };
    let limit = params.limit.unwrap_or(25).clamp(1, 100);
    let offset = params.offset.unwrap_or(0).max(0);
    let mut count = db
        .query(
            &format!("SELECT COUNT(*) FROM {table} WHERE {where_sql}"),
            args.clone(),
        )
        .await?;
    let total = count
        .next()
        .await?
        .ok_or_else(|| AppError::Internal("Search count missing".into()))?
        .get::<i64>(0)?;
    drop(count);
    args.push(SqlValue::Integer(limit));
    args.push(SqlValue::Integer(offset));
    let sql = format!(
        "SELECT * FROM {table} WHERE {where_sql} ORDER BY {order} {direction}, id {direction} LIMIT ? OFFSET ?"
    );
    let mut rows = db.query(&sql, args).await?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().await? {
        data.push(row_to_json(&row)?);
    }
    Ok(json!({"data": data, "total": total, "limit": limit, "offset": offset}))
}
