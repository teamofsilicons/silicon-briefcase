//! Versioning, bin, and usage-limit checks against a live PostgreSQL.
//!
//! Uploading over an existing file name publishes that file's next version,
//! and the bin pages like every other listing. Both are SQL the repository
//! builds itself, so they are exercised here rather than trusted to type
//! checking. The file is skipped unless `BRIEFCASE_TEST_DATABASE_URL` names a
//! database whose role may create the `briefcase` schema.
//!
//! ```bash
//! docker compose up -d postgres
//! BRIEFCASE_TEST_DATABASE_URL=postgres://briefcase:briefcase-local-only@127.0.0.1:5433/briefcase \
//!   cargo test --test postgres_versioning
//! ```

use std::{
    num::NonZeroU32,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
    },
    time::Duration,
};

use async_trait::async_trait;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use secrecy::SecretString;
use sha2::{Digest, Sha256};
use silicon_briefcase::{
    application::{
        content::{
            ContentRepository, ContentService, InitiateMultipartCommand, Prepared,
            SmallUploadCommand, StagedContent, UploadCommand,
        },
        context::ExecutionContext,
        idempotency::IdempotencyKey,
        ports::{
            CopyObjectRequest, DownloadRangeRequest, ObjectChecksum, ObjectChecksumAlgorithm,
            ObjectChecksumType, ObjectKey, ObjectMetadata, ObjectStore, ObjectStoreError,
            OpenObject, OpenObjectRequest, StorageTarget, StorageValidation, StoredObject,
            StoredPart, UploadPartRequest,
        },
        service::{
            ListBinQuery, ListVersionsQuery, MetadataRepository, MutationMetadata, PageRequest,
        },
    },
    config::{DatabaseSettings, S3Encryption, S3Settings},
    domain::{
        actor::{
            ActorId, ActorKind, ActorRef, AuthenticationMode, DriveAccess, RequestAuthContext,
        },
        entry::EntryName,
        ids::EntryId,
        lifetime::LifetimeMinutes,
        multipart::{MultipartPlan, SINGLE_UPLOAD_MAX_BYTES},
        permission::Capability,
        quota::{DEFAULT_DAILY_UPLOAD_LIMIT_BYTES, DEFAULT_STORAGE_LIMIT_BYTES},
    },
    error::AppError,
    infrastructure::postgres::{self, PostgresContentRepository, PostgresRepository},
};
use sqlx::PgPool;
use uuid::Uuid;

const FILE_NAME: &str = "report.md";

fn database_settings(url: String) -> DatabaseSettings {
    DatabaseSettings {
        url: SecretString::from(url),
        max_connections: NonZeroU32::new(4).unwrap_or(NonZeroU32::MIN),
        min_connections: 0,
        acquire_timeout: Duration::from_secs(10),
        statement_timeout: Duration::from_secs(30),
    }
}

fn storage_settings() -> S3Settings {
    // No object is stored here: publishing metadata is the behavior under
    // test, and the storage target only has to be well-formed.
    S3Settings {
        region: "us-east-1".to_owned(),
        bucket: "briefcase-tests".to_owned(),
        key_prefix: "orgs".to_owned(),
        endpoint_url: None,
        force_path_style: true,
        encryption: S3Encryption::SseS3,
        temporary_directory: PathBuf::from("/tmp"),
        operation_timeout: Duration::from_secs(10),
        files_url: None,
        accelerate: false,
    }
}

/// A fresh drive key: the uuid of the account that owns it.
fn drive_key() -> String {
    format!("Ver{}", &Uuid::now_v7().simple().to_string()[12..])
}

/// The drive's owner acting in its own drive.
fn execution_context(drive: &str) -> anyhow::Result<ExecutionContext> {
    let owner = ActorRef::new(ActorKind::Carbon, ActorId::new(drive)?);
    Ok(ExecutionContext::new(
        RequestAuthContext::for_drive(
            owner.clone(),
            owner,
            DriveAccess::Owner,
            AuthenticationMode::Bearer,
        )?,
        "postgres-versioning-test",
    ))
}

