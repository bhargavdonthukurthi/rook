use std::{
    collections::BTreeMap,
    env, fmt,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use reqwest::Client;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc::{self, error::TrySendError};
use tracing::{Event, Level, Subscriber, field::Field, field::Visit};
use tracing_subscriber::{
    EnvFilter,
    layer::{Context, Layer},
    prelude::*,
    registry::LookupSpan,
    util::SubscriberInitExt,
};

const AXIOM_QUEUE_CAPACITY: usize = 2048;
const AXIOM_BATCH_SIZE: usize = 100;
const AXIOM_FLUSH_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Clone)]
struct AxiomLayer {
    sender: mpsc::Sender<Value>,
    service: &'static str,
    environment: String,
    release: String,
}

#[derive(Default)]
struct SpanFields(BTreeMap<String, Value>);

#[derive(Default)]
struct SafeFields(BTreeMap<String, Value>);

impl SafeFields {
    fn record(&mut self, field: &Field, value: Value) {
        if is_exportable_field(field.name()) {
            self.0.insert(field.name().to_string(), value);
        }
    }
}

impl Visit for SafeFields {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        if is_exportable_field(field.name()) {
            self.record(field, Value::String(format!("{value:?}")));
        }
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        self.record(field, Value::String(value.to_string()));
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.record(field, Value::Bool(value));
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.record(field, json!(value));
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.record(field, json!(value));
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        if let Some(number) = serde_json::Number::from_f64(value) {
            self.record(field, Value::Number(number));
        }
    }
}

impl<S> Layer<S> for AxiomLayer
where
    S: Subscriber + for<'lookup> LookupSpan<'lookup>,
{
    fn on_new_span(
        &self,
        attrs: &tracing::span::Attributes<'_>,
        id: &tracing::span::Id,
        ctx: Context<'_, S>,
    ) {
        let mut fields = SafeFields::default();
        attrs.record(&mut fields);
        if let Some(span) = ctx.span(id) {
            span.extensions_mut().insert(SpanFields(fields.0));
        }
    }

    fn on_event(&self, event: &Event<'_>, ctx: Context<'_, S>) {
        if !matches!(
            *event.metadata().level(),
            Level::ERROR | Level::WARN | Level::INFO
        ) {
            return;
        }

        let mut fields = BTreeMap::new();
        if let Some(scope) = ctx.event_scope(event) {
            for span in scope.from_root() {
                if let Some(span_fields) = span.extensions().get::<SpanFields>() {
                    fields.extend(span_fields.0.clone());
                }
            }
        }
        let mut event_fields = SafeFields::default();
        event.record(&mut event_fields);
        fields.extend(event_fields.0);

        let record = json!({
            "time_unix_nano": SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos().to_string())
                .unwrap_or_else(|_| "0".to_string()),
            "service": self.service,
            "environment": self.environment,
            "release": self.release,
            "level": event.metadata().level().as_str(),
            "target": event.metadata().target(),
            "event": event.metadata().name(),
            "fields": Value::Object(Map::from_iter(fields)),
        });
        match self.sender.try_send(record) {
            Ok(()) | Err(TrySendError::Closed(_)) | Err(TrySendError::Full(_)) => {}
        }
    }
}

fn is_exportable_field(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    if matches!(
        name.as_str(),
        "message"
            | "error"
            | "data"
            | "payload"
            | "body"
            | "client_ip"
            | "ip_address"
            | "user_agent"
            | "authorization"
            | "cookie"
            | "set-cookie"
            | "refresh_token"
            | "session_id"
            | "token"
            | "request_body"
            | "response_body"
    ) {
        return false;
    }
    if [
        "password", "secret", "email", "phone", "address", "salary", "passport",
    ]
    .iter()
    .any(|part| name.contains(part))
    {
        return false;
    }
    !name.ends_with("_id") || name == "request_id"
}

struct AxiomConfig {
    endpoint: String,
    token: String,
    dataset: String,
}

