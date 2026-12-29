//! Durable cross-tenant maintenance and outbox worker.

mod cleanup;
mod delegated_cleanup;
mod email;
mod embeddings;
mod extraction;
mod health;
pub(crate) mod lifetimes;
pub(crate) mod maintenance;
mod outbox;
mod policy;
pub(crate) mod previews;
mod staging_cleanup;
mod wake;

use std::{io, time::Duration};

use anyhow::Context as _;
use sqlx::{PgPool, Postgres, pool::PoolConnection};
use tokio::{
    signal,
    time::{Instant, sleep},
};
use tokio_util::sync::CancellationToken;
use tracing::{debug, error, info, warn};

use crate::{
    application::ports::ObjectStore,
    config::{S3Settings, WorkerProcessSettings, WorkerSettings},
    infrastructure::{
        gemini::GeminiEmbeddingService, postgres, render::RenderFunction, s3::S3ObjectStore,
    },
};

/// Runs the durable worker until an interrupt or termination signal arrives.
///
/// The worker refuses to touch tenant tables unless its effective PostgreSQL
/// role is a superuser or has `BYPASSRLS`. API principals must never satisfy
/// that requirement.
///
/// # Errors
///
/// Returns an error when the database cannot be reached, the effective role
/// cannot safely perform cross-tenant work, worker durations cannot be encoded,
/// or shutdown signal registration fails.
pub async fn run(settings: WorkerProcessSettings) -> anyhow::Result<()> {
    let pool = postgres::connect(&settings.database, "silicon-briefcase-worker")
        .await
        .context("worker database connection failed")?;
    postgres::verify_cross_tenant_role(&pool).await?;

    // The render function reads from storage itself, not through the readers' CDN.
    let storage = S3Settings {
        files_url: None,
        ..settings.s3.clone()
    };
    let objects = S3ObjectStore::from_settings(&storage).await;
    let gemini = GeminiEmbeddingService::from_settings(&settings.gemini)?;
    let reader = match settings.render_function {
        Some(name) => Some(RenderFunction::new(name, storage.region).await),
        None => None,
    };
    let runtime = WorkerRuntime::new(settings.worker, settings.s3.operation_timeout)?;
    let stop = CancellationToken::new();
    let answering = match settings.bind_addr {
        Some(address) => Some(health::serve(address, pool.clone(), stop.clone()).await?),
        None => None,
    };
    let result =
        Box::pin(runtime.run(&pool, &objects, gemini.as_ref(), reader.as_ref(), &stop)).await;
    if let Some(answering) = answering {
        answering.abort();
    }
    if tokio::time::timeout(CLOSE_TIMEOUT, pool.close())
        .await
        .is_err()
    {
        warn!(
            event = "worker_database_close_slow",
            "database pool close deadline exceeded"
        );
    }
    result
}

/// How long a stopping worker may finish what it is doing. What takes longer is
/// cut off, as by a crash: its lease ends and another copy takes it.
const FINISH_TIMEOUT: Duration = Duration::from_secs(20);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(3);
/// The lock of the copy that runs the maintenance pass.
const MAINTENANCE_LOCK: i64 = 0x0062_7269_6566_0001;

struct WorkerRuntime {
    settings: WorkerSettings,
    batch_size: i64,
    lease_duration_millis: i64,
    cleanup_lease_duration_millis: i64,
}

impl WorkerRuntime {
    fn new(
        settings: WorkerSettings,
        object_operation_timeout: std::time::Duration,
    ) -> anyhow::Result<Self> {
        let batch_size = i64::try_from(settings.batch_size.get())
            .context("worker batch size cannot be represented by PostgreSQL")?;
        let lease_duration_millis = duration_millis(settings.lease_duration)
            .context("worker lease duration cannot be represented by PostgreSQL")?;
        let cleanup_lease_duration_millis = duration_millis(
            settings
                .lease_duration
                .saturating_add(object_operation_timeout),
        )
        .context("cleanup lease duration cannot be represented by PostgreSQL")?;
        duration_millis(settings.max_retry_delay)
            .context("worker retry delay cannot be represented by PostgreSQL")?;

        Ok(Self {
            settings,
            batch_size,
            lease_duration_millis,
            cleanup_lease_duration_millis,
        })
    }

