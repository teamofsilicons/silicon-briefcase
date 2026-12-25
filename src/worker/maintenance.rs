//! Safe database-local projection and lease maintenance.

use sqlx::PgPool;

/// Notifications retained per recipient inbox.
///
/// The inbox is a live signal, not an archive: the audit history is the record
/// of what happened. Keeping the newest few hundred bounds inbox growth in an
/// organization that shares aggressively.
const RETAINED_NOTIFICATIONS_PER_RECIPIENT: i64 = 200;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct MaintenanceStats {
    pub(super) indexed_entries: u64,
    pub(super) removed_search_documents: u64,
    pub(super) expired_idempotency_records: u64,
    pub(super) pruned_notifications: u64,
    pub(super) reconciled_previews: u64,
    pub(super) reconciled_actor_usage: u64,
}

#[allow(clippy::too_many_lines)]
pub(crate) async fn run(pool: &PgPool) -> Result<MaintenanceStats, sqlx::Error> {
    let mut transaction = pool.begin().await?;

    let indexed_entries = sqlx::query(
        "INSERT INTO briefcase.search_documents (org_id, entry_id, filename) \
         SELECT entry.org_id, entry.entry_id, entry.name \
           FROM briefcase.entries AS entry \
          WHERE entry.entry_type = 'file' \
            AND entry.deleted_at IS NULL \
         ON CONFLICT (org_id, entry_id) DO UPDATE \
             SET filename = EXCLUDED.filename, embedding = NULL, embedding_model = NULL, \
                 embedding_version_id = NULL, embedding_status = 'pending', \
                 embedding_error_code = NULL, embedding_updated_at = NULL \
           WHERE briefcase.search_documents.filename IS DISTINCT FROM EXCLUDED.filename",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected();

    let removed_search_documents = sqlx::query(
        "DELETE FROM briefcase.search_documents AS document \
          WHERE NOT EXISTS ( \
              SELECT 1 \
                FROM briefcase.entries AS entry \
               WHERE entry.org_id = document.org_id \
                 AND entry.entry_id = document.entry_id \
                 AND entry.entry_type = 'file' \
                 AND entry.deleted_at IS NULL \
          )",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected();

    let reconciled_previews = sqlx::query(
        "INSERT INTO briefcase.entry_previews (org_id, entry_id, version_id) \
         SELECT entry.org_id, entry.entry_id, entry.current_version_id \
           FROM briefcase.entries AS entry \
          WHERE entry.entry_type = 'file' AND entry.deleted_at IS NULL \
            AND entry.current_version_id IS NOT NULL \
         ON CONFLICT (org_id, entry_id) DO UPDATE \
             SET version_id = EXCLUDED.version_id, status = 'pending', \
                 image_bytes = NULL, error_code = NULL, generated_at = NULL, \
                 attempts = 0, audio_bytes = NULL \
           WHERE briefcase.entry_previews.version_id IS DISTINCT FROM EXCLUDED.version_id",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected();

    let removed_previews = sqlx::query(
        "DELETE FROM briefcase.entry_previews AS preview \
          WHERE NOT EXISTS ( \
              SELECT 1 FROM briefcase.entries AS entry \
               WHERE entry.org_id = preview.org_id AND entry.entry_id = preview.entry_id \
                 AND entry.entry_type = 'file' AND entry.deleted_at IS NULL \
                 AND entry.current_version_id = preview.version_id \
          )",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected();

    let expired_idempotency_records = sqlx::query(
        "DELETE FROM briefcase.idempotency_records \
          WHERE status = 'in_progress' \
            AND operation <> 'complete_multipart_upload' \
            AND expires_at <= clock_timestamp()",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected();

    let pruned_notifications = sqlx::query(
        "DELETE FROM briefcase.notifications AS notification \
          USING ( \
              SELECT org_id, notification_id, \
                     row_number() OVER ( \
                         PARTITION BY org_id, recipient_type, recipient_id \
                         ORDER BY created_at DESC, notification_id DESC \
                     ) AS position \
                FROM briefcase.notifications \
          ) AS ranked \
          WHERE ranked.position > $1 \
            AND notification.org_id = ranked.org_id \
            AND notification.notification_id = ranked.notification_id",
    )
    .bind(RETAINED_NOTIFICATIONS_PER_RECIPIENT)
    .execute(&mut *transaction)
    .await?
    .rows_affected();

    sqlx::query("DELETE FROM briefcase.share_reviews WHERE expires_at <= clock_timestamp()")
        .execute(&mut *transaction)
        .await?;
    sqlx::query("DELETE FROM briefcase.audit_events WHERE occurred_at < clock_timestamp() - interval '365 days'")
        .execute(&mut *transaction).await?;
    sqlx::query("UPDATE briefcase.api_contracts SET status='sunset',sunset_at=clock_timestamp() WHERE status='deprecated' AND GREATEST(deprecated_at,last_request_at) <= clock_timestamp()-interval '7 days'")
        .execute(&mut *transaction).await?;
    transaction.commit().await?;

    // On its own: an upload locks its tally before its search document, so
    // holding both here in the other order would deadlock with it.
    let mut transaction = pool.begin().await?;
    // The trigger cannot subtract files whose entry went first, so an account
    // whose last file was purged would keep its old total.
    sqlx::query(
        "DELETE FROM briefcase.actor_storage_usage AS tally \
          WHERE NOT EXISTS ( \
              SELECT 1 FROM briefcase.entries AS entry \
                JOIN briefcase.entry_versions AS version \
                  ON version.org_id = entry.org_id AND version.entry_id = entry.entry_id \
               WHERE entry.org_id = tally.org_id AND entry.owner_type = tally.actor_type \
                 AND entry.owner_id = tally.actor_id \
          )",
    )
    .execute(&mut *transaction)
    .await?;

    let reconciled_actor_usage = sqlx::query(
        "INSERT INTO briefcase.actor_storage_usage (org_id, actor_type, actor_id, stored_bytes) \
         SELECT version.org_id, entry.owner_type, entry.owner_id, SUM(version.size_bytes) \
           FROM briefcase.entry_versions AS version \
           JOIN briefcase.entries AS entry ON entry.org_id = version.org_id AND entry.entry_id = version.entry_id \
          GROUP BY version.org_id, entry.owner_type, entry.owner_id \
         ON CONFLICT (org_id, actor_type, actor_id) DO UPDATE SET stored_bytes = EXCLUDED.stored_bytes",
    )
    .execute(&mut *transaction)
    .await?
    .rows_affected();
    transaction.commit().await?;
    Ok(MaintenanceStats {
        indexed_entries,
        removed_search_documents,
        expired_idempotency_records,
        pruned_notifications,
        reconciled_previews: reconciled_previews.saturating_add(removed_previews),
        reconciled_actor_usage,
    })
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn an_account_without_files_loses_its_storage_total() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = sqlx::PgPool::connect_with(
            url.parse::<sqlx::postgres::PgConnectOptions>()?
                .options([("search_path", "public")]),
        )
        .await?;
        crate::infrastructure::postgres::migrate(&pool).await?;
        let drive = uuid::Uuid::new_v4().to_string();
        for statement in [
            "INSERT INTO briefcase.organizations (org_id) VALUES ($1)",
            "INSERT INTO briefcase.organization_members (org_id, actor_type, actor_id) VALUES ($1, 'carbon', $1)",
            "INSERT INTO briefcase.actor_storage_usage (org_id, actor_type, actor_id, stored_bytes) VALUES ($1, 'carbon', $1, 30)",
        ] {
            sqlx::query(statement).bind(&drive).execute(&pool).await?;
        }
        super::run(&pool).await?;
        let left: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM briefcase.actor_storage_usage WHERE org_id = $1",
        )
        .bind(&drive)
        .fetch_one(&pool)
        .await?;
        sqlx::query("DELETE FROM briefcase.organizations WHERE org_id = $1")
            .bind(&drive)
            .execute(&pool)
            .await?;
        pool.close().await;
        assert_eq!(left, 0);
        Ok(())
    }

    #[tokio::test]
    async fn retirement_requires_seven_days_without_consumers() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = sqlx::PgPool::connect_with(
            url.parse::<sqlx::postgres::PgConnectOptions>()?
                .options([("search_path", "public")]),
        )
        .await?;
        crate::infrastructure::postgres::migrate(&pool).await?;
        let version = format!("test-{}", uuid::Uuid::new_v4());
        sqlx::query("INSERT INTO briefcase.api_contracts(version,status,deprecated_at) VALUES($1,'deprecated',clock_timestamp()-interval '8 days')").bind(&version).execute(&pool).await?;
        let observed: String = sqlx::query_scalar("SELECT briefcase.observe_api_contract($1)")
            .bind(&version)
            .fetch_one(&pool)
            .await?;
        assert_eq!(observed, "deprecated");
        super::run(&pool).await?;
        let state: String =
            sqlx::query_scalar("SELECT status FROM briefcase.api_contracts WHERE version=$1")
                .bind(&version)
                .fetch_one(&pool)
                .await?;
        assert_eq!(
            state, "deprecated",
            "a recent consumer restarts the inactivity window"
        );
        sqlx::query("UPDATE briefcase.api_contracts SET last_request_at=clock_timestamp()-interval '8 days' WHERE version=$1").bind(&version).execute(&pool).await?;
        super::run(&pool).await?;
        let retired: String = sqlx::query_scalar("SELECT briefcase.observe_api_contract($1)")
            .bind(&version)
            .fetch_one(&pool)
            .await?;
        assert_eq!(retired, "sunset");
        sqlx::query("DELETE FROM briefcase.api_contracts WHERE version=$1")
            .bind(version)
            .execute(&pool)
            .await?;
        pool.close().await;
        Ok(())
    }
}
