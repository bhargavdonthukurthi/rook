import pytest

from app.settings import Settings, ensure_safe_jwt_secret


def test_ensure_safe_jwt_secret_rejects_default_outside_development() -> None:
    settings = Settings(environment="production", jwt_secret="change-me-before-production")
    with pytest.raises(RuntimeError):
        ensure_safe_jwt_secret(settings)


def test_ensure_safe_jwt_secret_rejects_empty_outside_development() -> None:
    settings = Settings(environment="staging", jwt_secret="")
    with pytest.raises(RuntimeError):
        ensure_safe_jwt_secret(settings)


def test_ensure_safe_jwt_secret_allows_default_in_development() -> None:
    settings = Settings(environment="development", jwt_secret="change-me-before-production")
    ensure_safe_jwt_secret(settings)


def test_ensure_safe_jwt_secret_allows_real_secret_anywhere() -> None:
    settings = Settings(environment="production", jwt_secret="a-real-random-secret")
    ensure_safe_jwt_secret(settings)
