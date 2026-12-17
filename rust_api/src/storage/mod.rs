use percent_encoding::{AsciiSet, CONTROLS, percent_decode_str, utf8_percent_encode};
use rand::RngCore;
use reqwest::{Client, StatusCode as ReqwestStatusCode};
use std::time::Duration;

use crate::error::AppError;

/// Characters that should be percent-encoded when encoding URL path segments.
/// Matches Python's `quote(key, safe="/")`.
const PATH_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'`')
    .add(b'{')
    .add(b'}');

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadIfAbsentOutcome {
    Created,
    AlreadyExists,
}

#[derive(Clone, Debug)]
pub struct ObjectStorage {
    base_url: Option<String>,
    client: Client,
}

impl Default for ObjectStorage {
    fn default() -> Self {
        Self::new(None)
    }
}

impl ObjectStorage {
    pub fn new(base_url: Option<String>) -> Self {
        let normalized = base_url.and_then(|u| {
            let trimmed = u.trim().trim_end_matches('/').to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(format!("{}/", trimmed))
            }
        });

        let client = Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .unwrap_or_default();

        Self {
            base_url: normalized,
            client,
        }
    }

    pub fn configured(&self) -> bool {
        if let Some(ref base) = self.base_url {
            let stripped = base.trim_matches('/');
            !stripped.is_empty() && (base.starts_with("http://") || base.starts_with("https://"))
        } else {
            false
        }
    }

    pub fn url_for(&self, key: &str) -> String {
        match &self.base_url {
            Some(base) => {
                // Encode each segment, preserving '/'
                let encoded_parts: Vec<String> = key
                    .split('/')
                    .map(|part| utf8_percent_encode(part, PATH_ENCODE_SET).to_string())
                    .collect();
                format!("{}{}", base, encoded_parts.join("/"))
            }
            None => key.to_string(),
        }
    }

    pub fn key_from_url(&self, url: &str) -> Option<String> {
        let base = self.base_url.as_ref()?;
        if !self.configured() || !url.starts_with(base) {
            return None;
        }
        let remainder = &url[base.len()..];
        if remainder.is_empty() {
            return None;
        }
        let decoded = percent_decode_str(remainder)
            .decode_utf8_lossy()
            .to_string();
        if decoded.is_empty() {
            None
        } else {
            Some(decoded)
        }
    }

    pub async fn upload(
        &self,
        key: &str,
        content: Vec<u8>,
        content_type: &str,
    ) -> Result<(), AppError> {
        if !self.configured() {
            return Ok(());
        }
        let target_url = self.url_for(key);
        let resp = self
            .client
            .put(&target_url)
            .header("Content-Type", content_type)
            .body(content)
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Storage upload failed: {}", e)))?;

        if !resp.status().is_success() {
            return Err(AppError::Internal(format!(
                "Storage upload HTTP error: status {}",
                resp.status()
            )));
        }
        Ok(())
    }

    /// Conditionally uploads an object only if it does not already exist (`If-None-Match: *`).
    /// Prevents overwriting immutable objects such as audit checkpoints.
    pub async fn upload_if_absent(
        &self,
        key: &str,
        content: Vec<u8>,
        content_type: &str,
    ) -> Result<UploadIfAbsentOutcome, AppError> {
        if !self.configured() {
            return Err(AppError::ServiceUnavailable(
                "Object storage is not configured".to_string(),
            ));
        }
        let target_url = self.url_for(key);
        let resp = self
            .client
            .put(&target_url)
            .header("Content-Type", content_type)
            .header("If-None-Match", "*")
            .body(content)
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Storage upload failed: {}", e)))?;

        let status = resp.status();
        if status == ReqwestStatusCode::PRECONDITION_FAILED || status == ReqwestStatusCode::CONFLICT
        {
            return Ok(UploadIfAbsentOutcome::AlreadyExists);
        }
        if !status.is_success() {
            return Err(AppError::Internal(format!(
                "Storage upload HTTP error: status {}",
                status
            )));
        }
        Ok(UploadIfAbsentOutcome::Created)
    }

    pub async fn upload_file(
        &self,
        key: &str,
        file: std::fs::File,
        size: u64,
        content_type: &str,
    ) -> Result<(), AppError> {
        if !self.configured() {
            return Err(AppError::ServiceUnavailable(
                "Object storage is not configured".to_string(),
            ));
        }
        let stream = tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(file));
        let response = self
            .client
            .put(self.url_for(key))
            .timeout(Duration::from_secs(3600))
            .header("Content-Type", content_type)
            .header("Content-Length", size)
            .body(reqwest::Body::wrap_stream(stream))
            .send()
            .await
            .map_err(|error| {
                AppError::Internal(format!("Storage upload failed: {}", error.without_url()))
            })?;
        if !response.status().is_success() {
            return Err(AppError::Internal(format!(
                "Storage upload HTTP error: status {}",
                response.status()
            )));
        }
        Ok(())
    }

    pub async fn download_response(&self, key: &str) -> Result<reqwest::Response, AppError> {
        if !self.configured() {
            return Err(AppError::ServiceUnavailable(
                "Object storage is not configured".to_string(),
            ));
        }
        let target_url = self.url_for(key);
        let resp = self
            .client
            .get(&target_url)
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Storage download failed: {}", e)))?;

        if resp.status() == ReqwestStatusCode::NOT_FOUND {
            return Err(AppError::CustomNotFound(
                "File not found in storage".to_string(),
            ));
        }

        if !resp.status().is_success() {
            return Err(AppError::Internal(format!(
                "Storage download HTTP error: status {}",
                resp.status()
            )));
        }

        Ok(resp)
    }

    pub async fn download(&self, key: &str) -> Result<(Vec<u8>, String), AppError> {
        let resp = self.download_response(key).await?;

        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| {
                AppError::Internal(format!("Failed to read storage response bytes: {}", e))
            })?
            .to_vec();

        Ok((bytes, content_type))
    }

    pub async fn delete(&self, key: &str) -> Result<(), AppError> {
        if !self.configured() {
            return Ok(());
        }
        let target_url = self.url_for(key);
        let resp = self
            .client
            .delete(&target_url)
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Storage delete failed: {}", e)))?;

        let status = resp.status();
        if status.is_success() || status == ReqwestStatusCode::NOT_FOUND {
            Ok(())
        } else {
            Err(AppError::Internal(format!(
                "Storage delete HTTP error: status {}",
                status
            )))
        }
    }
}

