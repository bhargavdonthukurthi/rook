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