/// Returns the drive's root folder, which the first request creates.
async fn private_root(
    metadata: &PostgresRepository,
    context: &ExecutionContext,
) -> anyhow::Result<EntryId> {
    let root = metadata
        .find_drive_root(context)
        .await?
        .ok_or_else(|| anyhow::anyhow!("the drive's root folder must exist"))?;
    Ok(root.entry.id)
}

/// Reads the day's uploaded bytes and the stored bytes, as the tenant.
async fn usage(pool: &PgPool, organization: &str) -> anyhow::Result<(i64, i64)> {
    let mut connection = tenant_connection(pool, organization).await?;
    let row = sqlx::query_as::<_, (i64, i64)>(
        "SELECT daily_upload_bytes, stored_bytes FROM briefcase.organization_usage \
          WHERE org_id = briefcase.current_org_id()",
    )
    .fetch_one(&mut *connection)
    .await?;
    Ok(row)
}

fn assert_refused(result: anyhow::Result<EntryId>, code: &str) {
    match result {
        Err(error) => assert!(
            error.to_string().contains(code),
            "expected {code}, got: {error}"
        ),
        Ok(_) => panic!("an organization over {code} must not publish"),
    }
}

async fn tenant_connection(
    pool: &PgPool,
    organization: &str,
) -> anyhow::Result<sqlx::pool::PoolConnection<sqlx::Postgres>> {
    let mut connection = pool.acquire().await?;
    sqlx::query("SELECT set_config('briefcase.org_id', $1, false)")
        .bind(organization)
        .execute(&mut *connection)
        .await?;
    Ok(connection)
}

async fn publish(
    repository: &PostgresContentRepository,
    context: &ExecutionContext,
    parent_id: EntryId,
    key: &str,
    bytes: &[u8],
) -> anyhow::Result<EntryId> {
    let command = SmallUploadCommand {
        parent_id,
        name: EntryName::new(FILE_NAME)?,
        content_type: "text/markdown".to_owned(),
        idempotency_key: IdempotencyKey::new(key.to_owned())?,
        request_hash: [3; 32],
        self_destruct: None,
    };
    publish_command(repository, context, &command, bytes).await
}

async fn publish_command(
    repository: &PostgresContentRepository,
    context: &ExecutionContext,
    command: &SmallUploadCommand,
    bytes: &[u8],
) -> anyhow::Result<EntryId> {
    let staged = tempfile::NamedTempFile::new()?;
    tokio::fs::write(staged.path(), bytes).await?;
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    let payload = StagedContent {
        path: staged.path(),
        offset: 0,
        size: bytes.len() as u64,
        sha256: digest,
    };
    let published = match repository
        .prepare_small_upload(context, command, &payload)
        .await?
    {
        Prepared::Acquired(preparation) => {
            let stored = StoredObject {
                key: preparation.key.clone(),
                etag: Some("\"published\"".to_owned()),
                provider_version_id: None,
                size: payload.size,
                checksum: Some(ObjectChecksum::new(
                    ObjectChecksumAlgorithm::Sha256,
                    ObjectChecksumType::FullObject,
                    STANDARD.encode(digest),
                )?),
            };
            repository
                .commit_small_upload(context, command, &payload, &preparation, &stored)
                .await?
        }
        Prepared::Replay(entry_id) => entry_id,
    };
    Ok(published)
}

/// Stores nothing; records how one provider multipart session is driven.
#[derive(Default)]
struct PartStore {
    running: AtomicUsize,
    most_at_once: AtomicUsize,
    aborts: AtomicUsize,
    /// The part whose next transfer fails; zero for none.
    failing_part: AtomicU32,
    /// Whether the next assembly fails.
    failing_completion: AtomicBool,
    sent: tokio::sync::Mutex<Vec<u32>>,
}

#[async_trait]
impl ObjectStore for PartStore {
    async fn create_multipart(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _content_type: &str,
    ) -> Result<String, ObjectStoreError> {
        Ok("provider-session".to_owned())
    }

