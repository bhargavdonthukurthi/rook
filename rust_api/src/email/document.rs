use libsql::{Connection, Value as DbValue};
use serde_json::{Value, json};

use super::{
    EmailTemplatePreviewPayload,
    renderer::{
        self, EmailBrand, EmailPurpose, EmailTemplateId, EmailTemplateOverrides,
        EmailTemplateVariables, RenderedEmail,
    },
};
use crate::{
    config::Config,
    db::{documents::currency_exponent, portal::EmailShareLink},
    error::AppError,
};

pub struct DocumentEmail {
    pub rendered: RenderedEmail,
    pub template_id: Option<i64>,
    pub template_version: Option<i64>,
    pub template_key: String,
    pub template_name: String,
    pub selection: String,
    pub editor_content: Value,
    pub sender: Value,
    pub attachments: Value,
}

fn string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn compatible_key(key: &str, kind: &str) -> bool {
    key == "generic_document"
        || match kind {
            "quote" => matches!(key, "quotation_issued" | "revised_quotation"),
            "invoice" => matches!(key, "invoice_issued" | "overdue_payment"),
            "credit_note" => key == "credit_note",
            "statement" => key == "customer_statement",
            _ => false,
        }
}

fn decimal_minor(minor: i64, currency: &str) -> String {
    let exponent = currency_exponent(Some(currency)).max(0) as u32;
    let scale = 10_i128.pow(exponent);
    let absolute = i128::from(minor).abs();
    if exponent == 0 {
        return minor.to_string();
    }
    format!(
        "{}{}.{:0width$}",
        if minor < 0 { "-" } else { "" },
        absolute / scale,
        absolute % scale,
        width = exponent as usize
    )
}

pub(super) fn validate_text(text: &str, purpose: &str) -> Result<(), AppError> {
    let mut tail = text;
    let mut refs = Vec::new();
    while let Some(start) = tail.find("{{") {
        tail = &tail[start + 2..];
        let end = tail.find("}}").ok_or_else(|| {
            AppError::UnprocessableEntity("Unclosed email template variable".into())
        })?;
        refs.push(tail[..end].trim().to_string());
        tail = &tail[end + 2..];
    }
    renderer::validate_variable_refs_for_purpose(&refs, purpose)
        .map_err(|detail| AppError::UnprocessableEntity(detail.into()))
}

