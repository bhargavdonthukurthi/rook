use crate::error::AppError;
use fernet::Fernet;
use libsql::{Connection, Value as LibsqlValue};
use serde_json::{Value, json};

pub const PII_FIELDS: &[&str] = &["salary", "national_id", "passport_number", "date_of_birth"];
pub const PII_BANK_META_KEYS: &[&str] = &["account_number", "ifsc_code", "upi_id", "iban"];

#[derive(Clone)]
pub struct PiiVault {
    _keys: Vec<String>,
    fernets: Vec<Fernet>,
    pub masking: bool,
}

impl Default for PiiVault {
    fn default() -> Self {
        Self::from_env()
    }
}

impl PiiVault {
    pub fn from_env() -> Self {
        let keys = std::env::var("PII_ENCRYPTION_KEY")
            .or_else(|_| std::env::var("ROOK_PII_KEYS"))
            .unwrap_or_default();
        let masking = std::env::var("PII_MASKING")
            .or_else(|_| std::env::var("ROOK_PII_MASKING"))
            .map(|v| {
                let v = v.trim().to_lowercase();
                v == "1" || v == "true" || v == "yes"
            })
            .unwrap_or(false);
        Self::new(&keys, masking)
    }

    pub fn new(raw_keys: &str, masking: bool) -> Self {
        let keys: Vec<String> = raw_keys
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let fernets: Vec<Fernet> = keys
            .iter()
            .filter_map(|k| {
                let parsed = Fernet::new(k);
                if parsed.is_none() {
                    tracing::warn!("Ignoring malformed PII encryption key entry");
                }
                parsed
            })
            .collect();

        Self {
            _keys: keys,
            fernets,
            masking,
        }
    }

    pub fn is_enabled(&self) -> bool {
        !self.fernets.is_empty()
    }