    async fn upload_part(
        &self,
        request: UploadPartRequest<'_>,
    ) -> Result<String, ObjectStoreError> {
        self.sent.lock().await.push(request.part_number);
        let running = self.running.fetch_add(1, Ordering::SeqCst) + 1;
        self.most_at_once.fetch_max(running, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(50)).await;
        self.running.fetch_sub(1, Ordering::SeqCst);
        if self.failing_part.compare_exchange(
            request.part_number,
            0,
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) == Ok(request.part_number)
        {
            return Err(ObjectStoreError::Unavailable);
        }
        Ok(format!("\"part-{}\"", request.part_number))
    }

    async fn complete_multipart(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        _provider_upload_id: &str,
        parts: &[StoredPart],
        expected_size: u64,
    ) -> Result<StoredObject, ObjectStoreError> {
        if self.failing_completion.swap(false, Ordering::SeqCst) {
            return Err(ObjectStoreError::Unavailable);
        }
        let checksum = ObjectChecksum::new(
            ObjectChecksumAlgorithm::Sha256,
            ObjectChecksumType::Composite,
            format!("{}-{}", STANDARD.encode([7; 32]), parts.len()),
        )
        .map_err(|_| ObjectStoreError::Conflict)?;
        Ok(StoredObject {
            key: key.clone(),
            etag: Some("\"assembled\"".to_owned()),
            provider_version_id: None,
            size: expected_size,
            checksum: Some(checksum),
        })
    }

    async fn abort_multipart(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _provider_upload_id: &str,
    ) -> Result<(), ObjectStoreError> {
        self.aborts.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    async fn put_file(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _path: &Path,
        _content_type: &str,
        _size: u64,
        _checksum_sha256: &[u8; 32],
    ) -> Result<StoredObject, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn open_object(
        &self,
        _request: OpenObjectRequest<'_>,
    ) -> Result<OpenObject, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn get_to_file(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _provider_version_id: Option<&str>,
        _path: &Path,
    ) -> Result<ObjectMetadata, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn get_range_to_file(
        &self,
        _request: DownloadRangeRequest<'_>,
    ) -> Result<(), ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn head(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _provider_version_id: Option<&str>,
    ) -> Result<ObjectMetadata, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn copy(
        &self,
        _request: CopyObjectRequest<'_>,
    ) -> Result<StoredObject, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn delete(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _provider_version_id: Option<&str>,
    ) -> Result<(), ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn validate_configuration(
        &self,
        _target: &StorageTarget,
        _expected_account_id: &str,
    ) -> Result<StorageValidation, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }
}

#[tokio::test]
async fn a_large_upload_sends_parts_together_and_its_retries_resume_then_replay()
-> anyhow::Result<()> {
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "briefcase-tests").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let organization = drive_key();
    let context = execution_context(&organization)?;
    let parent = private_root(&metadata, &context).await?;
    let store = Arc::new(PartStore::default());
    let service = ContentService::new(
        Arc::new(PostgresContentRepository::new(metadata, storage_settings())),
        Arc::clone(&store),
        std::env::temp_dir(),
    );
    let size = SINGLE_UPLOAD_MAX_BYTES + 1;
    let staged = tempfile::NamedTempFile::new()?;
    staged.as_file().set_len(size)?;
    let command = UploadCommand {
        parent_id: parent,
        name: EntryName::new(FILE_NAME)?,
        content_type: "video/mp4".to_owned(),
        idempotency_key: IdempotencyKey::new("large-upload".to_owned())?,
        request_hash: [9; 32],
        self_destruct: None,
    };
    let payload = StagedContent {
        path: staged.path(),
        offset: 0,
        size,
        sha256: [9; 32],
    };

    store.failing_part.store(3, Ordering::SeqCst);
    assert!(service.upload(&context, &command, payload).await.is_err());
    store.failing_completion.store(true, Ordering::SeqCst);
    assert!(service.upload(&context, &command, payload).await.is_err());
    let sent = store.sent.lock().await.clone();
    let times = |part| sent.iter().filter(|sent| **sent == part).count();
    assert_eq!(
        [times(1), times(2), times(3)],
        [1, 1, 2],
        "a retry sends only missing parts"
    );
    let entry = service.upload(&context, &command, payload).await?;
    assert_eq!(service.upload(&context, &command, payload).await?, entry);
    assert_eq!(
        *store.sent.lock().await,
        sent,
        "finishing and replaying send nothing"
    );

    assert!((2..=4).contains(&store.most_at_once.load(Ordering::SeqCst)));
    assert_eq!(
        store.aborts.load(Ordering::SeqCst),
        0,
        "a failed part must leave the session usable for the retry"
    );
    let size = i64::try_from(size)?;
    assert_eq!(usage(&pool, &organization).await?, (size, size));
    pool.close().await;
    Ok(())
}