impl AxiomConfig {
    fn from_env() -> Result<Option<Self>, &'static str> {
        let token = env::var("AXIOM_TOKEN")
            .unwrap_or_default()
            .trim()
            .to_string();
        let dataset = env::var("AXIOM_DATASET")
            .unwrap_or_default()
            .trim()
            .to_string();
        if token.trim().is_empty() && dataset.trim().is_empty() {
            return Ok(None);
        }
        if token.trim().is_empty() || dataset.trim().is_empty() {
            return Err("AXIOM_TOKEN and AXIOM_DATASET must both be configured");
        }
        if !dataset
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        {
            return Err("AXIOM_DATASET contains unsupported characters");
        }

        let edge = env::var("AXIOM_EDGE_URL")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "https://api.axiom.co".to_string());
        let parsed = reqwest::Url::parse(&edge).map_err(|_| "AXIOM_EDGE_URL is invalid")?;
        if parsed.scheme() != "https"
            || parsed.host_str().is_none()
            || parsed.path() != "/"
            || parsed.username() != ""
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err("AXIOM_EDGE_URL must be an HTTPS origin without credentials or query");
        }
        let endpoint = format!("{}/v1/logs", edge.trim_end_matches('/'));
        Ok(Some(Self {
            endpoint,
            token,
            dataset,
        }))
    }
}

pub fn init_logging(default_filter: &str, service: &'static str) {
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new(default_filter));
    let environment = env::var("ENVIRONMENT").unwrap_or_else(|_| "production".to_string());
    let release = env::var("APP_VERSION").unwrap_or_else(|_| "unknown".to_string());

    match AxiomConfig::from_env() {
        Ok(Some(config)) => {
            let (sender, receiver) = mpsc::channel(AXIOM_QUEUE_CAPACITY);
            tokio::spawn(forward_to_axiom(receiver, config));
            tracing_subscriber::registry()
                .with(filter)
                .with(tracing_subscriber::fmt::layer().json())
                .with(AxiomLayer {
                    sender,
                    service,
                    environment,
                    release,
                })
                .init();
            tracing::info!(service, "Axiom log export enabled");
        }
        Ok(None) => tracing_subscriber::registry()
            .with(filter)
            .with(tracing_subscriber::fmt::layer().json())
            .init(),
        Err(reason) => {
            eprintln!("Axiom log export disabled: {reason}");
            tracing_subscriber::registry()
                .with(filter)
                .with(tracing_subscriber::fmt::layer().json())
                .init();
        }
    }
}

async fn forward_to_axiom(mut receiver: mpsc::Receiver<Value>, config: AxiomConfig) {
    let client = match Client::builder().timeout(Duration::from_secs(5)).build() {
        Ok(client) => client,
        Err(_) => {
            eprintln!("Axiom log export disabled: HTTP client initialization failed");
            return;
        }
    };
    let mut interval = tokio::time::interval(AXIOM_FLUSH_INTERVAL);
    let mut last_warning: Option<Instant> = None;

    loop {
        interval.tick().await;
        let mut batch = Vec::with_capacity(AXIOM_BATCH_SIZE);
        while batch.len() < AXIOM_BATCH_SIZE {
            match receiver.try_recv() {
                Ok(record) => batch.push(record),
                Err(mpsc::error::TryRecvError::Empty | mpsc::error::TryRecvError::Disconnected) => {
                    break;
                }
            }
        }
        if batch.is_empty() {
            continue;
        }

        let payload = otlp_logs_payload(&batch);
        let result = client
            .post(&config.endpoint)
            .bearer_auth(&config.token)
            .header("X-Axiom-Dataset", &config.dataset)
            .header("Content-Type", "application/json")
            .body(payload.to_string())
            .send()
            .await;
        let failed = match result {
            Ok(response) => !response.status().is_success(),
            Err(_) => true,
        };
        if failed && last_warning.is_none_or(|last| last.elapsed() >= Duration::from_secs(60)) {
            eprintln!("Axiom log export failed; local JSON stdout logging remains active");
            last_warning = Some(Instant::now());
        }
    }
}

