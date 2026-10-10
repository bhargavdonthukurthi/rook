import os
import subprocess
import sys
from pathlib import Path

# Add scripts directory to path to import generate_env
sys.path.insert(0, str(Path(__file__).parent.parent.parent / "scripts"))

from generate_env import build_env_content, format_env_value, parse_env_content


def test_parse_env_content_basic():
    raw = """
    # Sample comment
    APP_NAME=Rook API
    ENVIRONMENT=development
    JWT_SECRET="quoted-secret-value"
    EMPTY_VAL=
    WITH_SPACES = spaced_val 
    """
    parsed = parse_env_content(raw)
    assert parsed["APP_NAME"] == "Rook API"
    assert parsed["ENVIRONMENT"] == "development"
    assert parsed["JWT_SECRET"] == "quoted-secret-value"
    assert parsed["EMPTY_VAL"] == ""
    assert parsed["WITH_SPACES"] == "spaced_val"
    assert "#" not in parsed


def test_format_env_value():
    assert format_env_value("KEY", "simple_val") == "KEY=simple_val"
    assert format_env_value("KEY", "val with spaces") == 'KEY="val with spaces"'
    assert format_env_value("KEY", "val#withhash") == 'KEY="val#withhash"'
    assert format_env_value("KEY", 'has"quotes') == 'KEY="has\\"quotes"'


def test_build_env_content_overrides_and_preservation():
    base = """
    TURSO_URL=libsql://example.turso.io
    TURSO_AUTH_TOKEN=base-token
    ENVIRONMENT=development
    JWT_SECRET=old-change-me
    CORS_ORIGINS=http://localhost:3000
    """
    overrides = {
        "ENVIRONMENT": "production",
        "JWT_SECRET": "new-32-byte-secure-secret-value",
        "AXIOM_TOKEN": "xapt-prod-token",
        "AXIOM_DATASET": "rook-prod-logs",
        "AXIOM_EDGE_URL": "https://eu-central-1.aws.edge.axiom.co",
        "FIREBASE_PROJECT_ID": "rook-prod",
        "CORS_ORIGINS": "https://nikithtechservice.com",
        "EMPTY_OVERRIDE": "",  # Should be ignored
    }

    result = build_env_content(base, overrides)
    parsed = parse_env_content(result)

    # Base values preserved
    assert parsed["TURSO_URL"] == "libsql://example.turso.io"
    assert parsed["TURSO_AUTH_TOKEN"] == "base-token"

    # Overridden values updated
    assert parsed["ENVIRONMENT"] == "production"
    assert parsed["JWT_SECRET"] == "new-32-byte-secure-secret-value"
    assert parsed["CORS_ORIGINS"] == "https://nikithtechservice.com"

    # Newly added discrete values present
    assert parsed["AXIOM_TOKEN"] == "xapt-prod-token"
    assert parsed["AXIOM_DATASET"] == "rook-prod-logs"
    assert parsed["AXIOM_EDGE_URL"] == "https://eu-central-1.aws.edge.axiom.co"
    assert parsed["FIREBASE_PROJECT_ID"] == "rook-prod"
    assert "EMPTY_OVERRIDE" not in parsed


def test_generate_env_cli(tmp_path):
    output_file = tmp_path / ".env.test"
    script_path = Path(__file__).parent.parent.parent / "scripts" / "generate_env.py"

    env = os.environ.copy()
    env["BACKEND_ENV"] = "TURSO_URL=libsql://cli-test.turso.io\nJWT_SECRET=old-secret"
    env["JWT_SECRET"] = "new-overridden-secret"
    env["ENVIRONMENT"] = "production"
    env["AXIOM_DATASET"] = "cli-logs"

    res = subprocess.run(
        [sys.executable, str(script_path), "--output", str(output_file)],
        env=env,
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0
    assert output_file.exists()

    content = output_file.read_text()
    parsed = parse_env_content(content)
    assert parsed["TURSO_URL"] == "libsql://cli-test.turso.io"
    assert parsed["JWT_SECRET"] == "new-overridden-secret"
    assert parsed["ENVIRONMENT"] == "production"
    assert parsed["AXIOM_DATASET"] == "cli-logs"
