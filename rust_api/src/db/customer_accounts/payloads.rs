use super::*;

#[derive(Debug, Clone)]
pub struct SaleIdempotencyRecord {
    pub principal: String,
    pub idem_key: String,
    pub path: String,
    pub request_hash: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountSaleLine {
    pub description: String,
    pub quantity: f64,
    pub unit_price_minor: i64,
    #[serde(default)]
    pub item_id: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
    #[serde(default)]
    pub sku: Option<String>,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub hsn_code: Option<String>,
    #[serde(default)]
    pub discount_value: Option<f64>,
    #[serde(default)]
    pub discount_is_percent: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SaleTender {
    pub method: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub payment_reference: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountSalePayload {
    pub entry_date: String,
    #[serde(default)]
    pub lines: Option<Vec<AccountSaleLine>>,
    #[serde(default)]
    pub amount_minor: Option<i64>,
    #[serde(default)]
    pub tax_rate: Option<f64>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub reference_no: Option<String>,
    #[serde(default)]
    pub paid_now_minor: Option<i64>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub override_credit_limit: bool,
    #[serde(default)]
    pub bill_discount_value: Option<f64>,
    #[serde(default)]
    pub bill_discount_is_percent: Option<bool>,
    #[serde(default)]
    pub outlet: Option<String>,
    #[serde(default)]
    pub salesperson: Option<String>,
    #[serde(default)]
    pub vehicle: Option<String>,
    #[serde(default)]
    pub payment_reference: Option<String>,
    #[serde(default)]
    pub is_interstate: Option<bool>,
    #[serde(default)]
    pub tenders: Option<Vec<SaleTender>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountPaymentPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    pub method: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub reference_no: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountReturnPayload {
    pub entry_date: String,
    #[serde(default)]
    pub lines: Option<Vec<AccountSaleLine>>,
    #[serde(default)]
    pub amount_minor: Option<i64>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub refund_now: bool,
    #[serde(default)]
    pub refund_method: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountOpeningPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountAdjustmentPayload {
    pub entry_date: String,
    pub direction: String, // DEBIT or CREDIT
    pub amount_minor: i64,
    pub note: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountRefundPayload {
    pub entry_date: String,
    pub amount_minor: i64,
    pub method: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub related_entry_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountVoidPayload {
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CreditTermsPayload {
    pub credit_days: Option<Option<i64>>,
    pub credit_limit_minor: Option<Option<i64>>,
}