/// Document context, content selection and rendering shared by preview and delivery.
/// Every selection is tenant-scoped; global system templates are explicitly allowed.
pub async fn render_document_email(
    conn: &Connection,
    config: &Config,
    org_id: i64,
    document: &Value,
    requested_key: &str,
    payload: &EmailTemplatePreviewPayload,
    link: Option<&EmailShareLink>,
) -> Result<DocumentEmail, AppError> {
    let kind = document.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind == "quote" && document.get("quote_pricing_valid").and_then(Value::as_i64) == Some(0) {
        return Err(AppError::UnprocessableEntity("Review the saved quotation pricing mode before sharing.".into()));
    }
    let is_debit_note = kind == "invoice" && document.get("debit_note_source_id").and_then(Value::as_i64).is_some();
    let requested_key = if is_debit_note && requested_key == "default" { "generic_document" } else { requested_key };
    if !matches!(kind, "quote" | "invoice" | "credit_note" | "statement")
        || document
            .get("archived_at")
            .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "This document is not available to email.".into(),
        ));
    }
    if kind == "quote"
        && (document
            .get("is_latest_revision")
            .is_some_and(|value| value == &json!(false) || value == &json!(0))
            || matches!(
                document.get("status").and_then(Value::as_str),
                Some("withdrawn" | "superseded")
            ))
    {
        return Err(AppError::Conflict(
            "Use the current quotation revision.".into(),
        ));
    }
    let purpose = if kind == "quote" {
        "quotation"
    } else {
        "billing"
    };
    let default_key = if kind == "quote" {
        if document
            .get("revision_number")
            .and_then(Value::as_i64)
            .unwrap_or(1)
            > 1
        {
            "revised_quotation"
        } else {
            "quotation_issued"
        }
    } else if kind == "invoice" {
        "invoice_issued"
    } else if kind == "statement" {
        "customer_statement"
    } else {
        "credit_note"
    };
    let mut key = if requested_key == "default" {
        default_key
    } else {
        requested_key
    }
    .to_string();
    let mut instance_id = None;
    let mut version = None;
    let mut name = key.replace('_', " ");
    let mut subject = None;
    let mut preheader = None;
    let mut message = None;
    let mut cta = None;
    let mut closing = None;
    let mut instance_lookup = false;
    let mut custom = false;
    let selection = if let Some(raw_id) = requested_key.strip_prefix("instance:") {
        let id = raw_id
            .parse::<i64>()
            .map_err(|_| AppError::UnprocessableEntity("Invalid template instance".into()))?;
        instance_lookup = true;
        ("i.id = ?", DbValue::Integer(id))
    } else if requested_key == "default" {
        (
            "i.id = (SELECT template_id FROM email_template_defaults WHERE org_id = ? AND purpose = i.purpose) AND i.purpose != 'general'",
            DbValue::Integer(org_id),
        )
    } else {
        if !compatible_key(requested_key, kind) {
            return Err(AppError::UnprocessableEntity(
                "This template is not compatible with the document.".into(),
            ));
        }
        (
            "i.system_template_key = ?",
            DbValue::Text(requested_key.into()),
        )
    };
    let sql = format!(
        "SELECT i.id, i.current_version_id, i.name, i.purpose, i.compatible_document_types_json, i.system_template_key, i.is_system, v.subject, v.preheader, v.message, v.cta_label, v.closing_content \
        FROM email_template_instances i JOIN email_template_versions v ON v.id = i.current_version_id AND v.template_id = i.id AND v.org_id = i.org_id \
        WHERE i.org_id IN (?, 0) AND i.status = 'active' AND {} AND i.purpose IN (?, 'general') \
        AND (i.compatible_document_types_json = '[]' OR EXISTS (SELECT 1 FROM json_each(i.compatible_document_types_json) WHERE value = '{kind}')) \
        ORDER BY CASE WHEN i.org_id = ? THEN 0 ELSE 1 END, i.id LIMIT 1",
        selection.0
    );
    let mut rows = conn
        .query(
            &sql,
            vec![
                DbValue::Integer(org_id),
                selection.1,
                DbValue::Text(purpose.into()),
                DbValue::Integer(org_id),
            ],
        )
        .await?;
    if let Some(row) = rows.next().await? {
        let types: Vec<String> = serde_json::from_str(&row.get::<String>(4)?).map_err(|_| {
            AppError::Conflict("Template document compatibility is invalid.".into())
        })?;
        if !types.is_empty() && !types.iter().any(|value| value == kind) {
            return Err(AppError::UnprocessableEntity(
                "This template is not compatible with the document.".into(),
            ));
        }
        instance_id = Some(row.get::<i64>(0)?);
        version = Some(row.get::<i64>(1)?);
        name = row.get::<String>(2)?;
        key = row
            .get::<Option<String>>(5)?
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "generic_document".into());
        let compatible = compatible_key(&key, kind);
        if !compatible {
            if requested_key != "default" {
                return Err(AppError::UnprocessableEntity(
                    "Choose a customer-facing document template.".into(),
                ));
            }
            key = default_key.into();
            instance_id = None;
            version = None;
            name = key.replace('_', " ");
        }
        if compatible && row.get::<i64>(6)? == 0 {
            custom = true;
            subject = Some(row.get::<String>(7)?);
            preheader = Some(row.get::<String>(8)?);
            message = Some(row.get::<String>(9)?);
            cta = Some(row.get::<String>(10)?);
            closing = Some(row.get::<String>(11)?);
        }
    } else if instance_lookup {
        return Err(AppError::ResourceNotFound);
    }
    while rows.next().await?.is_some() {}
    if payload.expected_template_version.is_some() && payload.expected_template_version != version {
        return Err(AppError::Conflict(
            "The email template changed. Reopen the email before sending.".into(),
        ));
    }
    // Global seeded text contains library examples; native defaults render real context.
    // A legacy tenant override remains a valid source when no custom instance supplied text.
    if subject.is_none() {
        let mut rows = conn.query("SELECT subject_template, preheader_template, message_template FROM email_templates WHERE org_id = ? AND scope_type = 'organization' AND template_key = ? LIMIT 1", [DbValue::Integer(org_id), DbValue::Text(key.clone())]).await?;
        if let Some(row) = rows.next().await? {
            subject = Some(row.get(0)?);
            preheader = Some(row.get(1)?);
            message = Some(row.get(2)?);
        }
        while rows.next().await?.is_some() {}
    }
    let (settings, org_name, org_email) = super::load_raw_email_settings(conn, org_id).await?;
    let email_purpose = if kind == "quote" {
        EmailPurpose::Quotation
    } else {
        EmailPurpose::Billing
    };
    let sender = super::resolved_sender_json(
        &settings,
        config,
        &org_name,
        org_email.as_deref(),
        email_purpose,
    )?;
    let mut org_rows = conn
        .query("SELECT currency FROM orgs WHERE id = ?", [org_id])
        .await?;
    let org_currency = if let Some(row) = org_rows.next().await? {
        row.get::<String>(0)?
    } else {
        return Err(AppError::ResourceNotFound);
    };
    while org_rows.next().await?.is_some() {}
    let currency = string(document, "currency").unwrap_or(org_currency);
    let metadata = match document.get("meta_json") {
        Some(Value::String(raw)) => serde_json::from_str(raw).unwrap_or(Value::Null),
        Some(value) => value.clone(),
        None => Value::Null,
    };
    let rates_only = kind == "quote"
        && metadata.get("quote_pricing_mode").and_then(Value::as_str) == Some("rates_only");
    let amount = if rates_only {
        None
    } else {
        document
            .get("total_minor")
            .and_then(Value::as_i64)
            .map(|minor| decimal_minor(minor, &currency))
    };
    let vars = EmailTemplateVariables {
        contact_name: string(document, "contact_name").or_else(|| string(document, "recipient")),
        organization_name: Some(org_name.clone()),
        product_name: Some("SoloHQ".into()),
        document_type: Some(if is_debit_note {
            "debit note".into()
        } else if kind == "statement" {
            "Customer statement".into()
        } else {
            kind.replace('_', " ")
        }),
        document_reference: string(document, "reference"),
        revision_number: document.get("revision_number").and_then(Value::as_i64),
        amount,
        currency: Some(currency),
        date: string(document, "issue_date"),
        due_date: if kind == "quote" {
            string(document, "quote_expires_at").or_else(|| string(document, "due_date"))
        } else {
            string(document, "due_date")
        },
        message: payload.message_template.clone(),
        action_url: link.and_then(|link| link.url.clone()),
        action_label: Some(
            if kind == "invoice" {
                "View invoice"
            } else if kind == "statement" {
                "View statement"
            } else {
                "Open document"
            }
            .into(),
        ),
        ..Default::default()
    };
    let subject = payload.subject_template.clone().or(subject);
    let preheader = payload.preheader_template.clone().or(preheader);
    let message = payload.message_template.clone().or(message);
    for text in [&subject, &preheader, &message, &cta, &closing]
        .into_iter()
        .flatten()
    {
        validate_text(text, purpose)?;
    }
    let template = EmailTemplateId::parse_key(&key).ok_or_else(|| {
        AppError::UnprocessableEntity("Unsupported document email template".into())
    })?;
    // Keep variables editable until the final render, including draft references and
    // links that do not exist yet. Do not permanently replace them with empty text.
    let editor_vars = EmailTemplateVariables {
        document_reference: vars
            .document_reference
            .clone()
            .or_else(|| Some("{{document_reference}}".into())),
        action_url: vars
            .action_url
            .clone()
            .or_else(|| Some("{{action_url}}".into())),
        ..vars.clone()
    };
    let editor_content = json!({
        "subject": subject.as_deref().map(|text| renderer::render_template_text(text, &editor_vars)).unwrap_or_else(|| renderer::text_subject(template, &editor_vars)),
        "preheader": preheader.as_deref().map(|text| renderer::render_template_text(text, &editor_vars)).unwrap_or_else(|| renderer::preheader(template, &editor_vars)),
        "message": message.as_deref().map(|text| renderer::render_template_text(text, &editor_vars)).unwrap_or_else(|| renderer::default_message(template, &editor_vars)),
    });
    let rendered = renderer::render_email_with_content(
        template,
        &vars,
        &EmailBrand {
            organization_name: org_name,
            from_name: sender["from_name"].as_str().unwrap_or("").into(),
            support_email: org_email,
            ..Default::default()
        },
        Some(&EmailTemplateOverrides {
            subject,
            preheader,
            message,
        }),
        cta.as_deref(),
        closing.as_deref(),
    );
    super::reject_header_injection(&rendered.subject, "Subject")?;
    super::reject_header_injection(&rendered.preheader, "Preheader")?;
    let attachments = if string(document, "storage_key").is_some() {
        json!([{"filename": format!("{}.pdf", string(document, "reference").unwrap_or_else(|| "document".into())), "reference_matches": crate::db::documents::pdf_matches_reference(document)}])
    } else {
        json!([])
    };
    let selection = if custom {
        format!("instance:{}", instance_id.unwrap_or_default())
    } else {
        key.clone()
    };
    Ok(DocumentEmail {
        rendered,
        template_id: instance_id,
        template_version: version,
        template_key: key,
        template_name: name,
        selection,
        editor_content,
        sender,
        attachments,
    })
}

pub fn statement_context(client: &Value) -> Value {
    json!({"kind": "statement", "reference": client.get("name"), "recipient": client.get("contact_name").and_then(Value::as_str).filter(|value| !value.trim().is_empty()).or_else(|| client.get("name").and_then(Value::as_str))})
}
