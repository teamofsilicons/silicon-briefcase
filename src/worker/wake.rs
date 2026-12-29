//! Timers come from durable rows. A notification only shortens a wait.
use std::time::Duration;

use sqlx::{
    PgPool,
    postgres::{PgListener, PgPoolOptions},
};
use tokio::{sync::Notify, time::sleep};
use tokio_util::sync::CancellationToken;

pub(super) const MAX_SLEEP: Duration = Duration::from_secs(60);

#[derive(Default)]
pub(super) struct Wake {
    pub(super) mail: Notify,
    pub(super) expiry: Notify,
    pub(super) preview: Notify,
}

impl Wake {
    pub(super) async fn listen(&self, pool: &PgPool) {
        // The advisory lock and its work need two pool slots even while LISTEN is idle.
        let dedicated = PgPoolOptions::new()
            .max_connections(1)
            .connect_lazy_with((*pool.connect_options()).clone());
        loop {
            if let Ok(mut listener) = PgListener::connect_with(&dedicated).await
                && listener.listen("briefcase_jobs").await.is_ok()
            {
                // Read again after subscribing, including after loss of the connection.
                self.mail.notify_one();
                self.expiry.notify_one();
                self.preview.notify_one();
                while let Ok(Some(event)) = listener.try_recv().await {
                    match event.payload() {
                        "mail" => self.mail.notify_one(),
                        "expiry" => self.expiry.notify_one(),
                        "preview" => self.preview.notify_one(),
                        _ => {}
                    }
                }
            }
            tracing::warn!(
                event = "worker_listener_lost",
                "retrying worker notifications"
            );
            sleep(Duration::from_secs(2)).await;
        }
    }
}

pub(super) const EXPIRY: &str = "
    SELECT ceil(1000 * extract(epoch FROM least(
        (SELECT min(self_destruct_at) FROM briefcase.entries WHERE deleted_at IS NULL),
        (SELECT min(link_expires_at) FROM briefcase.entries),
        (SELECT min(expires_at) FROM briefcase.permission_grants
          WHERE revoked_at IS NULL AND expiry_logged_at IS NULL),
        (SELECT min(expires_at) FROM briefcase.group_permission_grants
          WHERE revoked_at IS NULL AND expiry_logged_at IS NULL)
    ) - clock_timestamp()))::bigint";

pub(super) const MAIL: &str = "
    SELECT ceil(1000 * extract(epoch FROM min(CASE WHEN status='pending'
        THEN available_at ELSE lease_expires_at END) - clock_timestamp()))::bigint
    FROM briefcase.outbox_events WHERE topic='briefcase.invitation-email.v1'
        AND status IN ('pending','processing')";

pub(super) async fn due(
    pool: &PgPool,
    query: &'static str,
    signal: &Notify,
    stop: &CancellationToken,
) -> bool {
    loop {
        let delay = match sqlx::query_scalar::<_, Option<i64>>(query)
            .fetch_one(pool)
            .await
        {
            Ok(Some(ms)) if ms <= 0 => return !stop.is_cancelled(),
            Ok(Some(ms)) => Duration::from_millis(ms.unsigned_abs()).min(MAX_SLEEP),
            Ok(None) => MAX_SLEEP,
            Err(_) => {
                tracing::error!(
                    event = "worker_deadline_failed",
                    "could not read job deadline"
                );
                Duration::from_secs(2)
            }
        };
        tokio::select! {
            () = stop.cancelled() => return false,
            () = sleep(delay) => {},
            () = signal.notified() => {},
        }
    }
}

// Avoid claiming the lock and running every queue when there is no maintenance work.
pub(super) async fn pending(pool: &PgPool, embeddings: bool) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "
        SELECT EXISTS (SELECT FROM briefcase.entry_previews WHERE status='pending'
            AND (attempts=0 OR updated_at < now() - interval '5 minutes' * power(4, attempts - 1)))
        OR EXISTS (SELECT FROM briefcase.search_documents WHERE extraction_status='pending'
            OR ($1 AND embedding_status IN ('pending','failed')))
        OR EXISTS (SELECT FROM briefcase.entries WHERE purge_after <= now())
        OR EXISTS (SELECT FROM briefcase.multipart_uploads WHERE status IN ('aborted','expired')
            OR (status IN ('initiated','uploading') AND expires_at <= now()))
        OR EXISTS (SELECT FROM briefcase.delegated_uploads WHERE
            (status IN ('reserved','receiving','staged') AND expires_at <= now())
            OR (status='receiving' AND lease_expires_at <= now())
            OR (status='cleanup_pending' AND cleanup_after <= now()))
        OR EXISTS (SELECT FROM briefcase.object_cleanup_jobs WHERE
            (status='pending' AND available_at <= now())
            OR (status='processing' AND lease_expires_at <= now()))
        OR EXISTS (SELECT FROM briefcase.staged_uploads WHERE cleanup_after <= now())",
    )
    .bind(embeddings)
    .fetch_one(pool)
    .await
}
