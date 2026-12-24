//! Durable Gemini embedding indexing for every stored file.

use futures::StreamExt as _;
use sqlx::PgPool;
use tracing::warn;

use crate::{
    application::ports::{ObjectKey, ObjectStore, OpenObjectRequest, StorageTarget},
    domain::storage::EncryptionMode,
    infrastructure::gemini::GeminiEmbeddingService,
};

/// Inline files up to four MiB so PDFs, images, and other supported formats
/// receive a multimodal signal. Larger files still receive a metadata/text
/// embedding and remain searchable.
const MAX_INLINE_BYTES: usize = 4 << 20;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct EmbeddingStats {
    pub(super) indexed: u64,
    pub(super) failed: u64,
    pub(super) deferred: u64,
}

#[derive(Debug, sqlx::FromRow)]
struct PendingEmbedding {
    org_id: String,
    testing_environment_id: Option<uuid::Uuid>,
    entry_id: uuid::Uuid,
    version_id: uuid::Uuid,
    filename: String,
    content_type: Option<String>,
    extracted_content: Option<String>,
    size_bytes: i64,
    storage_backend: String,
    storage_config_id: Option<uuid::Uuid>,
    bucket_name: String,
    storage_region: String,
    storage_prefix: String,
    storage_encryption_mode: String,
    storage_kms_key_arn: Option<String>,
    storage_role_arn: Option<String>,
    object_key: String,
    object_version_id: Option<String>,
}

/// Embeds one bounded batch of current files.
pub(super) async fn run<O>(
    pool: &PgPool,
    objects: &O,
    gemini: &GeminiEmbeddingService,
    batch_size: i64,
) -> Result<EmbeddingStats, sqlx::Error>
where
    O: ObjectStore + ?Sized,
{
    let pending = sqlx::query_as::<_, PendingEmbedding>(
        "SELECT document.org_id, organization.testing_environment_id, \
                document.entry_id, version.version_id, document.filename, entry.content_type, \
                document.extracted_content, version.size_bytes, version.storage_backend, \
                version.storage_config_id, version.bucket_name, version.storage_region, \
                version.storage_prefix, version.storage_encryption_mode, \
                version.storage_kms_key_arn, storage_config.role_arn AS storage_role_arn, \
                version.object_key, version.object_version_id \
           FROM briefcase.search_documents AS document \
           JOIN briefcase.organizations AS organization \
             ON organization.org_id = document.org_id \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = document.org_id AND entry.entry_id = document.entry_id \
           JOIN briefcase.entry_versions AS version \
             ON version.org_id = entry.org_id AND version.entry_id = entry.entry_id \
            AND version.version_id = entry.current_version_id \
      LEFT JOIN briefcase.organization_storage_configs AS storage_config \
             ON storage_config.org_id = version.org_id \
            AND storage_config.storage_config_id = version.storage_config_id \
          WHERE document.embedding_status IN ('pending', 'failed') \
            AND (document.embedding_status = 'pending' \
                 OR document.embedding_updated_at IS NULL \
                 OR document.embedding_updated_at < clock_timestamp() - interval '5 minutes') \
            AND entry.entry_type = 'file' AND entry.deleted_at IS NULL \
          ORDER BY document.updated_at, document.entry_id \
          LIMIT $1",
    )
    .bind(batch_size)
    .fetch_all(pool)
    .await?;

    let mut stats = EmbeddingStats::default();
    for document in pending {
        let inline_bytes = if document.size_bytes >= 0
            && usize::try_from(document.size_bytes)
                .is_ok_and(|size| size <= MAX_INLINE_BYTES)
        {
            read_inline(objects, &document).await
        } else {
            None
        };
        match gemini
            .embed_document(
                &document.filename,
                document.content_type.as_deref(),
                document.extracted_content.as_deref(),
                inline_bytes.as_deref(),
            )
            .await
        {
            Ok(embedding) => {
                sqlx::query(
                    "UPDATE briefcase.search_documents \
                        SET embedding = $3, embedding_model = $4, embedding_version_id = $5, \
                            embedding_status = 'indexed', embedding_error_code = NULL, \
                            embedding_updated_at = clock_timestamp() \
                      WHERE org_id = $1 AND entry_id = $2 AND embedding_status IN ('pending', 'failed')",
                )
                .bind(&document.org_id)
                .bind(document.entry_id)
                .bind(embedding)
                .bind(gemini.model())
                .bind(document.version_id)
                .execute(pool)
                .await?;
                stats.indexed += 1;
            }
            Err(error) => {
                warn!(
                    event = "embedding_request_failed",
                    error = %error,
                    "Gemini embedding request failed"
                );
                sqlx::query(
                    "UPDATE briefcase.search_documents \
                        SET embedding = NULL, embedding_model = NULL, embedding_version_id = NULL, \
                            embedding_status = 'failed', embedding_error_code = 'gemini_request_failed', \
                            embedding_updated_at = clock_timestamp() \
                      WHERE org_id = $1 AND entry_id = $2 AND embedding_status = 'pending'",
                )
                .bind(&document.org_id)
                .bind(document.entry_id)
                .execute(pool)
                .await?;
                stats.failed += 1;
            }
        }
    }
    Ok(stats)
}

async fn read_inline<O>(objects: &O, document: &PendingEmbedding) -> Option<Vec<u8>>
where
    O: ObjectStore + ?Sized,
{
    let (target, key) = storage_location(document)?;
    let opened = objects
        .open_object(OpenObjectRequest {
            target: &target,
            key: &key,
            provider_version_id: document.object_version_id.as_deref(),
            range: None,
        })
        .await
        .ok()?;
    if opened.total_size > u64::try_from(MAX_INLINE_BYTES).ok()? {
        return None;
    }
    let mut bytes = Vec::with_capacity(usize::try_from(opened.total_size).ok()?);
    let mut body = opened.body;
    while let Some(chunk) = body.next().await {
        let chunk = chunk.ok()?;
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_INLINE_BYTES {
            return None;
        }
    }
    Some(bytes)
}

fn storage_location(document: &PendingEmbedding) -> Option<(StorageTarget, ObjectKey)> {
    let encryption = match document.storage_encryption_mode.as_str() {
        "sse_s3" if document.storage_kms_key_arn.is_none() => EncryptionMode::SseS3,
        "sse_kms" if document.storage_kms_key_arn.is_some() => EncryptionMode::SseKms,
        _ => return None,
    };
    let (role_arn, external_id) = match document.storage_backend.as_str() {
        "platform" if document.storage_config_id.is_none() => (None, None),
        "organization" if document.storage_config_id.is_some() => (
            Some(document.storage_role_arn.clone()?),
            Some(super::storage_external_id(
                &document.org_id,
                document.testing_environment_id,
            )?),
        ),
        _ => return None,
    };
    let key = ObjectKey::new(document.object_key.clone()).ok()?;
    Some((
        StorageTarget {
            bucket: document.bucket_name.clone(),
            region: document.storage_region.clone(),
            prefix: document.storage_prefix.clone(),
            role_arn,
            external_id,
            encryption,
            kms_key_arn: document.storage_kms_key_arn.clone(),
        },
        key,
    ))
}
