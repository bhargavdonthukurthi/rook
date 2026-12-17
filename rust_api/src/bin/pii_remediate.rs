use std::io;

use rust_api::db::pii::{PiiVault, inventory_plaintext_employees, remediate_plaintext_employees};

struct CliArgs {
    apply: bool,
    batch_size: i64,
    max_batches: usize,
}

fn parse_args() -> Result<CliArgs, Box<dyn std::error::Error>> {
    let mut apply = false;
    let mut dry_run = false;
    let mut batch_size: i64 = 100;
    let mut max_batches: usize = 10_000;

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--apply" => apply = true,
            "--dry-run" => dry_run = true,
            "--batch-size" => {
                let val = args
                    .next()
                    .ok_or_else(|| io::Error::other("--batch-size requires a value"))?;
                let parsed: i64 = val
                    .parse()
                    .map_err(|_| io::Error::other("--batch-size must be a positive integer"))?;
                if !(1..=1000).contains(&parsed) {
                    return Err(io::Error::other("--batch-size must be between 1 and 1000").into());
                }
                batch_size = parsed;
            }
            "--max-batches" => {
                let val = args
                    .next()
                    .ok_or_else(|| io::Error::other("--max-batches requires a value"))?;
                let parsed: usize = val
                    .parse()
                    .map_err(|_| io::Error::other("--max-batches must be a positive integer"))?;
                if parsed == 0 {
                    return Err(io::Error::other("--max-batches must be >= 1").into());
                }
                max_batches = parsed;
            }
            "-h" | "--help" => {
                println!(
                    "Usage: pii_remediate [--dry-run | --apply] [--batch-size N] [--max-batches N]"
                );
                std::process::exit(0);
            }
            other => {
                return Err(io::Error::other(format!("Unknown argument: {other}")).into());
            }
        }
    }

    if apply && dry_run {
        return Err(io::Error::other("Cannot pass both --apply and --dry-run").into());
    }

    Ok(CliArgs {
        apply,
        batch_size,
        max_batches,
    })
}

async fn connect_db() -> Result<libsql::Connection, Box<dyn std::error::Error>> {
    let url =
        std::env::var("DATABASE_URL").map_err(|_| io::Error::other("DATABASE_URL is required"))?;
    let db = if let Some(path) = url.strip_prefix("file:") {
        if path.is_empty() {
            return Err(io::Error::other("DATABASE_URL file: path is empty").into());
        }
        libsql::Builder::new_local(path).build().await?
    } else if url.starts_with("libsql://") || url.starts_with("https://") {
        let token = std::env::var("DATABASE_AUTH_TOKEN")
            .map_err(|_| io::Error::other("DATABASE_AUTH_TOKEN is required for remote DB"))?;
        libsql::Builder::new_remote(url, token).build().await?
    } else {
        return Err(
            io::Error::other("DATABASE_URL must start with file:, libsql://, or https://").into(),
        );
    };
    Ok(db.connect()?)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = parse_args()?;
    let conn = connect_db().await?;

    let remaining_before = inventory_plaintext_employees(&conn).await?;
    if !cli.apply {
        println!("mode=dry-run remaining_plaintext_employees={remaining_before}");
        if remaining_before > 0 {
            return Err(io::Error::other(format!(
                "Plaintext PII remediation incomplete: {remaining_before} employee row(s) still contain plaintext PII. Re-run with --apply."
            ))
            .into());
        }
        return Ok(());
    }

    let raw_key = std::env::var("PII_ENCRYPTION_KEY")
        .map_err(|_| io::Error::other("PII_ENCRYPTION_KEY is required when --apply is used"))?;
    if raw_key.trim().is_empty() {
        return Err(io::Error::other("PII_ENCRYPTION_KEY must not be empty").into());
    }
    let vault = PiiVault::from_env();
    if !vault.is_enabled() {
        return Err(
            io::Error::other("PiiVault failed to initialize with PII_ENCRYPTION_KEY").into(),
        );
    }

    let mut total_remediated: usize = 0;
    for batch_idx in 0..cli.max_batches {
        let updated = remediate_plaintext_employees(&conn, &vault, cli.batch_size).await?;
        total_remediated += updated;
        if updated == 0 {
            break;
        }
        println!(
            "batch={} remediated_in_batch={} total_remediated={}",
            batch_idx + 1,
            updated,
            total_remediated
        );
    }

    let remaining_after = inventory_plaintext_employees(&conn).await?;
    println!(
        "mode=apply total_remediated={total_remediated} remaining_plaintext_employees={remaining_after}"
    );
    if remaining_after > 0 {
        return Err(io::Error::other(format!(
            "Plaintext PII remediation incomplete: {remaining_after} employee row(s) remain"
        ))
        .into());
    }

    Ok(())
}