    pub fn is_encryption_required_env() -> bool {
        if let Ok(req) = std::env::var("PII_ENCRYPTION_REQUIRED") {
            let v = req.trim().to_ascii_lowercase();
            return v == "1" || v == "true" || v == "yes";
        }
        let explicit_env = std::env::var("ENVIRONMENT")
            .ok()
            .or_else(|| std::env::var("APP_ENV").ok())
            .or_else(|| std::env::var("ROOK_ENV").ok())
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty());
        match explicit_env.as_deref() {
            Some("dev" | "development" | "local" | "test") => false,
            Some(_) => true,
            // Production binaries deployed without CARGO fail closed when ENVIRONMENT is unset;
            // `cargo test` harnesses that omit ENVIRONMENT/PII_ENCRYPTION_KEY remain runnable.
            None => std::env::var_os("CARGO").is_none(),
        }
    }

    pub fn seal_strict(&self, values: &Value) -> Result<String, AppError> {
        self.seal(values).ok_or_else(|| {
            AppError::ServiceUnavailable(
                "PII encryption failed or encryption key is unavailable".to_string(),
            )
        })
    }

    pub fn open_strict(&self, token: &str) -> Result<serde_json::Map<String, Value>, AppError> {
        self.open(token).ok_or_else(|| {
            AppError::ServiceUnavailable(
                "PII decryption failed; check PII_ENCRYPTION_KEY".to_string(),
            )
        })
    }

    pub fn seal(&self, values: &Value) -> Option<String> {
        let primary = self.fernets.first()?;
        let mut obj = serde_json::Map::new();
        for &field in PII_FIELDS {
            obj.insert(
                field.to_string(),
                values.get(field).cloned().unwrap_or(Value::Null),
            );
        }
        for &bank_key in PII_BANK_META_KEYS {
            if let Some(val) = values.get(bank_key).filter(|v| !v.is_null()) {
                obj.insert(bank_key.to_string(), val.clone());
            }
        }
        let serialized = serde_json::to_string(&obj).ok()?;
        Some(primary.encrypt(serialized.as_bytes()))
    }

    pub fn open(&self, token: &str) -> Option<serde_json::Map<String, Value>> {
        if self.fernets.is_empty() {
            return None;
        }
        let raw_ciphertext = if token.trim_start().starts_with('{') {
            serde_json::from_str::<Value>(token)
                .ok()
                .and_then(|v| {
                    v.get("ciphertext")
                        .and_then(|c| c.as_str())
                        .map(str::to_string)
                })
                .unwrap_or_else(|| token.to_string())
        } else {
            token.to_string()
        };
        for fernet in &self.fernets {
            if let Ok(decrypted) = fernet.decrypt(&raw_ciphertext) {
                if let Ok(Value::Object(map)) = serde_json::from_slice(&decrypted) {
                    return Some(map);
                }
            }
        }
        None
    }

    /// Seals PII values into a versioned envelope containing `key_id` for operational rotation tracking.
    pub fn seal_versioned(&self, values: &Value, key_id: &str) -> Result<String, AppError> {
        let ciphertext = self.seal_strict(values)?;
        let envelope = json!({
            "version": 1,
            "key_id": key_id,
            "ciphertext": ciphertext,
        });
        serde_json::to_string(&envelope)
            .map_err(|e| AppError::Internal(format!("Failed to serialize PII envelope: {e}")))
    }

    pub fn envelope_key_id(token: &str) -> Option<String> {
        if !token.trim_start().starts_with('{') {
            return None;
        }
        serde_json::from_str::<Value>(token)
            .ok()
            .and_then(|v| v.get("key_id").and_then(|k| k.as_str()).map(str::to_string))
    }

    pub fn shape_employee(&self, mut row: Value, reveal: bool) -> Value {
        let pii_enc = match row.get("pii_enc") {
            Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
            _ => None,
        };

        if let Value::Object(ref mut map) = row {
            map.remove("pii_enc");
        }

        if let Some(token) = pii_enc {
            match self.open(&token) {
                Some(unsealed) => {
                    if let Value::Object(ref mut map) = row {
                        for (k, v) in unsealed {
                            if PII_BANK_META_KEYS.contains(&k.as_str()) {
                                if let Some(Value::Object(meta_map)) = map.get_mut("meta_json") {
                                    meta_map.insert(k, v);
                                }
                            } else {
                                map.insert(k, v);
                            }
                        }
                    }
                }
                None => {
                    if let Value::Object(ref mut map) = row {
                        map.insert("salary".to_string(), Value::Null);
                        map.insert("national_id".to_string(), json!(""));
                        map.insert("passport_number".to_string(), json!(""));
                        map.insert("date_of_birth".to_string(), Value::Null);
                        if let Some(Value::Object(meta_map)) = map.get_mut("meta_json") {
                            for &bank_key in PII_BANK_META_KEYS {
                                if meta_map.contains_key(bank_key) {
                                    meta_map.insert(bank_key.to_string(), json!(""));
                                }
                            }
                        }
                        map.insert("pii_unavailable".to_string(), json!(true));
                    }
                    return row;
                }
            }
        }

        if self.masking && !reveal {
            if let Value::Object(ref mut map) = row {
                map.insert("salary".to_string(), Value::Null);
                map.insert("date_of_birth".to_string(), Value::Null);
                let nat_id = map
                    .get("national_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let pass_no = map
                    .get("passport_number")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                map.insert("national_id".to_string(), json!(mask_text(&nat_id)));
                map.insert("passport_number".to_string(), json!(mask_text(&pass_no)));
                if let Some(Value::Object(meta_map)) = map.get_mut("meta_json") {
                    for &bank_key in PII_BANK_META_KEYS {
                        if let Some(raw_val) = meta_map.get(bank_key).and_then(|v| v.as_str())
                            && !raw_val.trim().is_empty()
                        {
                            let masked = mask_text(raw_val);
                            meta_map.insert(bank_key.to_string(), json!(masked));
                        }
                    }
                }
                map.insert("pii_masked".to_string(), json!(true));
            }
        }

        row
    }
}

pub fn mask_text(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let len = trimmed.chars().count();
    let bullet_count = if len > 4 { len - 4 } else { 4 };
    let bullets = "•".repeat(bullet_count);
    let suffix: String = trimmed
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{}{}", bullets, suffix)
}

