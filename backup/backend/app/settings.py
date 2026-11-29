from __future__ import annotations

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration. Values must be supplied by the deployment."""

    model_config = SettingsConfigDict(env_file=(".env", "backend/.env"), env_file_encoding="utf-8", extra="ignore")

    app_name: str = "Rook API"
    environment: str = "development"
    api_prefix: str = "/api/v1"
    turso_url: str = ""
    turso_auth_token: str = ""
    # Off until verified against a real Turso database with
    # `python scripts/verify_turso_transactions.py`; then set TURSO_TRANSACTIONAL_BATCHES=true.
    turso_transactional_batches: bool = False
    # "log": a request to a disabled / non-entitled module is only logged (module.access_denied_shadow).
    # Flip to "enforce" once the clients no longer call modules an org has switched off.
    module_enforcement: str = "log"
    # Requests per minute allowed for each API key (0 disables the limit).
    agent_rate_limit_per_minute: int = 120
    # Automation worker (python -m app.worker): how often it runs, how long its lease lasts, and what it watches for.
    worker_poll_seconds: int = 300
    worker_lease_seconds: int = 900
    overdue_reminder_days: str = "1,7,14"
    budget_alert_percents: str = "80,100"
    # Application-layer encryption of employee PII (national id, passport, date of birth, salary). One or more Fernet keys,
    # comma separated; the first encrypts, all decrypt (rotation). Empty = PII stays plaintext (not recommended outside development).
    pii_encryption_key: str = ""
    # When true, list/detail responses mask PII and only `GET .../employees/{id}/pii` (owner/admin) reveals it.
    # Leave off until the Flutter client reads that endpoint.
    pii_masking: bool = False
    # Organization offboarding: soft delete, then purge by the worker after this many days.
    org_deletion_grace_days: int = 30
    # Nightly logical backup of the whole database to object storage, encrypted with BACKUP_ENCRYPTION_KEY (a Fernet key).
    backup_encryption_key: str = ""
    backup_interval_hours: int = 24
    backup_retention_days: int = 30
    # API docs are served only in development unless this is set explicitly ("true"/"false").
    enable_api_docs: bool | None = None
    oci_par_url: str = ""
    jwt_secret: str = "change-me-before-production"
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 15
    refresh_token_days: int = 30
    cors_origins: str = (
        "https://nikithtechservice.com,"
        "https://www.nikithtechservice.com,"
        "https://rook-web.pages.dev,"
        "http://localhost:3000,"
        "http://localhost:8080"
    )
    firebase_project_id: str = ""
    max_attachment_bytes: int = 5 * 1024 * 1024
    axiom_token: str = ""
    axiom_dataset: str = "fastapi-logs"
    axiom_edge_url: str = ""


    @property
    def overdue_days_list(self) -> list[int]:
        return _int_list(self.overdue_reminder_days)

    @property
    def budget_percent_list(self) -> list[int]:
        return _int_list(self.budget_alert_percents)

    @property
    def cors_origin_list(self) -> list[str]:
        return [value.strip() for value in self.cors_origins.split(",") if value.strip()]


def _int_list(raw: str) -> list[int]:
    values: set[int] = set()
    for part in raw.split(","):
        part = part.strip()
        if part.isdigit() and int(part) > 0:
            values.add(int(part))
    return sorted(values)


def ensure_safe_jwt_secret(settings: Settings) -> None:
    env = settings.environment.strip().lower()
    is_insecure = not settings.jwt_secret or settings.jwt_secret == "change-me-before-production" or len(settings.jwt_secret) < 16
    if env != "development" and is_insecure:
        raise RuntimeError(
            f"In environment '{settings.environment}', JWT_SECRET must be set to a strong random value (at least 16 characters). "
            "Please set a secure JWT_SECRET in your environment or backend/.env file."
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