    async fn run<O>(
        self,
        pool: &PgPool,
        objects: &O,
        gemini: Option<&GeminiEmbeddingService>,
        reader: Option<&RenderFunction>,
        stop: &CancellationToken,
    ) -> anyhow::Result<()>
    where
        O: ObjectStore + ?Sized,
    {
        let email = email::Sender::from_environment()?;
        let wake = wake::Wake::default();
        let expiry = async {
            while wake::due(pool, wake::EXPIRY, &wake.expiry, stop).await {
                Self::sweep_lifetimes(pool, self.batch_size).await;
                // A due row can still be locked by a writer or another worker.
                sleep(Duration::from_millis(25)).await;
            }
        };
        let mail = async {
            while wake::due(pool, wake::MAIL, &wake.mail, stop).await {
                if let Err(error) = outbox::process_batch(
                    pool,
                    &email,
                    &self.settings,
                    self.batch_size,
                    self.lease_duration_millis,
                )
                .await
                {
                    error!(
                        event = "outbox_batch_failed",
                        error_code = error.code(),
                        "outbox batch failed"
                    );
                    sleep(Duration::from_secs(1)).await;
                }
                sleep(Duration::from_millis(25)).await;
            }
        };

        info!(event = "worker_started", "background worker started");
        // Beside the fast work, not before it: reading a long recording must not hold up an
        // email or a file's deletion. Neither may run inside the other's branch, where it would
        // keep the other from finishing while that one holds the connections it waits for.
        let work = async {
            let listen = async {
                tokio::select! { () = stop.cancelled() => {}, () = wake.listen(pool) => {} }
            };
            tokio::join!(
                listen,
                expiry,
                mail,
                self.maintain(pool, objects, gemini, reader, stop, &wake)
            );
        };
        tokio::pin!(work);
        tokio::select! {
            signal_result = shutdown_signal() => {
                signal_result.context("worker shutdown signal failed")?;
                info!(event = "worker_shutdown", "background worker shutting down");
                stop.cancel();
                // An email half sent would be sent twice; the rest is safe to cut off.
                if tokio::time::timeout(FINISH_TIMEOUT, &mut work).await.is_err() {
                    warn!(event = "worker_shutdown_cut", "a long job was cut off; another copy takes it over");
                }
            }
            () = &mut work => {}
        }
        Ok(())
    }

    /// Runs the maintenance pass at its interval, until the worker stops. One
    /// copy runs it at a time: the steps that read files and pay another
    /// service for each of them must not do it twice.
    async fn maintain<O>(
        &self,
        pool: &PgPool,
        objects: &O,
        gemini: Option<&GeminiEmbeddingService>,
        reader: Option<&RenderFunction>,
        stop: &CancellationToken,
        wake: &wake::Wake,
    ) where
        O: ObjectStore + ?Sized,
    {
        let mut reconcile = Instant::now();
        let mut next = Instant::now();
        loop {
            let periodic = tokio::select! {
                () = stop.cancelled() => return,
                () = tokio::time::sleep_until(next) => true,
                () = wake.preview.notified() => false,
            };
            if periodic {
                next = Instant::now() + self.settings.maintenance_interval.min(wake::MAX_SLEEP);
                if Instant::now() < reconcile
                    && matches!(wake::pending(pool, gemini.is_some()).await, Ok(false))
                {
                    continue;
                }
            }
            match OnlyCopy::take(pool, MAINTENANCE_LOCK).await {
                Ok(Some(mut only)) => {
                    if Instant::now() >= reconcile && Self::reconcile(pool).await {
                        reconcile = Instant::now() + Duration::from_secs(3600);
                    }
                    self.run_maintenance(
                        pool,
                        objects,
                        gemini,
                        reader,
                        &mut only,
                        stop,
                        &wake.preview,
                    )
                    .await;
                }
                Ok(None) => debug!(
                    event = "worker_maintenance_elsewhere",
                    "another copy runs the maintenance pass"
                ),
                Err(_) => error!(
                    event = "worker_maintenance_failed",
                    error_code = "maintenance_lock_error",
                    "the maintenance pass could not be claimed"
                ),
            }
        }
    }

