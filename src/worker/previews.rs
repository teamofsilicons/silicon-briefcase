//! Durable preview-image generation.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use futures::{StreamExt as _, TryStreamExt as _};
use sqlx::PgPool;
use tracing::warn;
use uuid::Uuid;

use super::extraction::{self, PendingDocument, storage_location};
use crate::{
    application::ports::{DirectReadRequest, ObjectStore, ObjectStoreError, OpenObjectRequest},
    domain::{
        media::{RENDERED_TEXT_TYPES, media_type},
        preview::{
            PREVIEW_HEIGHT, PREVIEW_WIDTH, THUMBNAIL_SOURCE_MAX_BYTES, Thumbnail,
            may_have_thumbnail, render_svg, thumbnail,
        },
    },
    infrastructure::render::{RenderError, RenderFunction, RenderRequest, Rendered},
};

/// Files the render function reads at once.
const RENDERED_AT_ONCE: usize = 4;
/// A pass starts no more of them after this long, so the rest of the maintenance gets its turn.
const RENDER_BUDGET: Duration = Duration::from_secs(60);
/// Tries before a file is left with a card.
const RENDER_ATTEMPTS: i16 = 4;
/// Smaller sound files are light enough as they are.
const LIGHT_COPY_MIN_BYTES: u64 = 1 << 20;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct PreviewStats {
    pub(super) generated: u64,
    pub(super) deferred: u64,
}

#[derive(Debug, sqlx::FromRow)]
struct PendingPreview {
    #[sqlx(flatten)]
    document: PendingDocument,
    version_id: Uuid,
    name: String,
    size_bytes: Option<i64>,
    extracted_content: Option<String>,
    attempts: i16,
    self_destructs: bool,
}

/// What the render function is asked for, by type.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Parts {
    image: bool,
    text: bool,
    sound: bool,
}

fn rendered_parts(content_type: Option<&str>) -> Option<Parts> {
    let media_type = media_type(content_type?);
    let text = RENDERED_TEXT_TYPES.contains(&media_type.as_str());
    let sound = media_type.starts_with("audio/");
    let image = sound || media_type.starts_with("video/") || media_type == "application/pdf";
    (image || text).then_some(Parts { image, text, sound })
}

/// Generates a bounded batch of preview images: a small copy of a photo, read from storage;
/// what the render function shows of a PDF, video or sound; and for every other file a card
/// made from durable metadata and the extracted-text projection, which needs no source object.
/// A file that cannot be read right now stays pending for a later pass.
pub(crate) async fn run<O>(
    pool: &PgPool,
    objects: &O,
    reader: Option<&RenderFunction>,
    batch_size: i64,
) -> Result<PreviewStats, sqlx::Error>
where
    O: ObjectStore + ?Sized,
{
    let pending = sqlx::query_as::<_, PendingPreview>(
        "SELECT preview.org_id, preview.entry_id, preview.version_id, entry.name, \
                entry.content_type, entry.size_bytes, \
                left(document.extracted_content, 24000) AS extracted_content, \
                preview.attempts, entry.self_destruct_at IS NOT NULL AS self_destructs, \
                version.storage_backend, version.storage_config_id, version.bucket_name, \
                version.storage_region, version.storage_prefix, \
                version.storage_encryption_mode, version.storage_kms_key_arn, \
                storage_config.role_arn AS storage_role_arn, \
                storage_config.external_id AS storage_external_id, \
                version.object_key, version.object_version_id \
           FROM briefcase.entry_previews AS preview \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = preview.org_id AND entry.entry_id = preview.entry_id \
           JOIN briefcase.entry_versions AS version \
             ON version.org_id = preview.org_id AND version.entry_id = preview.entry_id \
            AND version.version_id = preview.version_id \
      LEFT JOIN briefcase.organization_storage_configs AS storage_config \
             ON storage_config.org_id = version.org_id \
            AND storage_config.storage_config_id = version.storage_config_id \
      LEFT JOIN briefcase.search_documents AS document \
             ON document.org_id = entry.org_id AND document.entry_id = entry.entry_id \
          WHERE preview.status = 'pending' \
            AND entry.entry_type = 'file' \
            AND entry.deleted_at IS NULL \
            AND preview.version_id = entry.current_version_id \
            AND (preview.attempts = 0 OR preview.updated_at \
                 < clock_timestamp() - interval '5 minutes' * power(4, preview.attempts - 1)) \
          ORDER BY preview.updated_at, preview.entry_id \
          LIMIT $1",
    )
    .bind(batch_size)
    .fetch_all(pool)
    .await?;

    let mut stats = PreviewStats::default();
    let (elsewhere, here): (Vec<_>, Vec<_>) = pending.into_iter().partition(|preview| {
        reader.is_some()
            && preview.attempts < RENDER_ATTEMPTS
            && rendered_parts(preview.document.content_type.as_deref()).is_some()
    });
    if let Some(reader) = reader {
        let started = Instant::now();
        // Once a right is missing, asking for the other files is of no use in this pass.
        let refused = AtomicBool::new(false);
        let refused = &refused;
        let mut done = futures::stream::iter(elsewhere)
            .take_while(|_| {
                std::future::ready(
                    started.elapsed() < RENDER_BUDGET && !refused.load(Ordering::Relaxed),
                )
            })
            .map(|preview| render(pool, objects, reader, preview, refused))
            .buffer_unordered(RENDERED_AT_ONCE);
        while let Some(settled) = done.next().await {
            if settled? {
                stats.generated += 1;
            } else {
                stats.deferred += 1;
            }
        }
    }
    for preview in here {
        let size = preview.size_bytes.and_then(|size| u64::try_from(size).ok());
        let content_type = preview.document.content_type.as_deref();
        let photo = if may_have_thumbnail(content_type, size) {
            let Ok(photo) = read_photo(objects, &preview.document).await else {
                // Behind the others, so photos storage refuses never fill every batch.
                sqlx::query(
                    "UPDATE briefcase.entry_previews SET updated_at = clock_timestamp() \
                      WHERE org_id = $1 AND entry_id = $2 AND status = 'pending'",
                )
                .bind(&preview.document.org_id)
                .bind(preview.document.entry_id)
                .execute(pool)
                .await?;
                stats.deferred += 1;
                continue;
            };
            photo
        } else {
            None
        };
        // The card first, whatever the file: a photo that brings the decoder (and so this
        // process) down has then been dealt with, and is not the next start's first job.
        let card = card(&preview, size, preview.extracted_content.as_deref());
        if rendered_parts(content_type).is_some_and(|parts| parts.text) {
            // Nothing reads it here, or it was tried often enough.
            let mut connection = pool.acquire().await?;
            extraction::settle_rendered(&mut connection, &preview.document, None).await?;
        }
        if settle(pool, &preview, card).await? {
            stats.generated += 1;
        } else {
            stats.deferred += 1;
            continue;
        }
        if let Some(photo) = photo
            && let Ok(Some(small)) = tokio::task::spawn_blocking(move || thumbnail(&photo)).await
        {
            settle(pool, &preview, small).await?;
        }
    }
    Ok(stats)
}