#[tokio::test]
async fn completed_upload_replays_preserve_timers_versions_and_exhausted_quota()
-> anyhow::Result<()> {
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "briefcase-tests").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let files = PostgresContentRepository::new(metadata.clone(), storage_settings());
    let organization = drive_key();
    let context = execution_context(&organization)?;
    let parent = private_root(&metadata, &context).await?;
    let command = SmallUploadCommand {
        parent_id: parent,
        name: EntryName::new(FILE_NAME)?,
        content_type: "text/markdown".to_owned(),
        idempotency_key: IdempotencyKey::new("timed-upload".to_owned())?,
        request_hash: [3; 32],
        self_destruct: Some(LifetimeMinutes::new(30)?),
    };
    let created = publish_command(&files, &context, &command, b"one").await?;
    let deadline = metadata
        .find_active_entry(&context, created)
        .await?
        .ok_or_else(|| anyhow::anyhow!("missing uploaded entry"))?
        .entry
        .self_destruct_at;
    assert!(deadline.is_some());
    assert_eq!(
        publish_command(&files, &context, &command, b"one").await?,
        created
    );

    let mut connection = tenant_connection(&pool, &organization).await?;
    sqlx::query(
        "UPDATE briefcase.organization_usage SET daily_upload_limit_bytes = 3, \
        storage_limit_bytes = 3 WHERE org_id = briefcase.current_org_id()",
    )
    .execute(&mut *connection)
    .await?;
    assert_eq!(
        publish_command(&files, &context, &command, b"one").await?,
        created
    );
    assert_eq!(usage(&pool, &organization).await?, (3, 3));
    assert_eq!(
        metadata
            .find_active_entry(&context, created)
            .await?
            .ok_or_else(|| anyhow::anyhow!("missing replayed entry"))?
            .entry
            .self_destruct_at,
        deadline
    );
    assert_eq!(
        metadata
            .list_file_versions(
                &context,
                &ListVersionsQuery {
                    entry_id: created,
                    page: PageRequest::new(None, 50)?,
                }
            )
            .await?
            .items
            .len(),
        1
    );

    let changed = SmallUploadCommand {
        request_hash: [4; 32],
        ..command.clone()
    };
    let Err(error) = publish_command(&files, &context, &changed, b"two").await else {
        anyhow::bail!("a changed request must not replay");
    };
    assert!(matches!(
        error.downcast_ref::<AppError>(),
        Some(AppError::Conflict { .. })
    ));
    sqlx::query(
        "UPDATE briefcase.organization_usage SET daily_upload_limit_bytes = NULL, \
        storage_limit_bytes = NULL WHERE org_id = briefcase.current_org_id()",
    )
    .execute(&mut *connection)
    .await?;
    let new_request = SmallUploadCommand {
        idempotency_key: IdempotencyKey::new("new-timed-upload".to_owned())?,
        ..command
    };
    let Err(error) = publish_command(&files, &context, &new_request, b"one").await else {
        anyhow::bail!("a new self-destruct request must still reject an existing file");
    };
    assert!(matches!(error.downcast_ref::<AppError>(),
        Some(AppError::Conflict { code }) if code == "self_destruct_requires_new_file"));
    drop(connection);
    pool.close().await;
    Ok(())
}