    async fn sweep_lifetimes(pool: &PgPool, batch_size: i64) {
        match lifetimes::sweep(pool, batch_size).await {
            Ok(stats) if stats.is_empty() => {}
            Ok(stats) => info!(
                event = "lifetime_sweep_completed",
                self_destructed = stats.self_destructed,
                expiring_shares_expired = stats.expiring_shares_expired,
                expiring_links_expired = stats.expiring_links_expired,
                "self-destruct and expiring expiry sweep completed"
            ),
            Err(_) => error!(
                event = "lifetime_sweep_failed",
                error_code = "lifetime_sweep_database_error",
                "self-destruct and expiring expiry sweep failed"
            ),
        }
    }

    async fn reconcile(pool: &PgPool) -> bool {
        if let Ok(stats) = maintenance::run(pool).await {
            info!(
                event = "worker_maintenance_completed",
                indexed_entries = stats.indexed_entries,
                removed_search_documents = stats.removed_search_documents,
                expired_idempotency_records = stats.expired_idempotency_records,
                pruned_notifications = stats.pruned_notifications,
                reconciled_previews = stats.reconciled_previews,
                reconciled_actor_usage = stats.reconciled_actor_usage,
                "worker database maintenance completed"
            );
            true
        } else {
            error!(
                event = "worker_maintenance_failed",
                error_code = "maintenance_database_error",
                "worker database maintenance failed"
            );
            false
        }
    }