fn card(preview: &PendingPreview, size: Option<u64>, text: Option<&str>) -> Thumbnail {
    Thumbnail {
        content_type: "image/svg+xml",
        bytes: render_svg(
            &preview.name,
            preview.document.content_type.as_deref(),
            size,
            text,
        ),
        width: PREVIEW_WIDTH,
        height: PREVIEW_HEIGHT,
    }
}

/// Has the render function read one file and keeps what it made; `false` when the file is
/// left for a later try or is no longer the current one. `refused` is set when it could not
/// even be asked.
async fn render<O>(
    pool: &PgPool,
    objects: &O,
    reader: &RenderFunction,
    preview: PendingPreview,
    refused: &AtomicBool,
) -> Result<bool, sqlx::Error>
where
    O: ObjectStore + ?Sized,
{
    // Counted before the try, so that a file which never gets to the end is not tried forever.
    sqlx::query(
        "UPDATE briefcase.entry_previews SET attempts = attempts + 1 \
          WHERE org_id = $1 AND entry_id = $2 AND version_id = $3",
    )
    .bind(&preview.document.org_id)
    .bind(preview.document.entry_id)
    .bind(preview.version_id)
    .execute(pool)
    .await?;
    let size = preview.size_bytes.and_then(|size| u64::try_from(size).ok());
    // Only an account can repair the way into its own bucket, and its files must not hold up others.
    let ours = preview.document.storage_role_arn.is_none();
    let rendered = match ask(objects, reader, &preview, size).await {
        Ok(rendered) => rendered,
        Err(error)
            if matches!(error, RenderError::NotAsked(_))
                || (ours && matches!(error, RenderError::NoAccess(_))) =>
        {
            let reason = error.to_string();
            // Our mistake, not the file's: it keeps all its tries, and waits.
            refused.store(true, Ordering::Relaxed);
            sqlx::query(
                "UPDATE briefcase.entry_previews SET attempts = greatest(attempts - 1, 0) \
                  WHERE org_id = $1 AND entry_id = $2 AND version_id = $3 AND status = 'pending'",
            )
            .bind(&preview.document.org_id)
            .bind(preview.document.entry_id)
            .bind(preview.version_id)
            .execute(pool)
            .await?;
            warn!(
                event = "render_refused",
                reason,
                "files wait: Briefcase may not call the render function, or not open its own files"
            );
            return Ok(false);
        }
        Err(error) => {
            let reason = error.to_string();
            warn!(
                event = "render_failed",
                attempt = preview.attempts + 1,
                reason,
                "the render function did not read a file"
            );
            return Ok(false);
        }
    };
    let text = rendered.text.as_deref();
    let image = match rendered.image {
        Some(picture) => Thumbnail {
            content_type: "image/jpeg",
            bytes: picture.bytes,
            width: picture.width,
            height: picture.height,
        },
        None => card(&preview, size, text),
    };

    let mut transaction = pool.begin().await?;
    // The file may have been replaced meanwhile, and its new text must not be this one's.
    let current = sqlx::query(
        "SELECT 1 FROM briefcase.entries \
          WHERE org_id = $1 AND entry_id = $2 AND current_version_id = $3 FOR SHARE",
    )
    .bind(&preview.document.org_id)
    .bind(preview.document.entry_id)
    .bind(preview.version_id)
    .fetch_optional(&mut *transaction)
    .await?;
    if current.is_none() {
        return Ok(false);
    }
    if rendered_parts(preview.document.content_type.as_deref()).is_some_and(|parts| parts.text) {
        extraction::settle_rendered(&mut transaction, &preview.document, text).await?;
    }
    if let Some(copy) = rendered.audio
        && let Ok(bytes) = i64::try_from(copy.size)
        && bytes > 0
    {
        sqlx::query(
            "UPDATE briefcase.entry_previews SET audio_bytes = $4 \
              WHERE org_id = $1 AND entry_id = $2 AND version_id = $3",
        )
        .bind(&preview.document.org_id)
        .bind(preview.document.entry_id)
        .bind(preview.version_id)
        .bind(bytes)
        .execute(&mut *transaction)
        .await?;
    }
    let settled = settle(&mut *transaction, &preview, image).await?;
    transaction.commit().await?;
    Ok(settled)
}

