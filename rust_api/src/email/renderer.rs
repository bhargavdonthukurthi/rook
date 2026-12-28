use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmailPurpose {
    Quotation,
    Billing,
    AccountSecurity,
    Payroll,
    General,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmailTemplateId {
    QuotationIssued,
    RevisedQuotation,
    InvoiceIssued,
    CreditNote,
    CustomerStatement,
    OverduePayment,
    QuoteApprovalNotification,
    QuoteRejectionNotification,
    QuoteChangesNotification,
    PortalOtp,
    GenericDocument,
    NotificationDraft,
    ProviderTest,
}

impl EmailTemplateId {
    pub fn key(self) -> &'static str {
        match self {
            Self::QuotationIssued => "quotation_issued",
            Self::RevisedQuotation => "revised_quotation",
            Self::InvoiceIssued => "invoice_issued",
            Self::CreditNote => "credit_note",
            Self::CustomerStatement => "customer_statement",
            Self::OverduePayment => "overdue_payment",
            Self::QuoteApprovalNotification => "quote_approval_notification",
            Self::QuoteRejectionNotification => "quote_rejection_notification",
            Self::QuoteChangesNotification => "quote_changes_notification",
            Self::PortalOtp => "portal_otp",
            Self::GenericDocument => "generic_document",
            Self::NotificationDraft => "notification_draft",
            Self::ProviderTest => "provider_test",
        }
    }

    pub fn parse_key(value: &str) -> Option<Self> {
        match value {
            "quotation_issued" => Some(Self::QuotationIssued),
            "revised_quotation" => Some(Self::RevisedQuotation),
            "invoice_issued" => Some(Self::InvoiceIssued),
            "credit_note" => Some(Self::CreditNote),
            "customer_statement" => Some(Self::CustomerStatement),
            "overdue_payment" => Some(Self::OverduePayment),
            "quote_approval_notification" => Some(Self::QuoteApprovalNotification),
            "quote_rejection_notification" => Some(Self::QuoteRejectionNotification),
            "quote_changes_notification" => Some(Self::QuoteChangesNotification),
            "portal_otp" => Some(Self::PortalOtp),
            "generic_document" => Some(Self::GenericDocument),
            "notification_draft" => Some(Self::NotificationDraft),
            "provider_test" => Some(Self::ProviderTest),
            _ => None,
        }
    }

    pub fn purpose(self) -> EmailPurpose {
        match self {
            Self::QuotationIssued
            | Self::RevisedQuotation
            | Self::QuoteApprovalNotification
            | Self::QuoteRejectionNotification
            | Self::QuoteChangesNotification
            | Self::PortalOtp => EmailPurpose::Quotation,
            Self::InvoiceIssued
            | Self::CreditNote
            | Self::CustomerStatement
            | Self::OverduePayment => EmailPurpose::Billing,
            Self::ProviderTest | Self::GenericDocument | Self::NotificationDraft => {
                EmailPurpose::General
            }
        }
    }

    pub fn unavailable(self) -> bool {
        false
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EmailBrand {
    pub organization_name: String,
    pub from_name: String,
    pub support_email: Option<String>,
    pub website_url: Option<String>,
    pub logo_url: Option<String>,
    pub brand_color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EmailTemplateVariables {
    pub contact_name: Option<String>,
    pub organization_name: Option<String>,
    pub product_name: Option<String>,
    pub document_type: Option<String>,
    pub document_reference: Option<String>,
    pub revision_number: Option<i64>,
    pub amount: Option<String>,
    pub currency: Option<String>,
    pub date: Option<String>,
    pub due_date: Option<String>,
    pub reason: Option<String>,
    pub receipt_number: Option<String>,
    pub otp_code: Option<String>,
    pub expiry_description: Option<String>,
    pub message: Option<String>,
    pub action_url: Option<String>,
    pub action_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmailTemplateOverrides {
    pub subject: Option<String>,
    pub preheader: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderedEmail {
    pub template_id: EmailTemplateId,
    pub subject: String,
    pub preheader: String,
    pub text_body: String,
    pub html_body: String,
}

pub fn validate_variable_refs_for_purpose(
    refs: &[String],
    purpose: &str,
) -> Result<(), &'static str> {
    const QUOTATION: &[&str] = &[
        "contact_name",
        "organization_name",
        "product_name",
        "document_type",
        "document_reference",
        "revision_number",
        "amount",
        "currency",
        "date",
        "message",
        "action_url",
        "action_label",
    ];
    const BILLING: &[&str] = &[
        "contact_name",
        "organization_name",
        "product_name",
        "document_type",
        "document_reference",
        "amount",
        "currency",
        "date",
        "due_date",
        "message",
        "action_url",
        "action_label",
    ];
    const ACCOUNT_SECURITY: &[&str] = &[
        "contact_name",
        "organization_name",
        "product_name",
        "otp_code",
        "expiry_description",
        "message",
    ];
    const PAYROLL: &[&str] = &[
        "contact_name",
        "organization_name",
        "product_name",
        "amount",
        "currency",
        "date",
        "message",
    ];
    const GENERAL: &[&str] = &[
        "contact_name",
        "organization_name",
        "product_name",
        "document_type",
        "document_reference",
        "amount",
        "currency",
        "date",
        "message",
        "action_url",
        "action_label",
    ];
    let allowed = match purpose {
        "quotation" => QUOTATION,
        "billing" => BILLING,
        "account_security" => ACCOUNT_SECURITY,
        "payroll" => PAYROLL,
        "general" => GENERAL,
        _ => return Err("Unknown email template purpose"),
    };
    for reference in refs {
        if !allowed.contains(&reference.as_str()) {
            return Err("Variable is not compatible with this email purpose");
        }
    }
    Ok(())
}

pub fn validate_variable_refs(refs: &[String]) -> Result<(), &'static str> {
    const APPROVED: &[&str] = &[
        "contact_name",
        "organization_name",
        "product_name",
        "document_type",
        "document_reference",
        "revision_number",
        "amount",
        "currency",
        "date",
        "due_date",
        "reason",
        "receipt_number",
        "otp_code",
        "expiry_description",
        "message",
        "action_url",
        "action_label",
    ];
    for reference in refs {
        if !APPROVED.contains(&reference.as_str()) {
            return Err("Unknown or incompatible email template variable");
        }
    }
    Ok(())
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn safe_url(value: Option<&str>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.starts_with("https://") || trimmed.starts_with("http://127.0.0.1") {
            Some(trimmed.to_string())
        } else {
            None
        }
    })
}

fn clean_optional(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// Translates stored `documents.revision_number` (1 = Original, 2 = Rev 1, 3 = Rev 2)
/// at the presentation boundary. Never subtract twice.
pub fn format_quote_revision_short(stored: i64) -> String {
    if stored <= 1 {
        "Original".to_string()
    } else {
        format!("Rev {}", stored - 1)
    }
}

/// Long form: stored 1 = "Original", stored 2 = "Revision 1", stored 3 = "Revision 2".
pub fn format_quote_revision_long(stored: i64) -> String {
    if stored <= 1 {
        "Original".to_string()
    } else {
        format!("Revision {}", stored - 1)
    }
}

fn greeting(vars: &EmailTemplateVariables) -> String {
    clean_optional(vars.contact_name.as_deref()).unwrap_or_else(|| "Hello".to_string())
}

fn document_summary(vars: &EmailTemplateVariables) -> String {
    let mut parts = Vec::new();
    if let Some(reference) = clean_optional(vars.document_reference.as_deref()) {
        parts.push(format!(
            "{} {}",
            vars.document_type
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or("Document"),
            reference
        ));
    }
    if let Some(revision) = vars.revision_number {
        parts.push(format_quote_revision_long(revision));
    }
    if let (Some(amount), Some(currency)) = (
        clean_optional(vars.amount.as_deref()),
        clean_optional(vars.currency.as_deref()),
    ) {
        parts.push(format!("{amount} {currency}"));
    } else if let Some(amount) = clean_optional(vars.amount.as_deref()) {
        parts.push(amount);
    }
    if let Some(date) = clean_optional(vars.date.as_deref()) {
        parts.push(format!("Date: {date}"));
    }
    if let Some(due_date) = clean_optional(vars.due_date.as_deref()) {
        parts.push(format!("Due: {due_date}"));
    }
    parts.join(" | ")
}

pub(crate) fn text_subject(template: EmailTemplateId, vars: &EmailTemplateVariables) -> String {
    let reference = clean_optional(vars.document_reference.as_deref())
        .unwrap_or_else(|| "your document".to_string());
    match template {
        EmailTemplateId::QuotationIssued => format!("Quotation {reference} is ready"),
        EmailTemplateId::RevisedQuotation => {
            let revision = vars.revision_number.unwrap_or(1);
            format!(
                "Revised quotation {reference} - {}",
                format_quote_revision_long(revision)
            )
        }
        EmailTemplateId::InvoiceIssued => format!("Invoice {reference} is ready"),
        EmailTemplateId::CreditNote => format!("Credit note {reference}"),
        EmailTemplateId::CustomerStatement => format!("Customer statement for {reference}"),
        EmailTemplateId::OverduePayment => format!("Payment reminder: invoice {reference}"),
        EmailTemplateId::QuoteApprovalNotification => {
            format!("Quotation {reference} was approved")
        }
        EmailTemplateId::QuoteRejectionNotification => {
            format!("Quotation {reference} was rejected")
        }
        EmailTemplateId::QuoteChangesNotification => {
            format!("Changes requested for quotation {reference}")
        }
        EmailTemplateId::PortalOtp => "Your SoloHQ portal verification code".to_string(),
        EmailTemplateId::GenericDocument => format!("Document {reference}"),
        EmailTemplateId::NotificationDraft => "SoloHQ notification".to_string(),
        EmailTemplateId::ProviderTest => "SoloHQ email configuration test".to_string(),
    }
}

pub(crate) fn preheader(template: EmailTemplateId, _vars: &EmailTemplateVariables) -> String {
    match template {
        EmailTemplateId::QuotationIssued => "Review the quotation and respond securely.",
        EmailTemplateId::RevisedQuotation => "A revised quotation is ready for your review.",
        EmailTemplateId::InvoiceIssued => "View the invoice and payment details.",
        EmailTemplateId::CreditNote => "Review your credit note details.",
        EmailTemplateId::CustomerStatement => "Review your latest account statement.",
        EmailTemplateId::OverduePayment => "An invoice payment is overdue.",
        EmailTemplateId::QuoteApprovalNotification => "A customer has approved this quotation.",
        EmailTemplateId::QuoteRejectionNotification => "A customer has rejected this quotation.",
        EmailTemplateId::QuoteChangesNotification => {
            "A customer requested changes to this quotation."
        }
        EmailTemplateId::PortalOtp => "Use this code within 10 minutes.",
        EmailTemplateId::GenericDocument => "Review the attached or linked document.",
        EmailTemplateId::NotificationDraft => "A message from your SoloHQ workspace.",
        EmailTemplateId::ProviderTest => "Your outbound email provider is ready to send.",
    }
    .to_string()
}

pub(crate) fn default_message(template: EmailTemplateId, vars: &EmailTemplateVariables) -> String {
    let summary = document_summary(vars);
    let reference = clean_optional(vars.document_reference.as_deref())
        .map(|reference| format!(" {reference}"))
        .unwrap_or_default();
    match template {
        EmailTemplateId::QuotationIssued => format!(
            "Please review our quotation{reference}. Let us know if you have any questions."
        ),
        EmailTemplateId::RevisedQuotation => format!(
            "Please review our revised quotation{reference}. Let us know if you have any questions."
        ),
        EmailTemplateId::InvoiceIssued => {
            format!("Please review invoice{reference}. Thank you for your business.")
        }
        EmailTemplateId::CreditNote => {
            format!("Please review credit note{reference}. Let us know if you have any questions.")
        }
        EmailTemplateId::CustomerStatement => {
            "Your latest customer statement is ready for review.".to_string()
        }
        EmailTemplateId::OverduePayment => {
            if summary.is_empty() {
                "This invoice payment is overdue. Please arrange payment at your earliest convenience."
                    .to_string()
            } else {
                format!(
                    "{} is overdue. Please arrange payment at your earliest convenience.",
                    summary
                )
            }
        }
        EmailTemplateId::QuoteApprovalNotification => {
            format!(
                "{} was approved{}.",
                vars.document_reference
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .unwrap_or("The quotation"),
                vars.receipt_number
                    .as_deref()
                    .map(|r| format!(" with receipt {r}"))
                    .unwrap_or_default()
            )
        }
        EmailTemplateId::QuoteRejectionNotification => {
            format!(
                "{} was rejected.{}",
                vars.document_reference
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .unwrap_or("The quotation"),
                clean_optional(vars.reason.as_deref())
                    .map(|reason| format!(" Customer reason: {reason}"))
                    .unwrap_or_default()
            )
        }
        EmailTemplateId::QuoteChangesNotification => {
            format!(
                "{} has a change request.{}",
                vars.document_reference
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .unwrap_or("The quotation"),
                clean_optional(vars.reason.as_deref())
                    .map(|reason| format!(" Requested changes: {reason}"))
                    .unwrap_or_default()
            )
        }
        EmailTemplateId::PortalOtp => {
            format!(
                "Your verification code is {}. It expires in {}.",
                vars.otp_code.as_deref().unwrap_or(""),
                vars.expiry_description.as_deref().unwrap_or("10 minutes")
            )
        }
        EmailTemplateId::GenericDocument => {
            clean_optional(vars.message.as_deref()).unwrap_or_else(|| {
                "Please review the document attached or linked with this email.".to_string()
            })
        }
        EmailTemplateId::NotificationDraft => clean_optional(vars.message.as_deref())
            .unwrap_or_else(|| {
                "You have a new notification from your SoloHQ workspace.".to_string()
            }),
        EmailTemplateId::ProviderTest => {
            "This test confirms that SoloHQ can send email with the selected provider.".to_string()
        }
    }
}

pub fn render_email(
    template: EmailTemplateId,
    vars: &EmailTemplateVariables,
    brand: &EmailBrand,
    overrides: Option<&EmailTemplateOverrides>,
) -> RenderedEmail {
    render_email_with_content(template, vars, brand, overrides, None, None)
}

/// Single-pass substitution: values are never interpreted as further templates.
pub fn render_template_text(text: &str, vars: &EmailTemplateVariables) -> String {
    let values = serde_json::to_value(vars).unwrap_or_default();
    let mut remaining = text;
    let mut output = String::new();
    while let Some(start) = remaining.find("{{") {
        output.push_str(&remaining[..start]);
        let tail = &remaining[start + 2..];
        let Some(end) = tail.find("}}") else {
            output.push_str(&remaining[start..]);
            return output;
        };
        let key = tail[..end].trim();
        match values.get(key) {
            Some(serde_json::Value::String(value)) => output.push_str(value),
            Some(serde_json::Value::Number(value)) => output.push_str(&value.to_string()),
            Some(serde_json::Value::Null) => {}
            _ => output.push_str(&remaining[start..start + 2 + end + 2]),
        }
        remaining = &tail[end + 2..];
    }
    output.push_str(remaining);
    output
}

pub fn render_email_with_content(
    template: EmailTemplateId,
    vars: &EmailTemplateVariables,
    brand: &EmailBrand,
    overrides: Option<&EmailTemplateOverrides>,
    cta_label: Option<&str>,
    closing_content: Option<&str>,
) -> RenderedEmail {
    let default_subject = text_subject(template, vars);
    let default_preheader = preheader(template, vars);
    let default_message = default_message(template, vars);

    let subject = overrides
        .and_then(|o| clean_optional(o.subject.as_deref()))
        .unwrap_or(default_subject);
    let preheader = overrides
        .and_then(|o| clean_optional(o.preheader.as_deref()))
        .unwrap_or(default_preheader);
    let message = overrides
        .and_then(|o| clean_optional(o.message.as_deref()))
        .unwrap_or(default_message);

    let subject = render_template_text(&subject, vars);
    let preheader = render_template_text(&preheader, vars);
    let message = render_template_text(&message, vars);
    let closing = closing_content
        .map(|text| render_template_text(text, vars))
        .unwrap_or_default();
    let closing_html = if closing.trim().is_empty() {
        String::new()
    } else {
        format!(
            "<div style=\"margin-top:20px;font-size:14px;line-height:1.5\">{}</div>",
            escape_html(&closing).replace('\n', "<br>")
        )
    };
    let org_name = clean_optional(Some(&brand.organization_name))
        .or_else(|| clean_optional(Some(&brand.from_name)))
        .unwrap_or_else(|| "SoloHQ".to_string());
    let product_name =
        clean_optional(vars.product_name.as_deref()).unwrap_or_else(|| "SoloHQ".to_string());
    let name = greeting(vars);
    let safe_message = escape_html(&message).replace('\n', "<br>");
    let safe_org = escape_html(&org_name);
    let safe_product = escape_html(&product_name);
    let action_url = safe_url(vars.action_url.as_deref());
    let action_label = clean_optional(cta_label)
        .or_else(|| clean_optional(vars.action_label.as_deref()))
        .map(|text| render_template_text(&text, vars))
        .unwrap_or_else(|| "Open document".to_string());

    let summary = clean_optional(Some(document_summary(vars).as_str()));
    let summary_html = summary
        .map(|text| {
            format!(
                "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"margin:16px 0;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px\"><tr><td style=\"padding:12px 16px;color:#334155;font-size:14px\">{}</td></tr></table>",
                escape_html(&text)
            )
        })
        .unwrap_or_default();

    let otp_html = if template == EmailTemplateId::PortalOtp {
        let code = escape_html(vars.otp_code.as_deref().unwrap_or(""));
        format!(
            "<div style=\"margin:24px 0;text-align:center\"><div style=\"display:inline-block;padding:16px 24px;border:1px solid #CBD5E1;border-radius:8px;font-size:32px;line-height:1;font-weight:700;letter-spacing:8px;color:#0F172A\">{code}</div></div>"
        )
    } else {
        String::new()
    };

    let action_html = action_url
        .as_ref()
        .map(|url| {
            format!(
                "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" style=\"margin-top:24px\"><tr><td style=\"background:#0F3284;border-radius:6px\"><a href=\"{}\" style=\"display:inline-block;padding:12px 20px;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:700\">{}</a></td></tr></table>",
                escape_html(url),
                escape_html(&action_label)
            )
        })
        .unwrap_or_default();

    let support = clean_optional(brand.support_email.as_deref())
        .map(|email| format!(" | {}", escape_html(&email)))
        .unwrap_or_default();
    let website = safe_url(brand.website_url.as_deref())
        .map(|url| {
            format!(
                " | <a href=\"{}\" style=\"color:#64748B\">Website</a>",
                escape_html(&url)
            )
        })
        .unwrap_or_default();

    let html_body = format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>{subject}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#F1F5F9;color:#0F172A;font-family:Arial,Helvetica,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">{preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:10px">
        <tr><td style="padding:24px">
          <div style="font-size:18px;font-weight:700;color:#0F172A;margin-bottom:20px">{safe_org}</div>
          <div style="font-size:16px;line-height:1.5;color:#0F172A">{safe_name},</div>
          <div style="margin-top:12px;font-size:15px;line-height:1.55;color:#334155">{safe_message}</div>
          {summary_html}
          {otp_html}
          {action_html}
          {closing_html}
          <div style="margin-top:32px;padding-top:16px;border-top:1px solid #E2E8F0;font-size:12px;line-height:1.5;color:#64748B">
            {safe_org}{support}{website}<br>
            Sent with {safe_product}.
          </div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>"#,
        subject = escape_html(&subject),
        preheader = escape_html(&preheader),
        safe_org = safe_org,
        safe_name = escape_html(&name),
        safe_message = safe_message,
        summary_html = summary_html,
        otp_html = otp_html,
        action_html = action_html,
        support = support,
        website = website,
        safe_product = safe_product,
    );

    let mut text_body = format!("{name},\n\n{message}");
    if let Some(summary) = clean_optional(Some(document_summary(vars).as_str())) {
        text_body.push_str(&format!("\n\n{summary}"));
    }
    if template == EmailTemplateId::PortalOtp
        && let Some(code) = clean_optional(vars.otp_code.as_deref())
    {
        text_body.push_str(&format!("\n\nVerification code: {code}"));
    }
    if let Some(url) = action_url {
        text_body.push_str(&format!("\n\n{action_label}: {url}"));
    }
    if !closing.trim().is_empty() {
        text_body.push_str(&format!("\n\n{closing}"));
    }
    text_body.push_str(&format!("\n\n{org_name} | Sent with {product_name}",));

    RenderedEmail {
        template_id: template,
        subject,
        preheader,
        text_body,
        html_body,
    }
}

pub fn system_template_defaults(template: EmailTemplateId) -> (String, String, String) {
    let vars = EmailTemplateVariables {
        contact_name: Some("Customer".to_string()),
        organization_name: Some("Example Business".to_string()),
        product_name: Some("SoloHQ".to_string()),
        document_type: Some("Document".to_string()),
        document_reference: Some("REF-001".to_string()),
        revision_number: Some(1),
        amount: Some("1,000.00".to_string()),
        currency: Some("AED".to_string()),
        date: Some("2026-12-18".to_string()),
        due_date: Some("2027-01-18".to_string()),
        reason: Some("The proposed schedule needs adjustment.".to_string()),
        receipt_number: Some("REC-001".to_string()),
        otp_code: Some("123456".to_string()),
        expiry_description: Some("10 minutes".to_string()),
        message: Some("Please review the document.".to_string()),
        action_url: Some("https://app.example.com".to_string()),
        action_label: Some("Open document".to_string()),
    };
    (
        text_subject(template, &vars),
        preheader(template, &vars),
        default_message(template, &vars),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brand() -> EmailBrand {
        EmailBrand {
            organization_name: "North & Co".to_string(),
            from_name: "North & Co".to_string(),
            support_email: Some("support@example.com".to_string()),
            website_url: Some("https://example.com".to_string()),
            logo_url: None,
            brand_color: None,
        }
    }

    #[test]
    fn escaping_and_optional_fields_are_safe() {
        let rendered = render_email(
            EmailTemplateId::GenericDocument,
            &EmailTemplateVariables {
                contact_name: Some("<b>Customer</b>".to_string()),
                organization_name: Some("North & Co".to_string()),
                message: Some("<script>alert(1)</script> & hello".to_string()),
                action_url: Some("javascript:alert(1)".to_string()),
                ..Default::default()
            },
            &brand(),
            None,
        );
        assert!(rendered.html_body.contains("&lt;b&gt;Customer&lt;/b&gt;"));
        assert!(rendered.html_body.contains("&lt;script&gt;"));
        assert!(!rendered.html_body.contains("javascript:"));
    }

    #[test]
    fn portal_otp_is_prominent_and_has_expiry_text() {
        let rendered = render_email(
            EmailTemplateId::PortalOtp,
            &EmailTemplateVariables {
                otp_code: Some("123456".to_string()),
                expiry_description: Some("10 minutes".to_string()),
                ..Default::default()
            },
            &brand(),
            None,
        );
        assert!(rendered.html_body.contains("123456"));
        assert!(rendered.html_body.contains("10 minutes"));
        assert!(rendered.text_body.contains("Verification code: 123456"));
    }

    #[test]
    fn template_keys_round_trip() {
        for template in [
            EmailTemplateId::QuotationIssued,
            EmailTemplateId::RevisedQuotation,
            EmailTemplateId::InvoiceIssued,
            EmailTemplateId::CreditNote,
            EmailTemplateId::CustomerStatement,
            EmailTemplateId::OverduePayment,
            EmailTemplateId::QuoteApprovalNotification,
            EmailTemplateId::QuoteRejectionNotification,
            EmailTemplateId::QuoteChangesNotification,
            EmailTemplateId::PortalOtp,
            EmailTemplateId::GenericDocument,
            EmailTemplateId::NotificationDraft,
            EmailTemplateId::ProviderTest,
        ] {
            assert_eq!(EmailTemplateId::parse_key(template.key()), Some(template));
        }
    }
}
