from __future__ import annotations

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration. Values must be supplied by the deployment."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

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
    zoho_client_id: str = ""
    zoho_client_secret: str = ""
    zoho_accounts_url: str = "https://accounts.zoho.com"
    zoho_redirect_uri: str = ""
    oauth_return_uris: str = ""
    max_attachment_bytes: int = 5 * 1024 * 1024
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""


    @property
    def cors_origin_list(self) -> list[str]:
        return [value.strip() for value in self.cors_origins.split(",") if value.strip()]

    @property
    def oauth_return_uri_list(self) -> list[str]:
        return [value.strip() for value in self.oauth_return_uris.split(",") if value.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