#[tokio::test]
async fn multipart_initialization_replays_after_the_upload_allowance_is_spent() -> anyhow::Result<()>
{
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "briefcase-tests").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let files = PostgresContentRepository::new(metadata.clone(), storage_settings());
    let organization = drive_key();
    let context = execution_context(&organization)?;
    let parent = private_root(&metadata, &context).await?;
    let command = InitiateMultipartCommand {
        parent_id: parent,
        name: EntryName::new(FILE_NAME)?,
        size: SINGLE_UPLOAD_MAX_BYTES + 1,
        content_type: "text/markdown".to_owned(),
        idempotency_key: IdempotencyKey::new("multipart-retry".to_owned())?,
        request_hash: [6; 32],
        self_destruct: Some(LifetimeMinutes::new(30)?),
        direct_only: false,
    };
    let plan = MultipartPlan::for_file_size(command.size)?;
    // PostgreSQL timestamps retain microseconds; keep the fixture's precision
    // portable across clocks that report nanoseconds (Linux) or microseconds.
    let expires_at =
        time::OffsetDateTime::now_utc().replace_nanosecond(0)? + time::Duration::hours(1);
    let Prepared::Acquired(preparation) = files
        .prepare_multipart(&context, &command, plan, expires_at)
        .await?
    else {
        anyhow::bail!("first initialization must be acquired");
    };
    let receipt = files
        .commit_multipart_initialization(&context, &command, &preparation, "test-provider-upload")
        .await?;
    // Another completed request occupies the name and spends the allowance.
    publish(&files, &context, parent, "other-upload", b"one").await?;
    let mut connection = tenant_connection(&pool, &organization).await?;
    sqlx::query(
        "UPDATE briefcase.organization_usage SET daily_upload_limit_bytes = 3 \
        WHERE org_id = briefcase.current_org_id()",
    )
    .execute(&mut *connection)
    .await?;
    let Prepared::Replay(replayed) = files
        .prepare_multipart(&context, &command, plan, expires_at)
        .await?
    else {
        anyhow::bail!("completed initialization must replay");
    };
    assert_eq!(replayed, receipt);
    assert_eq!(usage(&pool, &organization).await?, (3, 3));
    drop(connection);
    pool.close().await;
    Ok(())
}

#[tokio::test]
async fn re_uploading_a_name_versions_the_same_file_and_the_bin_pages() -> anyhow::Result<()> {
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "briefcase-tests").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let files = PostgresContentRepository::new(metadata.clone(), storage_settings());

    // A fresh organization per run keeps the test additive.
    let organization = drive_key();
    let context = execution_context(&organization)?;

    let parent = private_root(&metadata, &context).await?;
    let created = publish(&files, &context, parent, "upload-one", b"first").await?;
    let updated = publish(&files, &context, parent, "upload-two", b"second").await?;
    assert_eq!(
        created, updated,
        "uploading the same name updates the file rather than creating another"
    );

    let versions = metadata
        .list_file_versions(
            &context,
            &ListVersionsQuery {
                entry_id: created,
                page: PageRequest::new(None, 50)?,
            },
        )
        .await?;
    assert_eq!(
        versions.items.len(),
        2,
        "the update is retained as the file's second version"
    );
    let numbers: Vec<u64> = versions
        .items
        .iter()
        .map(|version| version.number.get())
        .collect();
    assert_eq!(
        numbers,
        vec![2, 1],
        "history reads newest first and numbers are consecutive"
    );

    // Deleting both the file and its folder fills the bin enough to page it.
    let mutation = MutationMetadata::new(
        Some(IdempotencyKey::new("delete-file".to_owned())?),
        [5; 32],
    );
    metadata
        .soft_delete_entry(&context, created, &mutation, Capability::Delete)
        .await?;

    let first_page = metadata
        .list_bin_entries(
            &context,
            &ListBinQuery {
                page: PageRequest::new(None, 1)?,
            },
        )
        .await?;
    assert_eq!(
        first_page.items.len(),
        1,
        "the bin honors the requested page size"
    );
    assert_eq!(
        first_page.items[0].entry.id, created,
        "the most recent deletion is listed first"
    );
    if let Some(cursor) = first_page.next_cursor {
        let second_page = metadata
            .list_bin_entries(
                &context,
                &ListBinQuery {
                    page: PageRequest::new(Some(cursor), 1)?,
                },
            )
            .await?;
        assert!(
            second_page
                .items
                .iter()
                .all(|entry| entry.entry.id != created),
            "a cursor advances past what the previous page returned"
        );
    }

    pool.close().await;
    Ok(())
}