pub fn detect_raster_image_mime(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("image/png", "png"))
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image/jpeg", "jpg"))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(("image/gif", "gif"))
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else {
        None
    }
}

pub fn object_key(org_id: i64, kind: &str, reference: &str, suffix: &str) -> String {
    let clean_suffix: String = suffix
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let clean_suffix = if clean_suffix.is_empty() {
        "bin"
    } else {
        &clean_suffix
    };

    let clean_kind: String = kind
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed_kind = clean_kind.trim_matches('_');
    let final_kind = if trimmed_kind.is_empty() {
        "files"
    } else {
        trimmed_kind
    };

    let clean_ref: String = reference
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed_ref = clean_ref.trim_matches('_');
    let final_ref = if trimmed_ref.is_empty() {
        "document"
    } else {
        trimmed_ref
    };

    let mut bytes = [0u8; 6];
    rand::thread_rng().fill_bytes(&mut bytes);
    let hex_token: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();

    format!(
        "{}/{}/{}_{}.{}",
        org_id, final_kind, final_ref, hex_token, clean_suffix
    )
}

pub async fn delete_replaced_object(
    storage: &ObjectStorage,
    old_key: Option<&str>,
    keep: Option<&str>,
) {
    if let Some(old) = old_key {
        if !old.is_empty() && Some(old) != keep && storage.configured() {
            let _ = storage.delete(old).await;
        }
    }
}
