use libsql::Value as LibsqlValue;
use rust_api::config::Config;
use rust_api::db;

/// Safe CLI break-glass / bootstrap tool for the platform_owner account.
/// Usage:
///   cargo run --bin platform_owner -- --email owner@example.com [--reset-mfa]
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let mut email: Option<String> = None;
    let mut reset_mfa = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--email" if i + 1 < args.len() => {
                email = Some(args[i + 1].trim().to_string());
                i += 2;
            }
            "--reset-mfa" => {
                reset_mfa = true;
                i += 1;
            }
            other => {
                eprintln!("Unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }

    let email = email.filter(|s| !s.is_empty()).ok_or(
        "Usage: platform_owner --email <user@example.com> [--reset-mfa]",
    )?;

    let config = Config::from_env();
    let database = db::init_db(&config).await?;
    let conn = database.connect()?;

    let mut rows = conn
        .query(
            "SELECT id, status FROM users WHERE LOWER(email) = LOWER(?1) LIMIT 1",
            [LibsqlValue::Text(email.clone())],
        )
        .await?;
    let row = rows
        .next()
        .await?
        .ok_or_else(|| format!("No user found with email {email}"))?;
    let user_id: i64 = row.get(0)?;
    let status: String = row.get(1)?;
    if status != "active" {
        conn.execute(
            "UPDATE users SET status = 'active', suspended_at = NULL, suspended_reason = NULL, updated_at = datetime('now') WHERE id = ?1",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
    }

    conn.execute(
        "INSERT INTO platform_admins (user_id, role, status, mfa_enabled, created_by_user_id)
         VALUES (?1, 'platform_owner', 'active', 0, ?1)
         ON CONFLICT(user_id) DO UPDATE SET
           role = 'platform_owner',
           status = 'active',
           updated_at = datetime('now')",
        [LibsqlValue::Integer(user_id)],
    )
    .await?;

    if reset_mfa {
        conn.execute(
            "UPDATE platform_admins SET mfa_enabled = 0, totp_secret_enc = NULL, updated_at = datetime('now') WHERE user_id = ?1",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
        conn.execute(
            "UPDATE platform_admin_sessions SET revoked_at = datetime('now')
             WHERE admin_id IN (SELECT id FROM platform_admins WHERE user_id = ?1) AND revoked_at IS NULL",
            [LibsqlValue::Integer(user_id)],
        )
        .await?;
        println!("Platform owner MFA reset and active admin sessions revoked for {email} (user_id={user_id}).");
    } else {
        println!("Platform owner ensured for {email} (user_id={user_id}).");
    }

    Ok(())
}
