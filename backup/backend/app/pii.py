"""Application-layer encryption of employee PII (ARCHITECTURE.md §11).

National ID, passport number, date of birth and salary are sealed into one
Fernet token in ``employees.pii_enc``; the plaintext columns are blanked. Keys
come from ``PII_ENCRYPTION_KEY`` (comma separated: the first encrypts, every
one decrypts, which is how a key is rotated). With no key configured the
feature is off and values stay in their plain columns as before.
"""
from __future__ import annotations

import json
from typing import Any

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from .settings import Settings

PII_FIELDS = ("salary", "national_id", "passport_number", "date_of_birth")
BLANK: dict[str, Any] = {"salary": None, "national_id": "", "passport_number": "", "date_of_birth": None}


class PiiUnavailable(Exception):
    """The stored token cannot be decrypted with the configured keys."""


def _keys(raw: str) -> list[str]:
    return [part.strip() for part in (raw or "").split(",") if part.strip()]


def build_cipher(raw_keys: str) -> MultiFernet | None:
    keys = _keys(raw_keys)
    return MultiFernet([Fernet(k.encode()) for k in keys]) if keys else None


def generate_key() -> str:
    return Fernet.generate_key().decode()


class PiiVault:
    def __init__(self, settings: Settings) -> None:
        keys = _keys(settings.pii_encryption_key)
        self._cipher = build_cipher(settings.pii_encryption_key)
        self._primary = Fernet(keys[0].encode()) if keys else None
        self.masking = bool(settings.pii_masking)

    @property
    def enabled(self) -> bool:
        return self._cipher is not None

    def seal(self, values: dict[str, Any]) -> str:
        assert self._cipher is not None
        return self._cipher.encrypt(json.dumps({k: values.get(k) for k in PII_FIELDS}).encode()).decode()

    def open(self, token: str) -> dict[str, Any]:
        if self._cipher is None:
            raise PiiUnavailable("PII_ENCRYPTION_KEY is not configured")
        try:
            data = json.loads(self._cipher.decrypt(token.encode()))
        except InvalidToken as exc:
            raise PiiUnavailable("The stored PII cannot be decrypted with the configured key(s)") from exc
        return {k: data.get(k) for k in PII_FIELDS}

    def is_current(self, token: str) -> bool:
        """True when the token was sealed with the current (first) key, i.e. needs no re-encryption."""
        if self._primary is None:
            return False
        try:
            self._primary.decrypt(token.encode())
            return True
        except InvalidToken:
            return False


def mask_text(value: Any) -> str:
    text = str(value or "")
    return "" if not text else "•" * max(len(text) - 4, 4) + text[-4:]


def shape_employee(row: dict[str, Any], vault: PiiVault, *, reveal: bool = False) -> dict[str, Any]:
    """An employee row as the API returns it: ciphertext never leaves the server; PII is open, masked or flagged unavailable."""
    out = dict(row)
    token = out.pop("pii_enc", None)
    if token:
        try:
            out.update(vault.open(token))
        except PiiUnavailable:
            out.update(BLANK)
            out["pii_unavailable"] = True
            return out
    if vault.masking and not reveal:
        out["salary"] = None
        out["date_of_birth"] = None
        out["national_id"] = mask_text(out.get("national_id"))
        out["passport_number"] = mask_text(out.get("passport_number"))
        out["pii_masked"] = True
    return out


_VAULT = PiiVault(Settings(_env_file=None, pii_encryption_key=""))


def configure(settings: Settings) -> PiiVault:
    """Install the process-wide vault (called at startup; tests call it with their own settings)."""
    global _VAULT
    _VAULT = PiiVault(settings)
    return _VAULT


def vault() -> PiiVault:
    return _VAULT
