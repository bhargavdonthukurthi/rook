"""Comprehensive sensitive credential and secret sanitizer.

Applies deterministic pattern-based masking for known token, key, and credential formats.
Note on Redaction Limitations:
Pattern matching targets structured credential formats and known environment variables.
Unstructured secrets or custom-entropy strings that do not match known signatures
cannot be guaranteed to be detected.
"""
import re

PATTERNS = [
    # Multiline Private Keys (RSA, EC, OPENSSH, etc.)
    (
        re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"),
        "[REDACTED_PRIVATE_KEY]",
    ),
    # OpenAI API Keys (Legacy and Project keys)
    (re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b"), "[REDACTED_OPENAI_KEY]"),
    # Gemini / Google Cloud API Keys (AIzaSy...)
    (re.compile(r"\bAIzaSy[A-Za-z0-9_-]{33}\b"), "[REDACTED_GEMINI_KEY]"),
    # Resend API Keys (re_...)
    (re.compile(r"\bre_[A-Za-z0-9_-]{20,}\b"), "[REDACTED_RESEND_KEY]"),
    # GitHub Tokens (Personal access tokens, OAuth tokens, Fine-grained PATs)
    (
        re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b"),
        "[REDACTED_GITHUB_TOKEN]",
    ),
    (
        re.compile(r"\bgithub_pat_[A-Za-z0-9_]{82}\b"),
        "[REDACTED_GITHUB_PAT]",
    ),
    # JWT Tokens (3-segment base64url separated by periods)
    (
        re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"),
        "[REDACTED_JWT]",
    ),
    # Authorization: Bearer <token>
    (
        re.compile(r"(?i)\b(Bearer\s+)[A-Za-z0-9._\-+=]{15,}\b"),
        r"\1[REDACTED_BEARER_TOKEN]",
    ),
    # Authorization: Basic <base64>
    (
        re.compile(r"(?i)\b(Basic\s+)[A-Za-z0-9+/=]{16,}\b"),
        r"\1[REDACTED_BASIC_AUTH]",
    ),
    # Database Connection URLs with Passwords (postgres, mysql, libsql, sqlite)
    (
        re.compile(r"((?:libsql|postgres|postgresql|mysql|sqlite)://[^:\s]+:)([^@\s]+)(@)"),
        r"\1[REDACTED_PASSWORD]\3",
    ),
    # Fernet Encrypted Strings (gAAAAA...)
    (
        re.compile(r"\bgAAAAA[A-Za-z0-9_-]{40,}\b"),
        "[REDACTED_FERNET_TOKEN]",
    ),
    # Sensitive URL Query Parameters (?token=..., &key=..., &password=...)
    (
        re.compile(r"(?i)([?&](?:token|key|api_key|secret|password|auth|access_token|turso_token)=)([^&\s'\"]+)"),
        r"\1[REDACTED_PARAM]",
    ),
    # Sensitive URL Path Tokens (/portal/<token>, /verify/<token>)
    (
        re.compile(r"(?i)(/(?:portal|verify|invites|reset-password)/)[A-Za-z0-9_-]{24,}"),
        r"\1[REDACTED_PATH_TOKEN]",
    ),
    # Environment Variable Declarations and JSON Key-Values
    (
        re.compile(
            r"(?i)\b(TURSO_AUTH_TOKEN|JWT_SECRET|PII_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY|"
            r"AXIOM_TOKEN|SSH_PRIVATE_KEY|FIREBASE_PRIVATE_KEY|SECRET|PASSWORD|AUTH_TOKEN|"
            r"POSTMARK_SERVER_TOKEN|EMAIL_WEBHOOK_SECRET|INGRESS_PROXY_SECRET)"
            r"(=|:\s*[\"']?)([^\s,;'\"\n]+)([\"']?)"
        ),
        r"\1\2[REDACTED]\4",
    ),
]


def sanitize_text(text: str) -> str:
    """Sanitizes text by masking known secret tokens, credentials, and keys."""
    if not text:
        return ""
    sanitized = text
    for pattern, replacement in PATTERNS:
        sanitized = pattern.sub(replacement, sanitized)
    return sanitized
