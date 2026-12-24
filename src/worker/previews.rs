//! Durable preview-image generation.

use sqlx::PgPool;
use uuid::Uuid;

use crate::domain::preview::render_svg;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct PreviewStats {
    pub(super) generated: u64,
    pub(super) deferred: u64,
}

#[derive(Debug, sqlx::FromRow)]
struct PendingPreview {
    org_id: String,
    entry_id: Uuid,
    version_id: Uuid,
    name: String,
    content_type: Option<String>,
    size_bytes: Option<i64>,
    extracted_content: Option<String>,
}

/// Generates a bounded batch of preview images from durable metadata and the
/// existing extracted-text projection. It never has to download the source
/// object, so an unavailable bucket cannot prevent interfaces from receiving a
/// useful preview card.
pub(super) async fn run(pool: &PgPool, batch_size: i64) -> Result<PreviewStats, sqlx::Error> {
    let pending = sqlx::query_as::<_, PendingPreview>(
        "SELECT preview.org_id, preview.entry_id, preview.version_id, entry.name, \
                entry.content_type, entry.size_bytes, document.extracted_content \
           FROM briefcase.entry_previews AS preview \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = preview.org_id AND entry.entry_id = preview.entry_id \
      LEFT JOIN briefcase.search_documents AS document \
             ON document.org_id = entry.org_id AND document.entry_id = entry.entry_id \
          WHERE preview.status = 'pending' \
            AND entry.entry_type = 'file' \
            AND entry.deleted_at IS NULL \
            AND preview.version_id = entry.current_version_id \
          ORDER BY preview.updated_at, preview.entry_id \
          LIMIT $1",
    )
    .bind(batch_size)
    .fetch_all(pool)
    .await?;

    let mut stats = PreviewStats::default();
    for preview in pending {
        let size = preview
            .size_bytes
            .and_then(|size| u64::try_from(size).ok());
        let bytes = render_svg(
            &preview.name,
            preview.content_type.as_deref(),
            size,
            preview.extracted_content.as_deref(),
        );
        let updated = sqlx::query(
            "UPDATE briefcase.entry_previews \
                SET status = 'ready', content_type = 'image/svg+xml', image_bytes = $4, \
                    error_code = NULL, generated_at = clock_timestamp() \
              WHERE org_id = $1 AND entry_id = $2 AND version_id = $3 \
                AND status = 'pending'",
        )
        .bind(&preview.org_id)
        .bind(preview.entry_id)
        .bind(preview.version_id)
        .bind(bytes)
        .execute(pool)
        .await?;
        if updated.rows_affected() == 1 {
            stats.generated += 1;
        } else {
            stats.deferred += 1;
        }
    }
    Ok(stats)
}
