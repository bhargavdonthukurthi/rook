use fernet::Fernet;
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

        let fernets: Vec<Fernet> = keys.iter().filter_map(|k| Fernet::new(k)).collect();

        Self {
            _keys: keys,
            fernets,
            masking,
        }
    }

    pub fn is_enabled(&self) -> bool {
        !self.fernets.is_empty()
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
        for fernet in &self.fernets {
            if let Ok(decrypted) = fernet.decrypt(token) {
                if let Ok(Value::Object(map)) = serde_json::from_slice(&decrypted) {
                    return Some(map);
                }
            }
        }
        None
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