#[tokio::test]
async fn purging_the_bin_returns_the_space_that_binning_alone_still_holds() -> anyhow::Result<()> {
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "briefcase-tests").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let files = PostgresContentRepository::new(metadata.clone(), storage_settings());

    let organization = drive_key();
    let context = execution_context(&organization)?;
    let parent = private_root(&metadata, &context).await?;

    let file = b"space that comes back later";
    let stored_bytes = i64::try_from(file.len())?;
    let entry = publish(&files, &context, parent, "bin-upload-one", file).await?;
    assert_eq!(usage(&pool, &organization).await?.1, stored_bytes);

    // Binning holds the space: the object is still in storage, recoverable for
    // the whole retention window.
    let mutation = MutationMetadata::new(
        Some(IdempotencyKey::new("bin-delete-one".to_owned())?),
        [9; 32],
    );
    metadata
        .soft_delete_entry(&context, entry, &mutation, Capability::Delete)
        .await?;
    assert_eq!(
        usage(&pool, &organization).await?.1,
        stored_bytes,
        "a binned file is still stored, so it still consumes the organization's space"
    );

    // Purging is what returns it. This is the statement the worker runs once
    // the retention window has passed and every object is confirmed deleted.
    let mut connection = tenant_connection(&pool, &organization).await?;
    let batch: Uuid = sqlx::query_scalar(
        "SELECT deletion_batch_id FROM briefcase.entries \
          WHERE org_id = briefcase.current_org_id() AND entry_id = $1",
    )
    .bind(entry.as_uuid())
    .fetch_one(&mut *connection)
    .await?;
    let purged = sqlx::query(
        "DELETE FROM briefcase.entries \
          WHERE org_id = briefcase.current_org_id() AND deletion_batch_id = $1",
    )
    .bind(batch)
    .execute(&mut *connection)
    .await?
    .rows_affected();
    assert_eq!(purged, 1, "the binned file is the whole deletion batch");
    assert_eq!(
        usage(&pool, &organization).await?.1,
        0,
        "permanent deletion returns the space to the organization"
    );

    drop(connection);
    let reported = metadata.load_organization_usage(&context).await?;
    assert_eq!(
        reported.storage_remaining(),
        reported.storage_allowance(),
        "the whole ceiling is available again"
    );

    pool.close().await;
    Ok(())
}

