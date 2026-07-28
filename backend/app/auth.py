from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

import bcrypt
import jwt
from fastapi import HTTPException, status

from .settings import Settings
from .turso import TursoPipelineClient


def utcnow() -> datetime:
    return datetime.now(UTC)


def iso(value: datetime) -> str:
    return value.isoformat()


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def make_access_token(settings: Settings, user_id: int) -> str:
    now = utcnow()
    return jwt.encode({"sub": str(user_id), "type": "access", "iat": now, "exp": now + timedelta(minutes=settings.access_token_minutes)}, settings.jwt_secret, algorithm=settings.jwt_algorithm)


async def issue_tokens(settings: Settings, db: TursoPipelineClient, user_id: int) -> dict[str, str | int]:
    refresh = secrets.token_urlsafe(48)
    session_id = secrets.token_urlsafe(18)
    expires = utcnow() + timedelta(days=settings.refresh_token_days)
    await db.execute(
        "INSERT INTO auth_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
        [session_id, user_id, hash_refresh_token(refresh), iso(expires)],
    )
    return {"access_token": make_access_token(settings, user_id), "refresh_token": refresh, "token_type": "bearer", "expires_in": settings.access_token_minutes * 60, "session_id": session_id}


async def authenticate_password(db: TursoPipelineClient, username: str, password: str) -> dict[str, Any] | None:
    user = await db.one("SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1", [username.strip()])
    if not user or user.get("status") != "active" or not user.get("password_hash"):
        return None
    try:
        valid = bcrypt.checkpw(password.encode("utf-8"), str(user["password_hash"]).encode("utf-8"))
    except ValueError:
        valid = False
    if not valid:
        return None
    await db.execute("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", [user["id"]])
    return user


def decode_access_token(settings: Settings, token: str) -> int:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        if payload.get("type") != "access":
            raise jwt.InvalidTokenError("Not an access token")
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired access token") from exc


async def rotate_refresh_token(settings: Settings, db: TursoPipelineClient, session_id: str, refresh_token: str) -> dict[str, str | int]:
    session = await db.one("SELECT * FROM auth_sessions WHERE id = ?", [session_id])
    if not session or session.get("revoked_at") or session.get("token_hash") != hash_refresh_token(refresh_token):
        raise HTTPException(status_code=401, detail="Invalid refresh token")
    expiry = datetime.fromisoformat(str(session["expires_at"]).replace("Z", "+00:00"))
    if expiry <= utcnow():
        await db.execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [session_id])
        raise HTTPException(status_code=401, detail="Refresh token expired")
    await db.execute("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE id = ?", [session_id])
    return await issue_tokens(settings, db, int(session["user_id"]))


def send_otp_email(settings: Settings, recipient_email: str, otp_code: str) -> None:
    if not settings.smtp_host:
        print(f"[OTP MAIL LOG] Dev Mode OTP Code for {recipient_email}: {otp_code}")
        return
    import smtplib
    from email.message import EmailMessage

    msg = EmailMessage()
    msg["Subject"] = f"{otp_code} is your Rook Workspace Verification Code"
    msg["From"] = settings.smtp_from_email or settings.smtp_user or "noreply@nikithtechservice.com"
    msg["To"] = recipient_email
    msg.set_content(
        f"Your verification code for Rook is: {otp_code}\n\nThis code will expire in 5 minutes."
    )
    msg.add_alternative(
        f"""\
        <html>
          <body style="font-family: Arial, sans-serif; background-color: #0f172a; color: #f8fafc; padding: 40px 20px;">
            <div style="max-width: 480px; margin: 0 auto; background-color: #1e293b; border-radius: 12px; padding: 32px; border: 1px solid #334155;">
              <h2 style="color: #38bdf8; margin-top: 0;">Rook Workspace</h2>
              <p style="font-size: 15px; color: #94a3b8;">Use the verification code below to sign in to your workspace:</p>
              <div style="background-color: #0f172a; border-radius: 8px; padding: 20px; text-align: center; margin: 24px 0; border: 1px solid #334155;">
                <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #38bdf8;">{otp_code}</span>
              </div>
              <p style="font-size: 13px; color: #64748b;">This code will expire in 5 minutes. If you did not request this, please ignore this email.</p>
            </div>
          </body>
        </html>
        """,
        subtype="html",
    )

    try:
        if settings.smtp_port == 465:
            with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port) as server:
                if settings.smtp_user and settings.smtp_password:
                    server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port) as server:
                server.starttls()
                if settings.smtp_user and settings.smtp_password:
                    server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
    except Exception as exc:
        print(f"[OTP MAIL ERROR] Failed to send email to {recipient_email}: {exc}")
        print(f"[OTP MAIL LOG FALLBACK] OTP Code: {otp_code}")


async def request_otp_code(db: TursoPipelineClient, settings: Settings, email: str) -> None:
    clean_email = email.strip().lower()
    otp_code = f"{secrets.randbelow(1000000):06d}"
    expires_at = utcnow() + timedelta(minutes=5)
    await db.execute(
        "INSERT INTO auth_otps (email, otp_code, expires_at) VALUES (?, ?, ?)",
        [clean_email, otp_code, iso(expires_at)],
    )
    send_otp_email(settings, clean_email, otp_code)


async def verify_otp_code(db: TursoPipelineClient, settings: Settings, email: str, otp_code: str) -> dict[str, Any]:
    clean_email = email.strip().lower()
    clean_otp = otp_code.strip()
    record = await db.one(
        "SELECT * FROM auth_otps WHERE email = ? COLLATE NOCASE AND otp_code = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1",
        [clean_email, clean_otp],
    )
    if not record:
        raise HTTPException(status_code=400, detail="Invalid verification code")

    expiry = datetime.fromisoformat(str(record["expires_at"]).replace("Z", "+00:00"))
    if expiry <= utcnow():
        raise HTTPException(status_code=400, detail="Verification code has expired")

    await db.execute("UPDATE auth_otps SET used_at = datetime('now') WHERE id = ?", [record["id"]])

    # Find existing user by email or username
    user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE LIMIT 1", [clean_email, clean_email])
    if not user:
        # Create user account automatically for verified OTP email
        name_part = clean_email.split("@")[0]
        base_username = "".join(c for c in name_part if c.isalnum() or c in "_-") or "user"
        dummy_pass = bcrypt.hashpw(secrets.token_bytes(32), bcrypt.gensalt()).decode("utf-8")
        await db.execute(
            "INSERT INTO users (username, email, display_name, password_hash, status) VALUES (?, ?, ?, ?, 'active')",
            [base_username, clean_email, name_part.capitalize(), dummy_pass],
        )
        user = await db.one("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1", [clean_email])

    if not user or user.get("status") != "active":
        raise HTTPException(status_code=403, detail="User account is inactive")

    await db.execute("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", [user["id"]])
    return user

