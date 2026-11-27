use crate::{auth::OrgContext, db::row_to_json, error::AppError};
use libsql::{Connection, Value as LibsqlValue};
use serde_json::Value;

/// Checks whether a feature flag inside `orgs.meta_json.features` is enabled.
pub async fn org_has_feature(
    db: &Connection,
    org_id: i64,
    feature_name: &str,
) -> Result<bool, AppError> {
    let mut rows = db
        .query(
            "SELECT meta_json FROM orgs WHERE id = ?1",
            [LibsqlValue::Integer(org_id)],
        )
        .await?;
    let Some(row) = rows.next().await? else {
        return Err(AppError::NotFound);
    };
    let obj = row_to_json(&row)?;
    let meta = match obj.get("meta_json") {
        Some(Value::Object(m)) => Some(m.clone()),
        Some(Value::String(s)) => serde_json::from_str::<Value>(s)
            .ok()
            .and_then(|v| v.as_object().cloned()),
        _ => None,
    };
    Ok(meta
        .and_then(|m| m.get("features").cloned())
        .and_then(|f| f.as_object().cloned())
        .and_then(|f| f.get(feature_name).and_then(|v| v.as_bool()))
        .unwrap_or(false))
}

impl OrgContext {
    pub async fn has_feature(&self, db: &Connection, feature_name: &str) -> bool {
        org_has_feature(db, self.org_id, feature_name)
            .await
            .unwrap_or(false)
    }

    pub async fn require_feature(
        &self,
        db: &Connection,
        feature_name: &str,
    ) -> Result<(), AppError> {
        if org_has_feature(db, self.org_id, feature_name).await? {
            Ok(())
        } else {
            Err(AppError::ModuleNotEnabled(feature_name.to_string()))
        }
    }

    pub async fn require_capability(
        &self,
        db: &Connection,
        all_modules: &[&str],
        any_modules: &[&str],
        features: &[&str],
    ) -> Result<(), AppError> {
        if !all_modules.is_empty() {
            self.require_modules(db, all_modules).await?;
        }
        if !any_modules.is_empty() {
            self.require_any_module(db, any_modules).await?;
        }
        for feature in features {
            self.require_feature(db, feature).await?;
        }
        Ok(())
    }

    pub async fn require_invoice_payments(&self, db: &Connection) -> Result<(), AppError> {
        self.require_modules(db, &["invoices", "payments"]).await
    }

    pub async fn require_payment_applications(&self, db: &Connection) -> Result<(), AppError> {
        self.require_modules(db, &["payment_applications", "projects", "invoices"])
            .await
    }

    pub async fn require_timesheets(&self, db: &Connection) -> Result<(), AppError> {
        self.require_modules(db, &["timesheets", "employees"]).await
    }

    pub async fn require_payroll(&self, db: &Connection) -> Result<(), AppError> {
        self.require_modules(db, &["payroll", "employees"]).await
    }

    pub async fn require_progressive_billing(&self, db: &Connection) -> Result<(), AppError> {
        self.require_capability(db, &["projects", "invoices"], &[], &["milestone_billing"])
            .await
    }

    pub async fn require_customer_accounts(&self, db: &Connection) -> Result<(), AppError> {
        self.require_modules(db, &["customer_accounts", "clients"])
            .await
    }

    pub async fn require_sales_register(&self, db: &Connection) -> Result<(), AppError> {
        self.require_modules(db, &["sales", "customer_accounts", "clients"])
            .await
    }

    pub async fn require_sale_entry(&self, db: &Connection) -> Result<(), AppError> {
        self.require_capability(db, &["clients"], &["sales", "customer_accounts"], &[])
            .await
    }
}