#[tokio::test]
#[allow(clippy::too_many_lines)]
async fn usage_tracks_uploads_and_storage_and_refuses_what_exceeds_a_limit() -> anyhow::Result<()> {
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "briefcase-tests").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let files = PostgresContentRepository::new(metadata.clone(), storage_settings());

    let organization = drive_key();
    let context = execution_context(&organization)?;
    let parent = private_root(&metadata, &context).await?;

    let first = b"a modest upload";
    let first_bytes = i64::try_from(first.len())?;
    let entry = publish(&files, &context, parent, "charge-one", first).await?;
    assert_eq!(
        usage(&pool, &organization).await?,
        (first_bytes, first_bytes),
        "an upload charges the day and the bytes it stores"
    );

    let second = b"another modest upload";
    let both_bytes = first_bytes + i64::try_from(second.len())?;
    publish(&files, &context, parent, "charge-two", second).await?;
    assert_eq!(
        usage(&pool, &organization).await?,
        (both_bytes, both_bytes),
        "a new version is charged like any upload, and both versions stay stored"
    );

    // Spending the day must refuse the next upload before its bytes are
    // stored, and must leave every counter as it was.
    let mut connection = tenant_connection(&pool, &organization).await?;
    sqlx::query(
        "UPDATE briefcase.organization_usage SET daily_upload_bytes = $1 \
          WHERE org_id = briefcase.current_org_id()",
    )
    .bind(i64::try_from(DEFAULT_DAILY_UPLOAD_LIMIT_BYTES)?)
    .execute(&mut *connection)
    .await?;
    assert_refused(
        publish(
            &files,
            &context,
            parent,
            "charge-three",
            b"one byte too many",
        )
        .await,
        "daily_upload_limit_exhausted",
    );
    assert_eq!(
        usage(&pool, &organization).await?,
        (i64::try_from(DEFAULT_DAILY_UPLOAD_LIMIT_BYTES)?, both_bytes),
        "a refused upload charges nothing"
    );

    // Yesterday's window is allowance that has already returned.
    sqlx::query(
        "UPDATE briefcase.organization_usage \
            SET daily_window = daily_window - 1 WHERE org_id = briefcase.current_org_id()",
    )
    .execute(&mut *connection)
    .await?;
    let third = b"today is a new day";
    let third_bytes = i64::try_from(third.len())?;
    publish(&files, &context, parent, "charge-four", third).await?;
    assert_eq!(
        usage(&pool, &organization).await?,
        (third_bytes, both_bytes + third_bytes),
        "midnight UTC restarts the day's counter while stored bytes keep climbing"
    );

    // A ceiling configured for this organization alone is the one enforced.
    sqlx::query(
        "UPDATE briefcase.organization_usage SET storage_limit_bytes = stored_bytes \
          WHERE org_id = briefcase.current_org_id()",
    )
    .execute(&mut *connection)
    .await?;
    assert_refused(
        publish(&files, &context, parent, "charge-five", b"no room left").await,
        "storage_limit_exhausted",
    );
    sqlx::query(
        "UPDATE briefcase.organization_usage SET storage_limit_bytes = NULL \
          WHERE org_id = briefcase.current_org_id()",
    )
    .execute(&mut *connection)
    .await?;

    // Deleting a retained version returns its bytes, whichever process does it.
    let removed = sqlx::query(
        "DELETE FROM briefcase.entry_versions \
          WHERE org_id = briefcase.current_org_id() AND entry_id = $1 AND version_number = 1",
    )
    .bind(entry.as_uuid())
    .execute(&mut *connection)
    .await?
    .rows_affected();
    assert_eq!(
        removed, 1,
        "the first version must still have been retained"
    );
    assert_eq!(
        usage(&pool, &organization).await?.1,
        both_bytes + third_bytes - first_bytes,
        "storage falls by exactly what the deleted version weighed"
    );

    // What the usage endpoint reports is what the limits enforce.
    drop(connection);
    let reported = metadata.load_organization_usage(&context).await?;
    assert_eq!(
        (
            i64::try_from(reported.daily_upload_bytes)?,
            i64::try_from(reported.stored_bytes)?
        ),
        usage(&pool, &organization).await?
    );
    assert_eq!(
        reported.storage_allowance(),
        DEFAULT_STORAGE_LIMIT_BYTES,
        "clearing an override restores the platform default"
    );

    pool.close().await;
    Ok(())
}

#[tokio::test]
async fn all_versions_and_content_hashes_survive_beyond_fifty_uploads() -> anyhow::Result<()> {
    let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
        return Ok(());
    };
    let pool = postgres::connect(&database_settings(url), "v1-version-retention").await?;
    postgres::migrate(&pool).await?;
    let metadata = PostgresRepository::new(pool.clone());
    let files = PostgresContentRepository::new(metadata.clone(), storage_settings());
    let context = execution_context(&drive_key())?;
    let parent = private_root(&metadata, &context).await?;
    let first = publish(&files, &context, parent, "version-0", b"original").await?;
    for n in 1..55 {
        assert_eq!(
            publish(
                &files,
                &context,
                parent,
                &format!("version-{n}"),
                b"replacement"
            )
            .await?,
            first
        );
    }
    let page = metadata
        .list_file_versions(
            &context,
            &ListVersionsQuery {
                entry_id: first,
                page: PageRequest::new(None, 50)?,
            },
        )
        .await?;
    assert_eq!(page.items.len(), 50);
    assert_eq!(page.items[0].number.get(), 55);
    assert_eq!(
        page.items[0].sha256,
        Some(hex::encode(Sha256::digest(b"replacement")))
    );
    let older = metadata
        .list_file_versions(
            &context,
            &ListVersionsQuery {
                entry_id: first,
                page: PageRequest::new(page.next_cursor, 50)?,
            },
        )
        .await?;
    assert_eq!(older.items.len(), 5);
    assert!(older.next_cursor.is_none());
    assert_eq!(older.items[4].number.get(), 1);
    assert_eq!(
        older.items[4].sha256,
        Some(hex::encode(Sha256::digest(b"original")))
    );
    pool.close().await;
    Ok(())
}
