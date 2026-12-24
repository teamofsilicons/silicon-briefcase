//! Durable cross-tenant maintenance and outbox worker.

mod cleanup;
mod delegated_cleanup;
mod email;
mod embeddings;
mod extraction;
pub(crate) mod lifetimes;
mod maintenance;
mod outbox;
mod policy;
mod previews;

use std::io;

use anyhow::Context as _;
use sqlx::PgPool;
use tokio::{
    signal,
    time::{MissedTickBehavior, interval},
};
use tracing::{error, info};

use crate::{
    application::ports::ObjectStore,
    config::{WorkerProcessSettings, WorkerSettings},
    infrastructure::{gemini::GeminiEmbeddingService, postgres, s3::S3ObjectStore},
};

// A sandbox's persisted tenant key is not its IAM organization handle. Use
// the trusted organization projection to remove exactly that environment's
// namespace, preserving the same STS identity used by the authenticated API.
fn storage_external_id(org_id: &str, environment_id: Option<uuid::Uuid>) -> Option<String> {
    let public_id = match environment_id {
        Some(environment_id) => org_id.strip_prefix(&format!("{environment_id}:"))?,
        None => org_id,
    };
    crate::domain::actor::is_canonical_iam_organization_id(public_id)
        .then(|| crate::infrastructure::s3::organization_storage_external_id(public_id))
}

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
    let test_pool = if let Some(database) = &settings.test_database {
        let test_pool = postgres::connect(database, "silicon-briefcase-worker-test-plane")
            .await
            .context("test worker database connection failed")?;
        postgres::verify_cross_tenant_role(&test_pool).await?;
        postgres::verify_distinct_databases(&pool, &test_pool).await?;
        Some(test_pool)
    } else {
        None
    };

    let objects = S3ObjectStore::from_settings(&settings.s3).await;
    let gemini = GeminiEmbeddingService::from_settings(&settings.gemini)?.map(std::sync::Arc::new);
    let runtime = WorkerRuntime::new(settings.worker, settings.s3.operation_timeout, gemini)?;
    let result = Box::pin(runtime.run(&pool, test_pool.as_ref(), &objects)).await;
    if let Some(test_pool) = test_pool {
        test_pool.close().await;
    }
    pool.close().await;
    result
}

struct WorkerRuntime {
    settings: WorkerSettings,
    batch_size: i64,
    lease_duration_millis: i64,
    cleanup_lease_duration_millis: i64,
    gemini: Option<std::sync::Arc<GeminiEmbeddingService>>,
}

