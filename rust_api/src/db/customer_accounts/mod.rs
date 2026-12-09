use chrono::{NaiveDate, Utc};
use libsql::{Connection, Value as LibsqlValue};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::db::{emit_event, retail_stock, row_to_json};
use crate::error::AppError;

pub const MAX_MINOR: i64 = 10_000_000_000_000;
pub const MAX_DAYS: i64 = 3650;

pub const ALLOWED_SALE_METHODS: &[&str] = &["cash", "upi", "card", "bank", "cheque", "other"];

pub const POS_META_KEYS: &[&str] = &[
    "bill_discount_value",
    "bill_discount_is_percent",
    "bill_discount_minor",
    "outlet",
    "salesperson",
    "vehicle",
    "payment_reference",
    "is_interstate",
];

mod adjustments;
mod context;
mod credit;
mod entries;
mod helpers;
mod import;
mod listing;
mod payloads;
mod payments;
mod sales;
mod statement;

pub use adjustments::*;
pub use context::*;
pub use credit::*;
pub use entries::*;
pub use helpers::*;
pub use import::*;
pub use listing::*;
pub use payloads::*;
pub use payments::*;
pub use sales::*;
pub use statement::*;
