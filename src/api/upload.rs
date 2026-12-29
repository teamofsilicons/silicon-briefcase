//! Streaming of request bodies into bounded staging.

use axum::{
    body::Body,
    extract::multipart::{Field, MultipartError},
    http::{HeaderMap, header},
};
use futures::StreamExt as _;
use thiserror::Error;

use crate::infrastructure::staging::{StagedUpload, StagingError, UploadStaging};

/// Classified upload-staging failure.
#[derive(Debug, Error)]
pub enum StageUploadError {
    /// Multipart framing was malformed or interrupted.
    #[error("multipart upload stream is invalid")]
    Multipart(#[source] MultipartError),
    /// HTTP request-body streaming failed.
    #[error("request body stream failed")]
    Body(#[source] axum::Error),
    /// The body ended before the size its sender announced.
    #[error("request body is shorter than announced")]
    Incomplete,
    /// This copy stops before the body can be complete.
    #[error("this copy is stopping")]
    Stopping,
    /// The body was too large or could not be kept.
    #[error(transparent)]
    Staging(#[from] StagingError),
}

/// Streams an octet-stream request body of `length` bytes into staging.
///
/// # Errors
///
/// Returns a classified staging error when the body exceeds its length or its
/// stream or staging fails.
pub async fn stage_body(
    body: Body,
    staging: &UploadStaging,
    length: u64,
) -> Result<StagedUpload, StageUploadError> {
    unless_stopping(staging, async {
        let mut writer = staging.begin(length, Some(length)).await?;
        let mut stream = body.into_data_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(error) => {
                    writer.abort().await;
                    return Err(StageUploadError::Body(error));
                }
            };
            if let Err(error) = writer.write(&chunk).await {
                writer.abort().await;
                return Err(error.into());
            }
        }
        if writer.size() != length {
            writer.abort().await;
            return Err(StageUploadError::Incomplete);
        }
        Ok(writer.finish().await?)
    })
    .await
}

/// Streams one multipart file field into staging. `expected` is the size of
/// the whole request, when its sender announced it.
///
/// # Errors
///
/// Returns a classified staging error when the field exceeds the limit or its
/// stream or staging fails.
pub async fn stage_multipart_field(
    mut field: Field<'_>,
    staging: &UploadStaging,
    maximum_bytes: u64,
    expected: Option<u64>,
) -> Result<StagedUpload, StageUploadError> {
    unless_stopping(staging, async {
        let mut writer = staging.begin(maximum_bytes, expected).await?;
        loop {
            let chunk = match field.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(error) => {
                    writer.abort().await;
                    return Err(StageUploadError::Multipart(error));
                }
            };
            if let Err(error) = writer.write(&chunk).await {
                writer.abort().await;
                return Err(error.into());
            }
        }
        Ok(writer.finish().await?)
    })
    .await
}

/// Receives a body, or gives it up while there is still time to say so. What
/// arrived of it is deleted with the future.
async fn unless_stopping(
    staging: &UploadStaging,
    receive: impl Future<Output = Result<StagedUpload, StageUploadError>>,
) -> Result<StagedUpload, StageUploadError> {
    tokio::select! {
        biased;
        () = staging.over() => Err(StageUploadError::Stopping),
        received = receive => received,
    }
}