impl WorkerRuntime {
    fn new(
        settings: WorkerSettings,
        object_operation_timeout: std::time::Duration,
        gemini: Option<std::sync::Arc<GeminiEmbeddingService>>,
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
            gemini,
        })
    }

    async fn run<O>(
        self,
        pool: &PgPool,
        test_pool: Option<&PgPool>,
        objects: &O,
    ) -> anyhow::Result<()>
    where
        O: ObjectStore + ?Sized,
    {
        let email = email::Sender::from_environment()?;
        let mut poll_timer = interval(self.settings.poll_interval);
        let mut maintenance = interval(self.settings.maintenance_interval);
        poll_timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        maintenance.set_missed_tick_behavior(MissedTickBehavior::Skip);

        let shutdown = shutdown_signal();
        tokio::pin!(shutdown);

        info!(event = "worker_started", "background worker started");
        loop {
            tokio::select! {
                signal_result = &mut shutdown => {
                    signal_result.context("worker shutdown signal failed")?;
                    info!(event = "worker_shutdown", "background worker shutting down");
                    break;
                }
                _ = poll_timer.tick() => {
                    // Lifetimes run on the fast tick: a self-destructing file
                    // should be gone within a poll interval of its deadline.
                    Self::sweep_lifetimes(pool, self.batch_size, false).await;
                    if let Some(test_pool) = test_pool {
                        crate::telemetry::testing(Self::sweep_lifetimes(test_pool, self.batch_size, true)).await;
                    }
                    if let Err(error) = outbox::process_batch(
                        pool,
                        &email, false,
                        &self.settings,
                        self.batch_size,
                        self.lease_duration_millis,
                    ).await {
                        error!(
                            event = "outbox_batch_failed",
                            error_code = error.code(),
                            "outbox batch failed"
                        );
                    }
                    if let Some(test_pool) = test_pool
                        && let Err(error) = crate::telemetry::testing(outbox::process_batch(
                            test_pool,
                            &email, true,
                            &self.settings,
                            self.batch_size,
                            self.lease_duration_millis,
                        )).await
                    {
                        error!(
                            event = "test_outbox_batch_failed",
                            error_code = error.code(),
                            "test-plane outbox batch failed"
                        );
                    }
                }
                _ = maintenance.tick() => {
                    self.run_maintenance(pool, objects).await;
                    if let Some(test_pool) = test_pool {
                        crate::telemetry::testing(self.run_maintenance(test_pool, objects)).await;
                        match crate::infrastructure::testing::maintain_testing_environments(
                            pool,
                            test_pool,
                            objects,
                        ).await {
                            Ok((retired, purged)) => info!(
                                event = "testing_environment_maintenance_completed",
                                retired,
                                purged,
                                "testing-environment lifecycle maintenance completed"
                            ),
                            Err(error) => error!(
                                event = "testing_environment_maintenance_failed",
                                error = %error,
                                "testing-environment lifecycle maintenance failed"
                            ),
                        }
                    }
                }
            }
        }
        Ok(())
    }

    async fn sweep_lifetimes(pool: &PgPool, batch_size: i64, testing: bool) {
        match lifetimes::sweep(pool, batch_size).await {
            Ok(stats) if stats.is_empty() => {}
            Ok(stats) => info!(
                event = "lifetime_sweep_completed",
                testing,
                self_destructed = stats.self_destructed,
                expiring_shares_expired = stats.expiring_shares_expired,
                expiring_links_expired = stats.expiring_links_expired,
                "self-destruct and expiring expiry sweep completed"
            ),
            Err(_) => error!(
                event = "lifetime_sweep_failed",
                testing,
                error_code = "lifetime_sweep_database_error",
                "self-destruct and expiring expiry sweep failed"
            ),
        }
    }

    async fn run_maintenance<O>(&self, pool: &PgPool, objects: &O)
    where
        O: ObjectStore + ?Sized,
    {
        if let Ok(stats) = maintenance::run(pool).await {
            info!(
                event = "worker_maintenance_completed",
                indexed_entries = stats.indexed_entries,
                removed_search_documents = stats.removed_search_documents,
                indexed_previews = stats.indexed_previews,
                reconciled_actor_usage = stats.reconciled_actor_usage,
                expired_idempotency_records = stats.expired_idempotency_records,
                pruned_notifications = stats.pruned_notifications,
                "worker database maintenance completed"
            );
        } else {
            error!(
                event = "worker_maintenance_failed",
                error_code = "maintenance_database_error",
                "worker database maintenance failed"
            );
        }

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

        match previews::run(pool, self.batch_size).await {
            Ok(stats) => info!(
                event = "preview_generation_completed",
                previews_generated = stats.generated,
                previews_deferred = stats.deferred,
                "preview image generation batch completed"
            ),
            Err(_error) => {
                error!(
                    event = "preview_generation_failed",
                    error_code = "preview_database_error",
                    "preview image generation batch failed"
                );
            }
        }

        if let Some(gemini) = &self.gemini {
            match embeddings::run(pool, objects, gemini, self.batch_size).await {
                Ok(stats) => info!(
                    event = "semantic_embedding_completed",
                    documents_indexed = stats.indexed,
                    documents_failed = stats.failed,
                    documents_deferred = stats.deferred,
                    "Gemini semantic embedding batch completed"
                ),
                Err(_error) => error!(
                    event = "semantic_embedding_failed",
                    error_code = "embedding_database_error",
                    "Gemini semantic embedding batch failed"
                ),
            }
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
