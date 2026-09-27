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
    oci_par_url: str = ""
    jwt_secret: str = "change-me-before-production"
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 15
    refresh_token_days: int = 30
    cors_origins: str = "http://localhost:3000,http://localhost:8080"
    firebase_project_id: str = ""
    max_attachment_bytes: int = 5 * 1024 * 1024
    axiom_token: str = ""
    axiom_dataset: str = "fastapi-logs"
    axiom_edge_url: str = ""


    @property
    def cors_origin_list(self) -> list[str]:
        return [value.strip() for value in self.cors_origins.split(",") if value.strip()]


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