/// The size a request announced, which its connection then holds it to.
#[must_use]
pub fn announced_length(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(header::CONTENT_LENGTH)?
        .to_str()
        .ok()?
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use std::{sync::Arc, time::Duration};

    use axum::body::Body;
    use bytes::Bytes;
    use sha2::{Digest as _, Sha256};
    use sqlx::postgres::PgPoolOptions;

    use super::{StageUploadError, stage_body};
    use crate::{
        api::memory_store::MemoryStore,
        application::{
            content::StagedBytes,
            ports::{ObjectKey, StorageTarget},
        },
        domain::{
            multipart::{MIB, MULTIPART_MIN_PART_BYTES},
            storage::EncryptionMode,
        },
        infrastructure::{
            postgres,
            staging::{StagingError, UploadStaging},
        },
    };

    fn staging(
        store: &MemoryStore,
        directory: &std::path::Path,
        ledger: sqlx::PgPool,
        room_mib: u32,
    ) -> UploadStaging {
        let target = StorageTarget {
            bucket: "bucket".to_owned(),
            region: "us-east-1".to_owned(),
            prefix: "staging".to_owned(),
            role_arn: None,
            external_id: None,
            encryption: EncryptionMode::SseS3,
            kms_key_arn: None,
        };
        UploadStaging::new(
            Arc::new(store.clone()),
            ledger,
            target,
            directory.to_owned(),
            room_mib,
            crate::shutdown::Stopping::default(),
        )
    }

    /// A pool nothing may use: what stays on this disk needs no database.
    fn no_ledger() -> anyhow::Result<sqlx::PgPool> {
        Ok(PgPoolOptions::new().connect_lazy("postgres://unused@127.0.0.1:9/unused")?)
    }

    #[tokio::test]
    async fn a_small_body_is_hashed_and_stays_on_this_disk() -> anyhow::Result<()> {
        let directory = tempfile::tempdir()?;
        let store = MemoryStore::default();
        let staging = staging(&store, directory.path(), no_ledger()?, 32);
        let staged = stage_body(Body::from("briefcase"), &staging, 9).await?;

        assert_eq!(staged.size(), 9);
        assert_eq!(
            hex::encode(staged.sha256()),
            "645274c37697db3f009b17b5d2ff88437f6b63089618d39d424c6998088151da"
        );
        assert!(matches!(staged.content().bytes, StagedBytes::File(path) if path.exists()));
        assert_eq!(store.held(), Vec::<String>::new());
        drop(staged);
        assert_eq!(std::fs::read_dir(directory.path())?.count(), 0);
        Ok(())
    }

    #[tokio::test]
    async fn rejects_the_first_chunk_over_the_limit() -> anyhow::Result<()> {
        let directory = tempfile::tempdir()?;
        let staging = staging(&MemoryStore::default(), directory.path(), no_ledger()?, 32);
        let result = stage_body(Body::from("oversized"), &staging, 4).await;

        assert!(matches!(
            result,
            Err(StageUploadError::Staging(StagingError::TooLarge))
        ));
        Ok(())
    }

    #[tokio::test]
    async fn a_body_shorter_than_announced_is_refused() -> anyhow::Result<()> {
        let directory = tempfile::tempdir()?;
        let staging = staging(&MemoryStore::default(), directory.path(), no_ledger()?, 32);
        let result = stage_body(Body::from("half"), &staging, 8).await;
        assert!(matches!(result, Err(StageUploadError::Incomplete)));
        assert_eq!(std::fs::read_dir(directory.path())?.count(), 0);
        Ok(())
    }

    #[tokio::test]
    async fn bodies_larger_than_the_scratch_space_go_through_storage() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
            return Ok(());
        };
        let ledger = postgres::test_pool(&url).await?;
        let directory = tempfile::tempdir()?;
        let store = MemoryStore::default();
        let staging = staging(&store, directory.path(), ledger.clone(), 32);
        // Five bodies at once, together eight times what their copy may keep on disk.
        let length = 50 * MIB + 17;
        let bodies = (0..5_u8).map(|body| {
            let staging = staging.clone();
            let directory = directory.path().to_owned();
            async move {
                let chunk = |index: u64| {
                    let size = usize::try_from((length - index * 100_000).min(100_000))?;
                    let fill = u8::try_from(index % 251)? ^ body;
                    anyhow::Ok(Bytes::from(vec![fill; size]))
                };
                let chunks = (0..length.div_ceil(100_000))
                    .map(chunk)
                    .collect::<anyhow::Result<Vec<_>>>()?;
                let whole = chunks.concat();
                let stream = futures::stream::iter(chunks.into_iter().map(Ok::<_, std::io::Error>));
                let staged = stage_body(Body::from_stream(stream), &staging, length).await?;
                let on_disk = std::fs::read_dir(&directory)?
                    .filter_map(|file| file.ok()?.metadata().ok())
                    .map(|file| file.len())
                    .sum::<u64>();
                assert!(on_disk <= 32 * MIB, "{on_disk}");
                assert_eq!(staged.size(), length);
                let digest: [u8; 32] = Sha256::digest(&whole).into();
                assert_eq!(*staged.sha256(), digest);
                let part = usize::try_from(MULTIPART_MIN_PART_BYTES)?;
                let StagedBytes::Object(object) = staged.content().bytes else {
                    anyhow::bail!("a large body stayed on this disk");
                };
                let parts: Vec<[u8; 32]> = whole
                    .chunks(part)
                    .map(|part| Sha256::digest(part).into())
                    .collect();
                assert_eq!(object.part_sha256, parts);
                anyhow::Ok((object.source.key.clone(), whole, staged))
            }
        });
        let staged = futures::future::try_join_all(bodies).await?;
        let waiting = "SELECT count(*) FROM briefcase.staged_uploads WHERE object_key = ANY($1)";
        let keys: Vec<String> = staged
            .iter()
            .map(|(key, _, _): &(ObjectKey, _, _)| key.as_str().to_owned())
            .collect();
        for (key, whole, _) in &staged {
            assert!(store.object(key).is_some_and(|held| held == *whole));
        }
        let rows: i64 = sqlx::query_scalar(waiting)
            .bind(&keys)
            .fetch_one(&ledger)
            .await?;
        assert_eq!(
            rows, 5,
            "a copy that stops now leaves a trace for the worker"
        );
        drop(staged);
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let rows: i64 = sqlx::query_scalar(waiting)
                    .bind(&keys)
                    .fetch_one(&ledger)
                    .await?;
                if rows == 0 {
                    return anyhow::Ok(());
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await??;
        assert!(store.held().is_empty(), "{:?}", store.held());
        assert_eq!(std::fs::read_dir(directory.path())?.count(), 0);
        ledger.close().await;
        Ok(())
    }
}