/// Calls the render function for one file. A file in a customer's own bucket gets nothing:
/// its bytes are never handed on.
async fn ask<O>(
    objects: &O,
    reader: &RenderFunction,
    preview: &PendingPreview,
    size: Option<u64>,
) -> Result<Rendered, RenderError>
where
    O: ObjectStore + ?Sized,
{
    let content_type = preview.document.content_type.as_deref();
    let (Some(parts), Some(content_type), Some(size), Some((target, key, version))) = (
        rendered_parts(content_type),
        content_type,
        size,
        storage_location(objects, &preview.document),
    ) else {
        return Ok(Rendered::default());
    };
    let link = objects
        .direct_read(DirectReadRequest {
            target: &target,
            key: &key,
            provider_version_id: version.as_deref(),
            content_type: "application/octet-stream",
            disposition: "attachment",
        })
        .await
        .map_err(|error| RenderError::NoAccess(error.to_string()))?;
    let Some(url) = link else {
        return Ok(Rendered::default());
    };
    // A file that deletes itself leaves nothing behind, so it gets no second object.
    let audio_put = if parts.sound && size >= LIGHT_COPY_MIN_BYTES && !preview.self_destructs {
        objects
            .direct_write(&target, &key.light_copy(), "audio/ogg")
            .await
            .map_err(|error| RenderError::NoAccess(error.to_string()))?
    } else {
        None
    };
    reader
        .read(&RenderRequest {
            url,
            size,
            content_type,
            name: &preview.name,
            image: parts.image,
            text: parts.text,
            audio_put,
        })
        .await
}

/// Stores a preview of the version it was made from; `false` when that is no longer current.
async fn settle(
    pool: impl sqlx::PgExecutor<'_>,
    preview: &PendingPreview,
    image: Thumbnail,
) -> Result<bool, sqlx::Error> {
    sqlx::query(
        "UPDATE briefcase.entry_previews \
            SET status = 'ready', content_type = $5, image_bytes = $4, \
                width = $6, height = $7, \
                error_code = NULL, generated_at = clock_timestamp() \
          WHERE org_id = $1 AND entry_id = $2 AND version_id = $3",
    )
    .bind(&preview.document.org_id)
    .bind(preview.document.entry_id)
    .bind(preview.version_id)
    .bind(image.bytes)
    .bind(image.content_type)
    .bind(i32::try_from(image.width).unwrap_or(i32::MAX))
    .bind(i32::try_from(image.height).unwrap_or(i32::MAX))
    .execute(pool)
    .await
    .map(|updated| updated.rows_affected() == 1)
}

/// Storage could not answer; the preview stays pending.
pub(super) struct Deferred;

/// A stored photo's bytes; `None` when it gets only the card.
pub(super) async fn read_photo<O>(
    objects: &O,
    document: &PendingDocument,
) -> Result<Option<Vec<u8>>, Deferred>
where
    O: ObjectStore + ?Sized,
{
    let Some((target, key, version)) = storage_location(objects, document) else {
        return Ok(None);
    };
    let opened = match objects
        .open_object(OpenObjectRequest {
            target: &target,
            key: &key,
            provider_version_id: version.as_deref(),
            range: None,
        })
        .await
    {
        Ok(opened) => opened,
        Err(ObjectStoreError::NotFound) => return Ok(None),
        Err(_) => return Err(Deferred),
    };
    if opened.total_size > THUMBNAIL_SOURCE_MAX_BYTES {
        return Ok(None);
    }
    opened
        .body
        .try_fold(Vec::new(), |mut file, chunk| async move {
            file.extend_from_slice(&chunk);
            Ok(file)
        })
        .await
        .map(Some)
        .map_err(|_| Deferred)
}
