//! Deletes the staging objects of uploads whose copy of the API stopped before
//! it could: see `infrastructure::staging`.

use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    application::ports::{ObjectKey, ObjectStore, ObjectStoreError, StorageTarget},
    domain::storage::EncryptionMode,
};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct StagingCleanupStats {
    pub(super) deleted: u64,
    pub(super) deferred: u64,
}

impl StagingCleanupStats {
    pub(super) const fn is_empty(self) -> bool {
        self.deleted == 0 && self.deferred == 0
    }
}

#[derive(Debug, sqlx::FromRow)]
struct Left {
    staging_id: Uuid,
    bucket_name: String,
    storage_region: String,
    storage_prefix: String,
    object_key: String,
}

/// Claims at most `batch_size` staging objects whose time is over and deletes
/// them. One that cannot be deleted is tried again an hour later.
pub(super) async fn process_batch<O>(
    pool: &PgPool,
    objects: &O,
    batch_size: i64,
) -> Result<StagingCleanupStats, sqlx::Error>
where
    O: ObjectStore + ?Sized,
{
    let left: Vec<Left> = sqlx::query_as(
        "UPDATE briefcase.staged_uploads \
            SET cleanup_after = clock_timestamp() + interval '1 hour' \
          WHERE staging_id IN ( \
              SELECT staging_id FROM briefcase.staged_uploads \
               WHERE cleanup_after <= clock_timestamp() \
               ORDER BY cleanup_after LIMIT $1 FOR UPDATE SKIP LOCKED \
          ) \
      RETURNING staging_id, bucket_name, storage_region, storage_prefix, object_key",
    )
    .bind(batch_size)
    .fetch_all(pool)
    .await?;
    let mut stats = StagingCleanupStats::default();
    for left in left {
        if let Err(error) = delete(objects, &left).await {
            tracing::warn!(
                event = "staged_upload_cleanup_deferred",
                staging_id = %left.staging_id,
                error = %error,
                "a left staged upload is still there"
            );
            stats.deferred += 1;
            continue;
        }
        sqlx::query("DELETE FROM briefcase.staged_uploads WHERE staging_id = $1")
            .bind(left.staging_id)
            .execute(pool)
            .await?;
        stats.deleted += 1;
    }
    Ok(stats)
}

/// Ends every open session of the object and deletes what it completed.
async fn delete<O>(objects: &O, left: &Left) -> Result<(), ObjectStoreError>
where
    O: ObjectStore + ?Sized,
{
    let target = StorageTarget {
        bucket: left.bucket_name.clone(),
        region: left.storage_region.clone(),
        prefix: left.storage_prefix.clone(),
        role_arn: None,
        external_id: None,
        encryption: EncryptionMode::SseS3,
        kms_key_arn: None,
    };
    let key = ObjectKey::new(left.object_key.clone())
        .map_err(|error| ObjectStoreError::Internal(anyhow::anyhow!("{error}")))?;
    for session in objects
        .list_multipart_uploads_for_key(&target, &key)
        .await?
    {
        objects.abort_multipart(&target, &key, &session).await?;
    }
    objects.erase(&target, &key, None).await
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::process_batch;
    use crate::{
        api::memory_store::MemoryStore,
        application::ports::{ObjectKey, ObjectStore as _, StorageTarget},
        domain::storage::EncryptionMode,
        infrastructure::postgres,
    };

    #[tokio::test]
    async fn only_uploads_whose_time_is_over_are_deleted_once() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
            return Ok(());
        };
        let pool = sqlx::PgPool::connect(&url).await?;
        postgres::migrate(&pool).await?;
        let store = MemoryStore::default();
        let bucket = format!("bucket-{}", Uuid::now_v7());
        let target = StorageTarget {
            bucket: bucket.clone(),
            region: "us-east-1".to_owned(),
            prefix: "staging".to_owned(),
            role_arn: None,
            external_id: None,
            encryption: EncryptionMode::SseS3,
            kms_key_arn: None,
        };
        for (key, age) in [
            ("uploads/complete", "1 day"),
            ("uploads/open", "2 days"),
            ("uploads/running", "1 minute"),
        ] {
            sqlx::query(
                "INSERT INTO briefcase.staged_uploads \
                    (staging_id, bucket_name, storage_region, storage_prefix, object_key, \
                     created_at, cleanup_after) \
                 VALUES ($1, $2, 'us-east-1', 'staging', $3, clock_timestamp() - $4::interval, \
                     clock_timestamp() - $4::interval + interval '23 hours')",
            )
            .bind(Uuid::now_v7())
            .bind(&bucket)
            .bind(key)
            .bind(age)
            .execute(&pool)
            .await?;
        }
        store.insert(&ObjectKey::new("uploads/complete")?, b"left".to_vec());
        store.insert(&ObjectKey::new("uploads/running")?, b"arriving".to_vec());
        store
            .create_multipart(&target, &ObjectKey::new("uploads/open")?, "text/plain")
            .await?;
        assert_eq!(store.held().len(), 3);

        // Two workers at once take each one only once.
        let (first, second) = tokio::try_join!(
            process_batch(&pool, &store, 50),
            process_batch(&pool, &store, 50)
        )?;
        assert!(first.deleted + second.deleted >= 2);
        assert_eq!(store.held(), ["uploads/running"]);
        let left: Vec<String> = sqlx::query_scalar(
            "SELECT object_key FROM briefcase.staged_uploads WHERE bucket_name = $1",
        )
        .bind(&bucket)
        .fetch_all(&pool)
        .await?;
        assert_eq!(left, ["uploads/running"]);
        sqlx::query("DELETE FROM briefcase.staged_uploads WHERE bucket_name = $1")
            .bind(&bucket)
            .execute(&pool)
            .await?;
        pool.close().await;
        Ok(())
    }
}