/// Dry-run inventory of employee rows that still store unencrypted plaintext PII
/// (`pii_enc` empty/null while `salary`, `national_id`, `passport_number`, or `date_of_birth` is populated).
/// Never logs or returns plaintext values.
pub async fn inventory_plaintext_employees(conn: &Connection) -> Result<i64, AppError> {
    let mut rows = conn
        .query(
            "SELECT COUNT(*) FROM employees \
             WHERE COALESCE(pii_enc, '') = '' \
               AND (salary IS NOT NULL \
                    OR COALESCE(national_id, '') != '' \
                    OR COALESCE(passport_number, '') != '' \
                    OR COALESCE(date_of_birth, '') != '')",
            (),
        )
        .await?;
    let count = match rows.next().await? {
        Some(r) => r.get::<i64>(0)?,
        None => 0,
    };
    Ok(count)
}

/// Bounded, resumable remediation that encrypts legacy plaintext employee PII rows
/// using optimistic concurrency (`WHERE id = ? AND COALESCE(pii_enc, '') = ''`).
pub async fn remediate_plaintext_employees(
    conn: &Connection,
    vault: &PiiVault,
    batch_limit: i64,
) -> Result<usize, AppError> {
    if !vault.is_enabled() {
        return Err(AppError::ServiceUnavailable(
            "PII_ENCRYPTION_KEY is required to remediate plaintext PII".to_string(),
        ));
    }
    let limit = batch_limit.clamp(1, 500);
    let mut rows = conn
        .query(
            "SELECT id, salary, national_id, passport_number, date_of_birth, meta_json \
             FROM employees \
             WHERE COALESCE(pii_enc, '') = '' \
               AND (salary IS NOT NULL \
                    OR COALESCE(national_id, '') != '' \
                    OR COALESCE(passport_number, '') != '' \
                    OR COALESCE(date_of_birth, '') != '') \
             ORDER BY id ASC LIMIT ?1",
            [LibsqlValue::Integer(limit)],
        )
        .await?;

    let mut candidates = Vec::new();
    while let Some(row) = rows.next().await? {
        candidates.push(crate::db::row::row_to_json(&row)?);
    }

    let mut remediated = 0usize;
    for emp in candidates {
        let id = emp.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        if id <= 0 {
            continue;
        }
        let mut pii_map = serde_json::Map::new();
        for &field in PII_FIELDS {
            pii_map.insert(
                field.to_string(),
                emp.get(field).cloned().unwrap_or(Value::Null),
            );
        }
        let mut meta_obj = emp
            .get("meta_json")
            .and_then(|v| v.as_str())
            .and_then(|s| serde_json::from_str::<serde_json::Map<String, Value>>(s).ok())
            .unwrap_or_default();
        for &bank_key in PII_BANK_META_KEYS {
            if let Some(val) = meta_obj.remove(bank_key)
                && !val.is_null()
            {
                pii_map.insert(bank_key.to_string(), val);
            }
        }
        let sealed = vault.seal_strict(&Value::Object(pii_map))?;
        let clean_meta =
            serde_json::to_string(&Value::Object(meta_obj)).unwrap_or_else(|_| "{}".to_string());
        let updated = conn
            .execute(
                "UPDATE employees \
                 SET pii_enc = ?1, salary = NULL, national_id = '', passport_number = '', \
                     date_of_birth = NULL, meta_json = ?2, updated_at = datetime('now') \
                 WHERE id = ?3 AND COALESCE(pii_enc, '') = ''",
                [
                    LibsqlValue::Text(sealed),
                    LibsqlValue::Text(clean_meta),
                    LibsqlValue::Integer(id),
                ],
            )
            .await?;
        if updated == 1 {
            remediated += 1;
        }
    }
    Ok(remediated)
}

