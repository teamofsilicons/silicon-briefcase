//! Durable Gemini embedding indexing for every stored file.

use futures::{StreamExt as _, TryStreamExt as _};
use sqlx::PgPool;
use tracing::warn;

use super::{extraction::PendingDocument, previews::read_photo};
use crate::{
    application::ports::ObjectStore, domain::media::media_type,
    infrastructure::gemini::GeminiEmbeddingService,
};

/// Files embedded at once.
const EMBEDDED_AT_ONCE: usize = 4;
/// A photo too small to have a small copy is sent as it is.
const MAX_PHOTO_BYTES: i64 = 4 << 20;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct EmbeddingStats {
    pub(super) indexed: u64,
    pub(super) failed: u64,
}

#[derive(Debug, sqlx::FromRow)]
struct PendingEmbedding {
    #[sqlx(flatten)]
    document: PendingDocument,
    version_id: uuid::Uuid,
    filename: String,
    extracted_content: Option<String>,
    size_bytes: i64,
    picture: Option<Vec<u8>>,
    picture_type: Option<String>,
}

/// Embeds one bounded batch of current files whose text and preview are settled.
///
/// A failure is tried again after five minutes, then after twice as long each time, up to a day.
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
        "SELECT document.org_id, \
                document.entry_id, version.version_id, document.filename, entry.content_type, \
                left(document.extracted_content, 24000) AS extracted_content, \
                version.size_bytes, version.storage_backend, \
                version.storage_config_id, version.bucket_name, version.storage_region, \
                version.storage_prefix, version.storage_encryption_mode, \
                version.storage_kms_key_arn, storage_config.role_arn AS storage_role_arn, \
                storage_config.external_id AS storage_external_id, \
                version.object_key, version.object_version_id, \
                preview.image_bytes AS picture, preview.content_type AS picture_type \
           FROM briefcase.search_documents AS document \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = document.org_id AND entry.entry_id = document.entry_id \
           JOIN briefcase.entry_versions AS version \
             ON version.org_id = entry.org_id AND version.entry_id = entry.entry_id \
            AND version.version_id = entry.current_version_id \
           JOIN briefcase.entry_previews AS preview \
             ON preview.org_id = entry.org_id AND preview.entry_id = entry.entry_id \
            AND preview.version_id = entry.current_version_id AND preview.status <> 'pending' \
      LEFT JOIN briefcase.organization_storage_configs AS storage_config \
             ON storage_config.org_id = version.org_id \
            AND storage_config.storage_config_id = version.storage_config_id \
          WHERE document.embedding_status IN ('pending', 'failed') \
            AND (document.embedding_status = 'pending' \
                 OR document.embedding_updated_at IS NULL \
                 OR document.embedding_updated_at < clock_timestamp() \
                    - LEAST(interval '5 minutes' * power(2, LEAST(document.embedding_attempts, 10) - 1), \
                            interval '1 day')) \
            AND document.extraction_status <> 'pending' \
            AND entry.entry_type = 'file' AND entry.deleted_at IS NULL \
          ORDER BY document.updated_at, document.entry_id \
          LIMIT $1",
    )
    .bind(batch_size)
    .fetch_all(pool)
    .await?;

    futures::stream::iter(pending)
        .map(|document| embed(pool, objects, gemini, document))
        .buffer_unordered(EMBEDDED_AT_ONCE)
        .try_fold(EmbeddingStats::default(), |mut stats, indexed| async move {
            if indexed {
                stats.indexed += 1;
            } else {
                stats.failed += 1;
            }
            Ok(stats)
        })
        .await
}

/// Embeds one file by its words or, when it has none, by its picture.
async fn embed<O>(
    pool: &PgPool,
    objects: &O,
    gemini: &GeminiEmbeddingService,
    file: PendingEmbedding,
) -> Result<bool, sqlx::Error>
where
    O: ObjectStore + ?Sized,
{
    let text = file
        .extracted_content
        .as_deref()
        .filter(|text| !text.trim().is_empty());
    let kind = file.document.content_type.as_deref().map(media_type);
    let picture = if text.is_some() {
        None
    } else {
        match (kind.as_deref(), file.picture_type.as_deref(), file.picture) {
            // The waveform of a sound says nothing about it.
            (Some(kind), Some(small @ ("image/jpeg" | "image/png")), Some(bytes))
                if !kind.starts_with("audio/") =>
            {
                Some((small, bytes))
            }
            (Some(kind @ ("image/jpeg" | "image/png")), _, _)
                if file.size_bytes <= MAX_PHOTO_BYTES =>
            {
                read_photo(objects, &file.document)
                    .await
                    .unwrap_or_default()
                    .map(|bytes| (kind, bytes))
            }
            _ => None,
        }
    };
    let embedding = gemini
        .embed_document(
            &file.filename,
            file.document.content_type.as_deref(),
            text,
            picture
                .as_ref()
                .map(|(kind, bytes)| (*kind, bytes.as_slice())),
        )
        .await;
    let (embedding, model) = match embedding {
        Ok(embedding) => (Some(embedding), Some(gemini.model())),
        Err(error) => {
            warn!(
                event = "embedding_request_failed",
                error = %error,
                "Gemini embedding request failed"
            );
            (None, None)
        }
    };
    let indexed = embedding.is_some();
    sqlx::query(
        "UPDATE briefcase.search_documents \
            SET embedding = $3, embedding_model = $4, \
                embedding_version_id = CASE WHEN $6 THEN $5 END, \
                embedding_status = CASE WHEN $6 THEN 'indexed' ELSE 'failed' END, \
                embedding_error_code = CASE WHEN $6 THEN NULL ELSE 'gemini_request_failed' END, \
                embedding_attempts = CASE WHEN $6 THEN 0 ELSE LEAST(embedding_attempts, 100) + 1 END, \
                embedding_updated_at = clock_timestamp() \
          WHERE org_id = $1 AND entry_id = $2 AND embedding_status IN ('pending', 'failed') \
            AND EXISTS (SELECT 1 FROM briefcase.entries AS entry \
                         WHERE entry.org_id = $1 AND entry.entry_id = $2 \
                           AND entry.current_version_id = $5)",
    )
    .bind(&file.document.org_id)
    .bind(file.document.entry_id)
    .bind(embedding)
    .bind(model)
    .bind(file.version_id)
    .bind(indexed)
    .execute(pool)
    .await?;
    Ok(indexed)
}
