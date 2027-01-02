use axum::extract::FromRequestParts;
use axum::http::header;
use axum::http::request::Parts;
use chrono::{Duration, Utc};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use libsql::Value as LibsqlValue;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::config::Config;
use crate::error::AppError;
use crate::state::AppState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlatformAdminRole {
    PlatformOwner,
    PlatformAdmin,
    FinanceAdmin,
    SupportAdmin,
    Auditor,
}

impl PlatformAdminRole {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "platform_owner" => Some(Self::PlatformOwner),
            "platform_admin" => Some(Self::PlatformAdmin),
            "finance_admin" => Some(Self::FinanceAdmin),
            "support_admin" => Some(Self::SupportAdmin),
            "auditor" => Some(Self::Auditor),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::PlatformOwner => "platform_owner",
            Self::PlatformAdmin => "platform_admin",
            Self::FinanceAdmin => "finance_admin",
            Self::SupportAdmin => "support_admin",
            Self::Auditor => "auditor",
        }
    }

    pub fn can_manage_admins(self) -> bool {
        matches!(self, Self::PlatformOwner)
    }

    pub fn can_manage_tenants(self) -> bool {
        matches!(
            self,
            Self::PlatformOwner | Self::PlatformAdmin | Self::SupportAdmin
        )
    }

    pub fn can_manage_billing(self) -> bool {
        matches!(
            self,
            Self::PlatformOwner | Self::PlatformAdmin | Self::FinanceAdmin
        )
    }
}

#[derive(Debug, Clone)]
pub struct PlatformAdminContext {
    pub admin_id: i64,
    pub user_id: i64,
    pub email: String,
    pub display_name: String,
    pub role: PlatformAdminRole,
    pub session_id: i64,
    pub mfa_verified: bool,
}

impl PlatformAdminContext {
    pub fn require_owner(&self) -> Result<(), AppError> {
        if self.role.can_manage_admins() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_tenant_write(&self) -> Result<(), AppError> {
        if self.role.can_manage_tenants() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }

    pub fn require_billing_write(&self) -> Result<(), AppError> {
        if self.role.can_manage_billing() {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }
}

/// Extractor for MFA enrollment / verification before `mfa_verified == true`.
#[derive(Debug, Clone)]
pub struct PendingMfaAdminContext(pub PlatformAdminContext);

#[derive(Debug, Serialize, Deserialize)]
struct AdminJwtClaims {
    sub: String,
    admin_id: i64,
    sid: i64,
    typ: String,
    iss: String,
    aud: String,
    exp: usize,
    iat: usize,
}

const ADMIN_TOKEN_TYPE: &str = "platform_admin";
const ADMIN_JWT_AUDIENCE: &str = "solohq-platform-admin";

pub fn hash_admin_token(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

pub fn issue_admin_jwt(
    config: &Config,
    user_id: i64,
    admin_id: i64,
    session_id: i64,
    ttl_minutes: i64,
) -> Result<String, AppError> {
    let now = Utc::now();
    let exp = (now + Duration::minutes(ttl_minutes)).timestamp() as usize;
    let claims = AdminJwtClaims {
        sub: user_id.to_string(),
        admin_id,
        sid: session_id,
        typ: ADMIN_TOKEN_TYPE.to_string(),
        iss: config.jwt_issuer.clone(),
        aud: ADMIN_JWT_AUDIENCE.to_string(),
        exp,
        iat: now.timestamp() as usize,
    };
    jsonwebtoken::encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(config.jwt_secret.as_bytes())
            .map_err(|e| AppError::Internal(format!("Invalid admin JWT key: {e}")))?,
    )
    .map_err(|e| AppError::Internal(format!("Failed to sign admin token: {e}")))
}

fn decode_admin_jwt(config: &Config, token: &str) -> Result<AdminJwtClaims, AppError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&[config.jwt_issuer.as_str()]);
    validation.set_audience(&[ADMIN_JWT_AUDIENCE]);
    let decoding_key = DecodingKey::from_secret(config.jwt_secret.as_bytes())
        .map_err(|e| AppError::Internal(format!("Invalid admin JWT decoding key: {e}")))?;
    let data = jsonwebtoken::decode::<AdminJwtClaims>(
        token,
        &decoding_key,
        &validation,
    )
    .map_err(|_| AppError::Unauthorized("Invalid or expired admin session".to_string()))?;
    if data.claims.typ != ADMIN_TOKEN_TYPE {
        return Err(AppError::Unauthorized(
            "Invalid admin token type".to_string(),
        ));
    }
    Ok(data.claims)
}