fn otlp_logs_payload(batch: &[Value]) -> Value {
    let first = batch.first();
    let service = first
        .and_then(|record| record.get("service"))
        .and_then(Value::as_str)
        .unwrap_or("rook");
    let environment = first
        .and_then(|record| record.get("environment"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let release = first
        .and_then(|record| record.get("release"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let resource_attributes = [
        ("service.name", Value::String(service.to_string())),
        (
            "deployment.environment.name",
            Value::String(environment.to_string()),
        ),
        ("service.version", Value::String(release.to_string())),
    ];
    let log_records: Vec<Value> = batch
        .iter()
        .map(|record| {
            let level = record
                .get("level")
                .and_then(Value::as_str)
                .unwrap_or("INFO");
            let fields = record
                .get("fields")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let mut attributes = Vec::with_capacity(fields.len() + 2);
            for (key, value) in fields {
                if let Some(value) = otlp_any_value(value) {
                    attributes.push(json!({ "key": key, "value": value }));
                }
            }
            if let Some(target) = record.get("target").and_then(Value::as_str) {
                attributes.push(json!({
                    "key": "code.namespace",
                    "value": { "stringValue": target }
                }));
            }
            if let Some(name) = record.get("event").and_then(Value::as_str) {
                attributes.push(json!({
                    "key": "log.event_name",
                    "value": { "stringValue": name }
                }));
            }
            json!({
                "timeUnixNano": record.get("time_unix_nano").cloned().unwrap_or(json!("0")),
                "severityText": level,
                "severityNumber": match level {
                    "ERROR" => 17,
                    "WARN" => 13,
                    _ => 9,
                },
                "body": { "stringValue": record.get("event").and_then(Value::as_str).unwrap_or("tracing event") },
                "attributes": attributes,
            })
        })
        .collect();

    json!({
        "resourceLogs": [{
            "resource": {
                "attributes": resource_attributes.map(|(key, value)| json!({
                    "key": key,
                    "value": otlp_any_value(value).unwrap_or(Value::Null),
                })),
            },
            "scopeLogs": [{
                "scope": { "name": "rook.tracing" },
                "logRecords": log_records,
            }],
        }],
    })
}

fn otlp_any_value(value: Value) -> Option<Value> {
    match value {
        Value::String(value) => Some(json!({ "stringValue": value })),
        Value::Bool(value) => Some(json!({ "boolValue": value })),
        Value::Number(value) => Some(json!({ "doubleValue": value })),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{is_exportable_field, otlp_logs_payload};
    use serde_json::json;

    #[test]
    fn axiom_export_omits_sensitive_fields_and_keeps_correlation_fields() {
        for field in [
            "message",
            "error",
            "client_ip",
            "authorization",
            "employee_email",
            "password_hash",
            "org_id",
            "user_id",
        ] {
            assert!(!is_exportable_field(field), "{field}");
        }
        assert!(is_exportable_field("request_id"));
        assert!(is_exportable_field("status"));
        assert!(is_exportable_field("duration"));
    }

    #[test]
    fn axiom_batch_uses_otlp_json_logs_with_service_and_request_correlation() {
        let payload = otlp_logs_payload(&[json!({
            "time_unix_nano": "1700000000000000000",
            "service": "rook-api",
            "environment": "staging",
            "release": "release-test",
            "level": "ERROR",
            "target": "rust_api::routes",
            "event": "event src/routes.rs:10",
            "fields": { "request_id": "a80e57f2-d2f7-4eaf-8913-24ae0179f67b", "status": 500 }
        })]);

        expect_value(
            &payload["resourceLogs"][0]["resource"]["attributes"][0]["value"]["stringValue"],
            "rook-api",
        );
        expect_value(
            &payload["resourceLogs"][0]["scopeLogs"][0]["logRecords"][0]["severityNumber"],
            17,
        );
        expect_value(
            &payload["resourceLogs"][0]["scopeLogs"][0]["logRecords"][0]["attributes"][0]["value"]
                ["stringValue"],
            "a80e57f2-d2f7-4eaf-8913-24ae0179f67b",
        );
    }

    fn expect_value(actual: &serde_json::Value, expected: impl serde::Serialize) {
        assert_eq!(actual, &json!(expected));
    }
}
