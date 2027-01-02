use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::AppError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayProvider {
    Stripe,
    Razorpay,
}

impl GatewayProvider {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "stripe" => Some(Self::Stripe),
            "razorpay" => Some(Self::Razorpay),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stripe => "stripe",
            Self::Razorpay => "razorpay",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct GatewayCheckoutSession {
    pub provider: GatewayProvider,
    pub session_id: String,
    pub checkout_url: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NormalizedWebhookEvent {
    pub provider_event_id: String,
    pub event_type: String,
    pub external_reference: Option<String>,
    pub org_id: Option<i64>,
    pub invoice_id: Option<i64>,
    pub amount_minor: Option<i64>,
    pub currency: Option<String>,
    pub raw_payload: Value,
}

/// Provider-independent payment gateway abstraction for Phase 6 (Stripe / Razorpay).
#[async_trait]
pub trait PaymentGateway: Send + Sync {
    fn provider(&self) -> GatewayProvider;

    async fn create_checkout_session(
        &self,
        org_id: i64,
        invoice_id: i64,
        amount_minor: i64,
        currency: &str,
        return_url: &str,
    ) -> Result<GatewayCheckoutSession, AppError>;

    fn verify_and_parse_webhook(
        &self,
        signature_header: &str,
        raw_body: &[u8],
    ) -> Result<NormalizedWebhookEvent, AppError>;
}

pub fn hmac_sha256_hex(secret: &[u8], message: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if secret.len() > BLOCK_SIZE {
        let digest = Sha256::digest(secret);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }

    let mut o_key_pad = [0x5cu8; BLOCK_SIZE];
    let mut i_key_pad = [0x36u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        o_key_pad[i] ^= key_block[i];
        i_key_pad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(i_key_pad);
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(o_key_pad);
    outer.update(inner_hash);
    let final_hash = outer.finalize();

    let mut out = String::with_capacity(final_hash.len() * 2);
    for b in final_hash {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub fn constant_time_eq_str(a: &str, b: &str) -> bool {
    use subtle::ConstantTimeEq;
    if a.len() != b.len() {
        return false;
    }
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

pub struct StripeGateway {
    pub secret_key: Option<String>,
    pub webhook_secret: Option<String>,
}

impl StripeGateway {
    pub fn from_env() -> Self {
        Self {
            secret_key: std::env::var("STRIPE_SECRET_KEY")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            webhook_secret: std::env::var("STRIPE_WEBHOOK_SECRET")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        }
    }
}

#[async_trait]
impl PaymentGateway for StripeGateway {
    fn provider(&self) -> GatewayProvider {
        GatewayProvider::Stripe
    }

    async fn create_checkout_session(
        &self,
        org_id: i64,
        invoice_id: i64,
        amount_minor: i64,
        currency: &str,
        return_url: &str,
    ) -> Result<GatewayCheckoutSession, AppError> {
        let key = self.secret_key.as_deref().ok_or_else(|| {
            AppError::BadRequest("Stripe is not configured (STRIPE_SECRET_KEY missing)".to_string())
        })?;
        let client = reqwest::Client::new();
        let amount_str = amount_minor.to_string();
        let org_str = org_id.to_string();
        let inv_str = invoice_id.to_string();
        let currency_lower = currency.to_ascii_lowercase();
        let form = [
            ("mode", "payment"),
            ("success_url", return_url),
            ("cancel_url", return_url),
            ("line_items[0][price_data][currency]", currency_lower.as_str()),
            ("line_items[0][price_data][unit_amount]", amount_str.as_str()),
            ("line_items[0][price_data][product_data][name]", "Rook Subscription Invoice"),
            ("line_items[0][quantity]", "1"),
            ("metadata[org_id]", org_str.as_str()),
            ("metadata[invoice_id]", inv_str.as_str()),
        ];
        let resp = client
            .post("https://api.stripe.com/v1/checkout/sessions")
            .bearer_auth(key)
            .form(&form)
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Stripe request failed: {e}")))?;
        let status = resp.status();
        let body_text = resp
            .text()
            .await
            .map_err(|e| AppError::Internal(format!("Stripe response read failed: {e}")))?;
        if !status.is_success() {
            return Err(AppError::BadRequest(format!("Stripe error: {body_text}")));
        }
        let json: Value = serde_json::from_str(&body_text)
            .map_err(|e| AppError::Internal(format!("Stripe JSON parse failed: {e}")))?;
        Ok(GatewayCheckoutSession {
            provider: GatewayProvider::Stripe,
            session_id: json
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            checkout_url: json
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        })
    }

    fn verify_and_parse_webhook(
        &self,
        signature_header: &str,
        raw_body: &[u8],
    ) -> Result<NormalizedWebhookEvent, AppError> {
        if let Some(secret) = self.webhook_secret.as_deref() {
            let mut timestamp: Option<&str> = None;
            let mut v1_sigs: Vec<&str> = Vec::new();
            for part in signature_header.split(',') {
                let mut kv = part.trim().splitn(2, '=');
                match (kv.next(), kv.next()) {
                    (Some("t"), Some(val)) => timestamp = Some(val),
                    (Some("v1"), Some(val)) => v1_sigs.push(val),
                    _ => {}
                }
            }
            let ts = timestamp.ok_or_else(|| {
                AppError::Unauthorized("Missing Stripe-Signature timestamp".to_string())
            })?;
            let body_str = std::str::from_utf8(raw_body)
                .map_err(|_| AppError::BadRequest("Webhook body must be UTF-8".to_string()))?;
            let signed_payload = format!("{ts}.{body_str}");
            let expected = hmac_sha256_hex(secret.as_bytes(), signed_payload.as_bytes());
            if !v1_sigs.iter().any(|sig| constant_time_eq_str(sig, &expected)) {
                return Err(AppError::Unauthorized(
                    "Invalid Stripe webhook signature".to_string(),
                ));
            }
        }

        let payload: Value = serde_json::from_slice(raw_body)
            .map_err(|e| AppError::BadRequest(format!("Invalid Stripe webhook JSON: {e}")))?;
        let obj = payload
            .get("data")
            .and_then(|d| d.get("object"))
            .unwrap_or(&payload);
        let meta = obj.get("metadata").unwrap_or(&Value::Null);

        Ok(NormalizedWebhookEvent {
            provider_event_id: payload
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            event_type: payload
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string(),
            external_reference: obj
                .get("payment_intent")
                .or_else(|| obj.get("id"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            org_id: meta
                .get("org_id")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
            invoice_id: meta
                .get("invoice_id")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
            amount_minor: obj
                .get("amount_total")
                .or_else(|| obj.get("amount_received"))
                .and_then(|v| v.as_i64()),
            currency: obj
                .get("currency")
                .and_then(|v| v.as_str())
                .map(|s| s.to_ascii_uppercase()),
            raw_payload: payload,
        })
    }
}

pub struct RazorpayGateway {
    pub key_id: Option<String>,
    pub key_secret: Option<String>,
    pub webhook_secret: Option<String>,
}

impl RazorpayGateway {
    pub fn from_env() -> Self {
        Self {
            key_id: std::env::var("RAZORPAY_KEY_ID")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            key_secret: std::env::var("RAZORPAY_KEY_SECRET")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            webhook_secret: std::env::var("RAZORPAY_WEBHOOK_SECRET")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        }
    }
}

#[async_trait]
impl PaymentGateway for RazorpayGateway {
    fn provider(&self) -> GatewayProvider {
        GatewayProvider::Razorpay
    }

    async fn create_checkout_session(
        &self,
        org_id: i64,
        invoice_id: i64,
        amount_minor: i64,
        currency: &str,
        return_url: &str,
    ) -> Result<GatewayCheckoutSession, AppError> {
        let (Some(key_id), Some(key_secret)) = (self.key_id.as_deref(), self.key_secret.as_deref())
        else {
            return Err(AppError::BadRequest(
                "Razorpay is not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET missing)"
                    .to_string(),
            ));
        };
        let client = reqwest::Client::new();
        let body = serde_json::json!({
            "amount": amount_minor,
            "currency": currency.to_ascii_uppercase(),
            "description": format!("Rook Subscription Invoice #{invoice_id}"),
            "callback_url": return_url,
            "callback_method": "get",
            "notes": {
                "org_id": org_id.to_string(),
                "invoice_id": invoice_id.to_string(),
            }
        });
        let resp = client
            .post("https://api.razorpay.com/v1/payment_links")
            .basic_auth(key_id, Some(key_secret))
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Razorpay request failed: {e}")))?;
        let status = resp.status();
        let body_text = resp
            .text()
            .await
            .map_err(|e| AppError::Internal(format!("Razorpay response read failed: {e}")))?;
        if !status.is_success() {
            return Err(AppError::BadRequest(format!("Razorpay error: {body_text}")));
        }
        let json: Value = serde_json::from_str(&body_text)
            .map_err(|e| AppError::Internal(format!("Razorpay JSON parse failed: {e}")))?;
        Ok(GatewayCheckoutSession {
            provider: GatewayProvider::Razorpay,
            session_id: json
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            checkout_url: json
                .get("short_url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        })
    }

    fn verify_and_parse_webhook(
        &self,
        signature_header: &str,
        raw_body: &[u8],
    ) -> Result<NormalizedWebhookEvent, AppError> {
        if let Some(secret) = self.webhook_secret.as_deref() {
            let expected = hmac_sha256_hex(secret.as_bytes(), raw_body);
            if !constant_time_eq_str(signature_header.trim(), &expected) {
                return Err(AppError::Unauthorized(
                    "Invalid Razorpay webhook signature".to_string(),
                ));
            }
        }

        let payload: Value = serde_json::from_slice(raw_body)
            .map_err(|e| AppError::BadRequest(format!("Invalid Razorpay webhook JSON: {e}")))?;
        let entity = payload
            .get("payload")
            .and_then(|p| p.get("payment"))
            .and_then(|p| p.get("entity"))
            .unwrap_or(&Value::Null);
        let notes = entity.get("notes").unwrap_or(&Value::Null);
        let event_id = payload
            .get("event_id")
            .or_else(|| entity.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        Ok(NormalizedWebhookEvent {
            provider_event_id: event_id,
            event_type: payload
                .get("event")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string(),
            external_reference: entity
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            org_id: notes
                .get("org_id")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
            invoice_id: notes
                .get("invoice_id")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<i64>().ok()).or_else(|| v.as_i64())),
            amount_minor: entity.get("amount").and_then(|v| v.as_i64()),
            currency: entity
                .get("currency")
                .and_then(|v| v.as_str())
                .map(|s| s.to_ascii_uppercase()),
            raw_payload: payload,
        })
    }
}

pub fn gateway_for_provider(provider: GatewayProvider) -> Box<dyn PaymentGateway> {
    match provider {
        GatewayProvider::Stripe => Box::new(StripeGateway::from_env()),
        GatewayProvider::Razorpay => Box::new(RazorpayGateway::from_env()),
    }
}