async fn authenticate_admin_parts(
    parts: &Parts,
    state: &AppState,
    require_mfa: bool,
) -> Result<PlatformAdminContext, AppError> {
    let auth_header = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let raw_token = auth_header
        .strip_prefix("Bearer ")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Admin authentication required".to_string()))?;

    let claims = decode_admin_jwt(&state.config, raw_token)?;
    let user_id: i64 = claims
        .sub
        .parse()
        .map_err(|_| AppError::Unauthorized("Invalid admin subject".to_string()))?;
    let token_hash = hash_admin_token(raw_token);

    let conn = state.conn()?;
    let mut rows = conn
        .query(
            "SELECT pa.id, pa.role, pa.status, pa.mfa_enabled,
                    u.email, u.display_name, u.status,
                    s.id, s.mfa_verified, s.expires_at, s.revoked_at
             FROM platform_admin_sessions s
             JOIN platform_admins pa ON pa.id = s.admin_id
             JOIN users u ON u.id = pa.user_id
             WHERE s.id = ?1 AND s.token_hash = ?2 AND pa.id = ?3 AND u.id = ?4
             LIMIT 1",
            [
                LibsqlValue::Integer(claims.sid),
                LibsqlValue::Text(token_hash),
                LibsqlValue::Integer(claims.admin_id),
                LibsqlValue::Integer(user_id),
            ],
        )
        .await?;

    let row = rows
        .next()
        .await?
        .ok_or_else(|| AppError::Unauthorized("Admin session not found".to_string()))?;

    let admin_id: i64 = row.get(0)?;
    let role_str: String = row.get(1)?;
    let admin_status: String = row.get(2)?;
    let _mfa_enabled: i64 = row.get(3)?;
    let email: String = row.get::<Option<String>>(4)?.unwrap_or_default();
    let display_name: String = row.get::<Option<String>>(5)?.unwrap_or_default();
    let user_status: String = row.get(6)?;
    let session_id: i64 = row.get(7)?;
    let mfa_verified_int: i64 = row.get(8)?;
    let expires_at: String = row.get(9)?;
    let revoked_at: Option<String> = row.get(10)?;

    if revoked_at.is_some() {
        return Err(AppError::Unauthorized(
            "Admin session has been revoked".to_string(),
        ));
    }
    let parsed_exp = chrono::DateTime::parse_from_rfc3339(&expires_at)
        .map_err(|_| AppError::Unauthorized("Invalid admin session expiry".to_string()))?;
    if parsed_exp.with_timezone(&Utc) <= Utc::now() {
        return Err(AppError::Unauthorized("Admin session expired".to_string()));
    }
    if admin_status != "active" || user_status != "active" {
        return Err(AppError::Forbidden);
    }

    let role = PlatformAdminRole::parse(&role_str).ok_or(AppError::Forbidden)?;
    let mfa_verified = mfa_verified_int == 1;
    if require_mfa && !mfa_verified {
        return Err(AppError::CustomForbidden(
            "MFA verification required".to_string(),
        ));
    }

    Ok(PlatformAdminContext {
        admin_id,
        user_id,
        email,
        display_name,
        role,
        session_id,
        mfa_verified,
    })
}

impl FromRequestParts<AppState> for PlatformAdminContext {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        authenticate_admin_parts(parts, state, true).await
    }
}

impl FromRequestParts<AppState> for PendingMfaAdminContext {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        authenticate_admin_parts(parts, state, false)
            .await
            .map(PendingMfaAdminContext)
    }
}