    #[allow(clippy::too_many_lines, clippy::too_many_arguments)]
    async fn run_maintenance<O>(
        &self,
        pool: &PgPool,
        objects: &O,
        gemini: Option<&GeminiEmbeddingService>,
        reader: Option<&RenderFunction>,
        only: &mut OnlyCopy,
        stop: &CancellationToken,
        preview: &tokio::sync::Notify,
    ) where
        O: ObjectStore + ?Sized,
    {
        if stop.is_cancelled() || !only.still().await {
            return;
        }
        // In this order: a card shows the text, and an embedding is made of both.
        if let Ok(stats) = extraction::run(pool, objects, self.batch_size).await {
            info!(
                event = "search_extraction_completed",
                documents_indexed = stats.indexed,
                documents_unsupported = stats.unsupported,
                documents_deferred = stats.deferred,
                "search extraction batch completed"
            );
        } else {
            error!(
                event = "search_extraction_failed",
                error_code = "extraction_database_error",
                "search extraction batch failed"
            );
        }

        if stop.is_cancelled() || !only.still().await {
            return;
        }
        if let Ok(stats) = previews::run(pool, objects, reader, self.batch_size).await {
            if stats.generated > 0
                && stats.generated + stats.deferred >= self.batch_size.unsigned_abs()
            {
                preview.notify_one();
            }
            info!(
                event = "preview_generation_completed",
                generated = stats.generated,
                deferred = stats.deferred,
                "preview generation batch completed"
            );
        } else {
            error!(
                event = "preview_generation_failed",
                error_code = "preview_generation_database_error",
                "preview generation batch failed"
            );
        }

        if stop.is_cancelled() || !only.still().await {
            return;
        }
        if let Some(gemini) = gemini {
            if let Ok(stats) = embeddings::run(pool, objects, gemini, self.batch_size).await {
                info!(
                    event = "embedding_index_completed",
                    indexed = stats.indexed,
                    failed = stats.failed,
                    model = gemini.model(),
                    "Gemini embedding batch completed"
                );
            } else {
                error!(
                    event = "embedding_index_failed",
                    error_code = "embedding_database_error",
                    "Gemini embedding batch failed"
                );
            }
        }

        if stop.is_cancelled() || !only.still().await {
            return;
        }
        if let Ok(stats) = delegated_cleanup::process_batch(
            pool,
            objects,
            self.batch_size,
            self.settings.cleanup_concurrency.get(),
            self.cleanup_lease_duration_millis,
            self.settings.poll_interval,
            self.settings.max_retry_delay,
        )
        .await
        {
            info!(
                event = "delegated_cleanup_completed",
                expired = stats.expired,
                completed = stats.completed,
                deferred = stats.deferred,
                "delegated upload cleanup batch completed"
            );
        } else {
            error!(
                event = "delegated_cleanup_failed",
                error_code = "delegated_cleanup_database_error",
                "delegated upload cleanup batch failed"
            );
        }
        if stop.is_cancelled() || !only.still().await {
            return;
        }
        match cleanup::process_batch(
            pool,
            objects,
            self.batch_size,
            self.settings.cleanup_concurrency.get(),
            self.cleanup_lease_duration_millis,
            self.settings.poll_interval,
            self.settings.max_retry_delay,
        )
        .await
        {
            Ok(stats) => info!(
                event = "object_cleanup_batch_completed",
                multipart_jobs_scheduled = stats.multipart_jobs_scheduled,
                version_jobs_scheduled = stats.version_jobs_scheduled,
                provider_operations_completed = stats.provider_operations_completed,
                provider_operations_retried = stats.provider_operations_retried,
                deletion_batches_purged = stats.deletion_batches_purged,
                "object cleanup batch completed"
            ),
            Err(error) => error!(
                event = "object_cleanup_batch_failed",
                error_code = error.code(),
                "object cleanup batch failed"
            ),
        }
        if stop.is_cancelled() || !only.still().await {
            return;
        }
        match staging_cleanup::process_batch(pool, objects, self.batch_size).await {
            Ok(stats) if stats.is_empty() => {}
            Ok(stats) => info!(
                event = "staged_upload_cleanup_completed",
                deleted = stats.deleted,
                deferred = stats.deferred,
                "left staged uploads were deleted"
            ),
            Err(_) => error!(
                event = "staged_upload_cleanup_failed",
                error_code = "staged_upload_cleanup_database_error",
                "left staged uploads could not be deleted"
            ),
        }
    }
}

/// A database lock only one copy holds. It ends with its connection, so a copy
/// that dies gives it back by itself.
struct OnlyCopy(PoolConnection<Postgres>);

impl OnlyCopy {
    async fn take(pool: &PgPool, key: i64) -> Result<Option<Self>, sqlx::Error> {
        let mut connection = pool.acquire().await?;
        let taken = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(key)
            .fetch_one(&mut *connection)
            .await?;
        // Closing it is what gives the lock back, whatever happens in between.
        connection.close_on_drop();
        Ok(if taken { Some(Self(connection)) } else { None })
    }

    /// Whether the connection, and the lock with it, is still there.
    async fn still(&mut self) -> bool {
        let held = sqlx::query("SELECT 1").execute(&mut *self.0).await.is_ok();
        if !held {
            warn!(
                event = "worker_maintenance_lock_lost",
                "the maintenance pass stops: its lock is gone"
            );
        }
        held
    }
}

fn duration_millis(duration: std::time::Duration) -> Result<i64, std::num::TryFromIntError> {
    i64::try_from(duration.as_millis())
}

#[cfg(unix)]
async fn shutdown_signal() -> io::Result<()> {
    let mut terminate = signal::unix::signal(signal::unix::SignalKind::terminate())?;
    tokio::select! {
        result = signal::ctrl_c() => result,
        _ = terminate.recv() => Ok(()),
    }
}

#[cfg(not(unix))]
async fn shutdown_signal() -> io::Result<()> {
    signal::ctrl_c().await
}