/// Bounded, resumable, concurrency-safe PII key-rotation batch.
/// Uses optimistic concurrency (`WHERE id = ? AND pii_enc = ?`) so concurrent user edits
/// are never overwritten by the rotation worker.
pub async fn rotate_employee_pii_batch(
    conn: &Connection,
    vault: &PiiVault,
    target_key_id: &str,
    batch_limit: i64,
) -> Result<(usize, usize), AppError> {
    if !vault.is_enabled() {
        return Err(AppError::ServiceUnavailable(
            "PII_ENCRYPTION_KEY is required for key rotation".to_string(),
        ));
    }
    let limit = batch_limit.clamp(1, 500);
    let key_pattern = format!("%\"key_id\":\"{target_key_id}\"%");
    let mut rows = conn
        .query(
            "SELECT id, pii_enc FROM employees \
             WHERE COALESCE(pii_enc, '') != '' AND pii_enc NOT LIKE ?1 \
             ORDER BY id ASC LIMIT ?2",
            [LibsqlValue::Text(key_pattern), LibsqlValue::Integer(limit)],
        )
        .await?;

    let mut candidates = Vec::new();
    while let Some(row) = rows.next().await? {
        let id = row.get::<i64>(0)?;
        let token = row.get::<String>(1)?;
        if PiiVault::envelope_key_id(&token).as_deref() != Some(target_key_id) {
            candidates.push((id, token));
        }
    }

    let scanned = candidates.len();
    let mut rotated = 0usize;
    for (id, old_token) in candidates {
        let opened = vault.open_strict(&old_token)?;
        let new_token = vault.seal_versioned(&Value::Object(opened), target_key_id)?;
        let updated = conn
            .execute(
                "UPDATE employees SET pii_enc = ?1, updated_at = datetime('now') \
                 WHERE id = ?2 AND pii_enc = ?3",
                [
                    LibsqlValue::Text(new_token),
                    LibsqlValue::Integer(id),
                    LibsqlValue::Text(old_token),
                ],
            )
            .await?;
        if updated == 1 {
            rotated += 1;
        }
    }
    Ok((scanned, rotated))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mask_text() {
        assert_eq!(mask_text(""), "");
        assert_eq!(mask_text("1234"), "••••1234");
        assert_eq!(mask_text("12345678"), "••••5678");
    }

    #[test]
    fn test_pii_vault_seal_and_open() {
        // 32-byte urlsafe base64 key
        let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let vault = PiiVault::new(key, false);
        assert!(vault.is_enabled());

        let data = json!({
            "salary": 50000.0,
            "national_id": "NAT-12345",
            "passport_number": "PASS-9988",
            "date_of_birth": "1990-05-15",
            "other": "ignored"
        });

        let token = vault.seal(&data).expect("seal");
        assert!(!token.is_empty());

        let opened = vault.open(&token).expect("open");
        assert_eq!(
            opened.get("national_id").and_then(|v| v.as_str()),
            Some("NAT-12345")
        );
        assert_eq!(opened.get("salary").and_then(|v| v.as_f64()), Some(50000.0));
    }

    #[test]
    fn test_pii_vault_seals_and_masks_bank_meta_keys() {
        let key = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let vault = PiiVault::new(key, true);
        let data = json!({
            "salary": 4000.0,
            "national_id": "NAT-1",
            "passport_number": "PASS-2",
            "date_of_birth": "1992-01-01",
            "account_number": "1234567890",
            "ifsc_code": "HDFC0001234",
            "iban": "AE070331234567890123456"
        });
        let token = vault.seal(&data).expect("seal bank keys");
        let row = json!({
            "id": 1,
            "pii_enc": token,
            "meta_json": { "bank_name": "ADCB" }
        });

        let masked = vault.shape_employee(row.clone(), false);
        assert_eq!(masked["pii_masked"], json!(true));
        assert_eq!(masked["meta_json"]["account_number"], json!("••••••7890"));
        assert_eq!(masked["meta_json"]["ifsc_code"], json!("•••••••1234"));
        assert_eq!(masked["meta_json"]["bank_name"], json!("ADCB"));

        let revealed = vault.shape_employee(row, true);
        assert_eq!(revealed["meta_json"]["account_number"], json!("1234567890"));
        assert_eq!(revealed["meta_json"]["ifsc_code"], json!("HDFC0001234"));
        assert_eq!(
            revealed["meta_json"]["iban"],
            json!("AE070331234567890123456")
        );
    }
}