// ---------------------------------------------------------------------------
// Minimal RFC 6238 TOTP (HMAC-SHA1, 30s step, 6 digits, Base32)
// ---------------------------------------------------------------------------

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn generate_totp_secret_b32() -> String {
    use rand::RngCore;
    let mut raw = [0u8; 20];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    base32_encode(&raw)
}

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() * 8).div_ceil(5));
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    for &byte in data {
        buffer = (buffer << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((buffer >> bits) & 0x1F) as usize;
            out.push(BASE32_ALPHABET[idx] as char);
        }
    }
    if bits > 0 {
        let idx = ((buffer << (5 - bits)) & 0x1F) as usize;
        out.push(BASE32_ALPHABET[idx] as char);
    }
    out
}

pub fn base32_decode(input: &str) -> Option<Vec<u8>> {
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    let mut out = Vec::with_capacity((input.len() * 5) / 8);
    for ch in input.trim().bytes() {
        if ch == b'=' || ch == b' ' || ch == b'-' {
            continue;
        }
        let upper = ch.to_ascii_uppercase();
        let val = BASE32_ALPHABET.iter().position(|&b| b == upper)? as u32;
        buffer = (buffer << 5) | val;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha1(key: &[u8], msg: &[u8]) -> [u8; 20] {
    let mut k_pad = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha1_digest(key);
        k_pad[..20].copy_from_slice(&hashed);
    } else {
        k_pad[..key.len()].copy_from_slice(key);
    }
    let mut o_key_pad = [0u8; 64];
    let mut i_key_pad = [0u8; 64];
    for i in 0..64 {
        o_key_pad[i] = k_pad[i] ^ 0x5c;
        i_key_pad[i] = k_pad[i] ^ 0x36;
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&i_key_pad);
    inner.extend_from_slice(msg);
    let inner_hash = sha1_digest(&inner);

    let mut outer = Vec::with_capacity(64 + 20);
    outer.extend_from_slice(&o_key_pad);
    outer.extend_from_slice(&inner_hash);
    sha1_digest(&outer)
}

pub fn totp_code_at(secret_b32: &str, unix_secs: u64) -> Option<String> {
    let key = base32_decode(secret_b32)?;
    let counter = unix_secs / 30;
    let hash = hmac_sha1(&key, &counter.to_be_bytes());
    let offset = (hash[19] & 0x0f) as usize;
    let bin_code = (u32::from(hash[offset] & 0x7f) << 24)
        | (u32::from(hash[offset + 1]) << 16)
        | (u32::from(hash[offset + 2]) << 8)
        | u32::from(hash[offset + 3]);
    let otp = bin_code % 1_000_000;
    Some(format!("{otp:06}"))
}

pub fn verify_totp_code(secret_b32: &str, code: &str) -> bool {
    let clean = code.trim();
    if clean.len() != 6 || !clean.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let now = Utc::now().timestamp().max(0) as u64;
    for offset in [-30i64, 0, 30] {
        let ts = (now as i64 + offset).max(0) as u64;
        if let Some(expected) = totp_code_at(secret_b32, ts)
            && bool::from(expected.as_bytes().ct_eq(clean.as_bytes()))
        {
            return true;
        }
    }
    false
}

pub fn build_totp_otpauth_uri(email: &str, secret_b32: &str) -> String {
    let encoded_email = percent_encoding::utf8_percent_encode(
        email.trim(),
        percent_encoding::NON_ALPHANUMERIC,
    );
    format!(
        "otpauth://totp/Rook%20Admin:{encoded_email}?secret={secret_b32}&issuer=Rook%20Admin&digits=6&period=30"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6238_sha1_test_vector_matches() {
        // RFC 6238 ASCII seed "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
        let secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        // At t = 59s, 8-digit is 94287082, 6-digit is 287082
        assert_eq!(totp_code_at(secret, 59).as_deref(), Some("287082"));
    }
}
