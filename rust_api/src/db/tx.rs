use crate::error::AppError;
use libsql::{Connection, Transaction, TransactionBehavior};
use rand::Rng;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

/// Returns true only for transient SQLite/libSQL lock or busy conflicts where
/// retrying the entire transaction closure on a fresh connection/transaction is safe.
pub fn is_retryable_db_conflict(err: &libsql::Error) -> bool {
    let msg = err.to_string().to_lowercase();
    if msg.contains("constraint")
        || msg.contains("unique")
        || msg.contains("foreign key")
        || msg.contains("syntax")
        || msg.contains("no such")
    {
        return false;
    }
    msg.contains("database is locked")
        || msg.contains("sqlite_busy")
        || msg.contains("database table is locked")
        || msg.contains("busy")
}

/// Runs an idempotent transactional closure using `TransactionBehavior::Immediate`,
/// opening a fresh transaction on each retryable `SQLITE_BUSY`/locked attempt with
/// bounded exponential backoff and jitter.
///
/// Never retries permanent constraint errors, network errors, or non-busy commit errors
/// where the commit outcome may be ambiguous.
pub async fn run_immediate_tx<F, T>(
    conn: &Connection,
    max_attempts: usize,
    mut op: F,
) -> Result<T, AppError>
where
    F: for<'a> FnMut(
        &'a Transaction,
    ) -> Pin<Box<dyn Future<Output = Result<T, AppError>> + Send + 'a>>,
{
    let attempts = max_attempts.max(1);
    for attempt in 1..=attempts {
        let tx = match conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .await
        {
            Ok(tx) => tx,
            Err(err) if attempt < attempts && is_retryable_db_conflict(&err) => {
                backoff_sleep(attempt).await;
                continue;
            }
            Err(err) => return Err(AppError::Database(err)),
        };

        let result = match op(&tx).await {
            Ok(val) => val,
            Err(AppError::Database(ref err))
                if attempt < attempts && is_retryable_db_conflict(err) =>
            {
                drop(tx);
                backoff_sleep(attempt).await;
                continue;
            }
            Err(err) => return Err(err),
        };

        match tx.commit().await {
            Ok(()) => return Ok(result),
            Err(err) if attempt < attempts && is_retryable_db_conflict(&err) => {
                backoff_sleep(attempt).await;
                continue;
            }
            Err(err) => return Err(AppError::Database(err)),
        }
    }

    Err(AppError::Conflict(
        "Database conflict persisted after bounded retries".to_string(),
    ))
}

async fn backoff_sleep(attempt: usize) {
    let exp = (attempt.saturating_sub(1)).min(5) as u32;
    let base_ms = 15u64.saturating_mul(1u64 << exp);
    let jitter_ms = rand::thread_rng().gen_range(0..=15u64);
    tokio::time::sleep(Duration::from_millis(base_ms + jitter_ms)).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use libsql::Builder;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn run_immediate_tx_does_not_retry_constraint_violation() {
        let db = Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();
        conn.execute(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE)",
            (),
        )
        .await
        .unwrap();
        conn.execute("INSERT INTO items (code) VALUES ('A-1')", ())
            .await
            .unwrap();

        let calls = Arc::new(AtomicUsize::new(0));
        let calls_ref = calls.clone();
        let res = run_immediate_tx(&conn, 3, |tx| {
            let calls_inner = calls_ref.clone();
            Box::pin(async move {
                calls_inner.fetch_add(1, Ordering::SeqCst);
                tx.execute("INSERT INTO items (code) VALUES ('A-1')", ())
                    .await?;
                Ok(())
            })
        })
        .await;

        assert!(res.is_err());
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "Constraint violations must never be retried"
        );
    }

    #[tokio::test]
    async fn run_immediate_tx_commits_once_without_duplication() {
        let db = Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();
        conn.execute(
            "CREATE TABLE ledger (id INTEGER PRIMARY KEY, op_key TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL)",
            (),
        )
        .await
        .unwrap();

        let res = run_immediate_tx(&conn, 3, |tx| {
            Box::pin(async move {
                tx.execute(
                    "INSERT INTO ledger (op_key, amount) VALUES ('op-1', 500)",
                    (),
                )
                .await?;
                Ok(500i64)
            })
        })
        .await
        .unwrap();

        assert_eq!(res, 500);
        let mut rows = conn.query("SELECT COUNT(*) FROM ledger", ()).await.unwrap();
        let count: i64 = rows.next().await.unwrap().unwrap().get(0).unwrap();
        assert_eq!(count, 1);
    }
}
