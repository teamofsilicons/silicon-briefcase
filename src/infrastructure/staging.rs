//! Request bodies on their way in, before Briefcase knows what they are.
//!
//! The first 8 MiB wait in the private temporary directory. A larger body goes
//! on to a staging object in Briefcase's own bucket, part by part, so an
//! upload of any size needs a few scratch files and never the whole body on
//! this copy's disk. All scratch files of a copy share one budget.
//!
//! A staging object is deleted as soon as its request is over. A copy that
//! stops first leaves a row in `briefcase.staged_uploads`, and the worker
//! deletes what that row names.

use std::{io, path::PathBuf, sync::Arc, time::Duration};

use sha2::{Digest as _, Sha256};
use sqlx::PgPool;
use tempfile::TempPath;
use thiserror::Error;
use tokio::{
    fs::File,
    io::{AsyncWriteExt as _, BufWriter},
    sync::{OwnedSemaphorePermit, Semaphore},
    task::JoinSet,
};
use uuid::Uuid;

use crate::{
    application::{
        content::{StagedBytes, StagedContent, StagedObject},
        ports::{
            ObjectKey, ObjectStore, ObjectStoreError, SourceObject, StorageTarget, StoredPart,
            UploadPartRequest,
        },
    },
    config::MIN_TEMPORARY_MIB,
    domain::multipart::{MIB, MULTIPART_MAX_PART_COUNT, MULTIPART_MIN_PART_BYTES},
    shutdown::Stopping,
};

/// Parts of one body sent to storage at once.
const PARTS_IN_FLIGHT: usize = 4;
/// Parts of the first size; later ones grow with the body, so that even the
/// largest one needs fewer than storage allows.
const EVEN_PARTS: u64 = 1_250;
/// How long a body waits for scratch space other requests hold.
const ROOM_WAIT: Duration = Duration::from_secs(45);

/// Failure to stage a body.
#[derive(Debug, Error)]
pub enum StagingError {
    /// The body exceeded its limit.
    #[error("body exceeds its byte limit")]
    TooLarge,
    /// Every scratch file this copy may have is in use.
    #[error("no temporary space is free")]
    Busy,
    /// The private temporary directory failed.
    #[error("temporary storage failed")]
    Io(#[from] io::Error),
    /// Object storage failed.
    #[error("staging storage failed")]
    Storage(#[from] ObjectStoreError),
    /// The staging ledger could not be written.
    #[error("staging ledger failed")]
    Ledger(#[from] sqlx::Error),
}

/// Stages request bodies for one copy of the API.
#[derive(Clone)]
pub struct UploadStaging(Arc<Inner>);

struct Inner {
    objects: Arc<dyn ObjectStore>,
    ledger: PgPool,
    target: StorageTarget,
    directory: PathBuf,
    /// Free scratch space, in MiB.
    room: Arc<Semaphore>,
    largest_part: u64,
    stopping: Stopping,
}

impl UploadStaging {
    /// Stages in `directory`, with `room_mib` of it for all bodies together, and
    /// in objects below `target`.
    #[must_use]
    pub fn new(
        objects: Arc<dyn ObjectStore>,
        ledger: PgPool,
        target: StorageTarget,
        directory: PathBuf,
        room_mib: u32,
        stopping: Stopping,
    ) -> Self {
        let room_mib = room_mib.max(MIN_TEMPORARY_MIB);
        Self(Arc::new(Inner {
            objects,
            ledger,
            target,
            directory,
            room: Arc::new(Semaphore::new(room_mib as usize)),
            largest_part: (u64::from(room_mib) / 4 * MIB).max(MULTIPART_MIN_PART_BYTES),
            stopping,
        }))
    }

    /// Resolves when this copy stops and can take no more of any body.
    pub async fn over(&self) {
        self.0.stopping.uploads_over().await;
    }

    /// Starts a body of at most `maximum` bytes. `expected` is what its sender
    /// announced for the whole request, so that a small one reserves little.
    ///
    /// # Errors
    ///
    /// Returns [`StagingError::Busy`] when no scratch space becomes free.
    pub async fn begin(
        &self,
        maximum: u64,
        expected: Option<u64>,
    ) -> Result<StagingWriter, StagingError> {
        let first = expected
            .map_or(MULTIPART_MIN_PART_BYTES, |expected| {
                expected.div_ceil(MIB).max(1).saturating_mul(MIB)
            })
            .min(MULTIPART_MIN_PART_BYTES);
        let room = self.wait_for_room(first).await?;
        let writer = StagingWriter {
            staging: self.clone(),
            maximum,
            size: 0,
            digest: Sha256::new(),
            scratch: Some(self.scratch(first, room).await?),
            object: None,
            sending: JoinSet::new(),
            sent: Vec::new(),
        };
        if self.0.room.available_permits() < permits(MULTIPART_MIN_PART_BYTES) as usize {
            tracing::error!(
                available = self.0.room.available_permits(),
                "temporary staging room is low after a body began"
            );
        }
        Ok(writer)
    }

    async fn wait_for_room(&self, bytes: u64) -> Result<OwnedSemaphorePermit, StagingError> {
        let requested = permits(bytes);
        let room = Arc::clone(&self.0.room).acquire_many_owned(requested);
        match tokio::time::timeout(ROOM_WAIT, room).await {
            Ok(Ok(room)) => Ok(room),
            Ok(Err(_)) => {
                tracing::error!(
                    requested,
                    available = self.0.room.available_permits(),
                    "temporary staging room is closed"
                );
                Err(StagingError::Busy)
            }
            Err(_) => {
                tracing::error!(
                    requested,
                    available = self.0.room.available_permits(),
                    "temporary staging room timed out"
                );
                Err(StagingError::Busy)
            }
        }
    }

    async fn scratch(
        &self,
        capacity: u64,
        room: OwnedSemaphorePermit,
    ) -> Result<Scratch, StagingError> {
        tokio::fs::create_dir_all(&self.0.directory).await?;
        let (file, path) = tempfile::Builder::new()
            .prefix("briefcase-upload-")
            .tempfile_in(&self.0.directory)?
            .into_parts();
        Ok(Scratch {
            writer: BufWriter::with_capacity(64 * 1024, File::from_std(file)),
            path,
            digest: Sha256::new(),
            size: 0,
            capacity,
            room,
        })
    }
}

fn permits(bytes: u64) -> u32 {
    u32::try_from(bytes.div_ceil(MIB)).unwrap_or(u32::MAX)
}

/// One part of a body on this copy's disk.
struct Scratch {
    writer: BufWriter<File>,
    path: TempPath,
    digest: Sha256,
    size: u64,
    capacity: u64,
    room: OwnedSemaphorePermit,
}

/// A body being received.
pub struct StagingWriter {
    staging: UploadStaging,
    maximum: u64,
    size: u64,
    digest: Sha256,
    /// The part being received; `None` only after a failure.
    scratch: Option<Scratch>,
    object: Option<StagingObject>,
    sending: JoinSet<Result<StoredPart, StagingError>>,
    sent: Vec<StoredPart>,
}

impl StagingWriter {
    /// Takes the next bytes.
    ///
    /// # Errors
    ///
    /// Returns a [`StagingError`] when the body is too large or cannot be kept.
    pub async fn write(&mut self, mut chunk: &[u8]) -> Result<(), StagingError> {
        self.size = self
            .size
            .checked_add(chunk.len() as u64)
            .filter(|size| *size <= self.maximum)
            .ok_or(StagingError::TooLarge)?;
        self.digest.update(chunk);
        while !chunk.is_empty() {
            let scratch = self.scratch.as_mut().ok_or_else(|| {
                tracing::error!("staging writer lost its scratch part");
                StagingError::Busy
            })?;
            let free = scratch.capacity - scratch.size;
            if free == 0 {
                self.next_part().await?;
                continue;
            }
            let taken = usize::try_from(free).map_or(chunk.len(), |free| free.min(chunk.len()));
            let (now, later) = chunk.split_at(taken);
            scratch.writer.write_all(now).await?;
            scratch.digest.update(now);
            scratch.size += taken as u64;
            chunk = later;
        }
        Ok(())
    }

    /// The bytes taken so far.
    #[must_use]
    pub const fn size(&self) -> u64 {
        self.size
    }

    /// Ends the body.
    ///
    /// # Errors
    ///
    /// Returns a [`StagingError`] when its last bytes cannot be kept.
    pub async fn finish(mut self) -> Result<StagedUpload, StagingError> {
        let mut last = self.scratch.take().ok_or_else(|| {
            tracing::error!("staging writer finished without a scratch part");
            StagingError::Busy
        })?;
        let sha256 = std::mem::take(&mut self.digest).finalize().into();
        let size = self.size;
        let Some(mut object) = self.object.take() else {
            // No fsync: the scratch file is deleted after this request either way.
            last.writer.flush().await?;
            return Ok(StagedUpload {
                held: Held::File {
                    path: last.path,
                    _room: last.room,
                },
                size,
                sha256,
            });
        };
        object.send(&mut self.sending, last)?;
        while !self.sending.is_empty() {
            self.reap().await?;
        }
        self.sent.sort_unstable_by_key(|part| part.part_number);
        object.complete(&self.sent, size).await?;
        Ok(StagedUpload {
            held: Held::Object(object),
            size,
            sha256,
        })
    }

    /// Hands the full scratch file to storage and starts the next one.
    async fn next_part(&mut self) -> Result<(), StagingError> {
        let full = self.scratch.take().ok_or_else(|| {
            tracing::error!("staging writer advanced without a scratch part");
            StagingError::Busy
        })?;
        // Only a body longer than its sender announced fills a smaller first part.
        if full.capacity < MULTIPART_MIN_PART_BYTES {
            return Err(StagingError::TooLarge);
        }
        while self.sending.len() >= PARTS_IN_FLIGHT {
            self.reap().await?;
        }
        let capacity = (self.size.div_ceil(EVEN_PARTS).div_ceil(MIB) * MIB)
            .clamp(MULTIPART_MIN_PART_BYTES, self.staging.0.largest_part);
        if self.object.is_none() {
            self.object = Some(StagingObject::open(&self.staging).await?);
        }
        if let Some(object) = self.object.as_mut() {
            object.send(&mut self.sending, full)?;
        }
        // While its own parts are on their way, their space is the next to come free. After
        // that this body holds none, so bodies never wait for each other in a circle.
        let room = loop {
            let room = Arc::clone(&self.staging.0.room);
            if let Ok(room) = room.try_acquire_many_owned(permits(capacity)) {
                break room;
            }
            if self.sending.is_empty() {
                break self.staging.wait_for_room(capacity).await?;
            }
            self.reap().await?;
        };
        self.scratch = Some(self.staging.scratch(capacity, room).await?);
        if self.staging.0.room.available_permits() < permits(MULTIPART_MIN_PART_BYTES) as usize {
            tracing::error!(
                available = self.staging.0.room.available_permits(),
                "temporary staging room is low after a part began"
            );
        }
        Ok(())
    }

    /// Cancels provider writes before the request body is discarded.
    pub(crate) async fn abort(&mut self) {
        drop(self.scratch.take());
        self.sending.abort_all();
        while self.sending.join_next().await.is_some() {}
    }

    /// Waits for one part on its way to storage.
    async fn reap(&mut self) -> Result<(), StagingError> {
        match self.sending.join_next().await {
            Some(Ok(Ok(part))) => self.sent.push(part),
            Some(Ok(Err(error))) => {
                self.sending.abort_all();
                while self.sending.join_next().await.is_some() {}
                return Err(error);
            }
            Some(Err(_)) => {
                self.sending.abort_all();
                while self.sending.join_next().await.is_some() {}
                return Err(StagingError::Storage(ObjectStoreError::Unavailable));
            }
            None => {}
        }
        Ok(())
    }
}

/// A staged body, deleted when it is dropped.
pub struct StagedUpload {
    held: Held,
    size: u64,
    sha256: [u8; 32],
}

enum Held {
    File {
        path: TempPath,
        _room: OwnedSemaphorePermit,
    },
    Object(StagingObject),
}

impl StagedUpload {
    /// Returns the exact received byte count.
    #[must_use]
    pub const fn size(&self) -> u64 {
        self.size
    }

    /// Returns the SHA-256 digest calculated while receiving the stream.
    #[must_use]
    pub const fn sha256(&self) -> &[u8; 32] {
        &self.sha256
    }

    /// The bytes, for the one who stores them.
    #[must_use]
    pub fn content(&self) -> StagedContent<'_> {
        StagedContent {
            bytes: match &self.held {
                Held::File { path, .. } => StagedBytes::File(path),
                Held::Object(object) => StagedBytes::Object(StagedObject {
                    source: SourceObject {
                        target: &object.staging.0.target,
                        key: &object.key,
                        provider_version_id: object.provider_version_id.as_deref(),
                        if_match: object.etag.as_deref(),
                    },
                    part_sha256: &object.part_sha256,
                    part_size: MULTIPART_MIN_PART_BYTES,
                }),
            },
            size: self.size,
            sha256: self.sha256,
        }
    }
}

/// An object of Briefcase's own that holds one body until it is stored.
struct StagingObject {
    staging: UploadStaging,
    staging_id: Uuid,
    key: ObjectKey,
    provider_upload_id: String,
    provider_version_id: Option<String>,
    etag: Option<String>,
    parts: u32,
    /// How many of the first parts have the first size.
    even_parts: usize,
    part_sha256: Vec<[u8; 32]>,
    complete: bool,
}

impl StagingObject {
    /// Writes down the object before anything of it exists, then opens it.
    async fn open(staging: &UploadStaging) -> Result<Self, StagingError> {
        let inner = &staging.0;
        let staging_id = Uuid::new_v4();
        let key = ObjectKey::new(format!("uploads/{staging_id}")).map_err(|error| {
            StagingError::Storage(ObjectStoreError::Internal(anyhow::anyhow!("{error}")))
        })?;
        sqlx::query(
            "INSERT INTO briefcase.staged_uploads \
                (staging_id, bucket_name, storage_region, storage_prefix, object_key) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(staging_id)
        .bind(&inner.target.bucket)
        .bind(&inner.target.region)
        .bind(&inner.target.prefix)
        .bind(key.as_str())
        .execute(&inner.ledger)
        .await?;
        let provider_upload_id = inner
            .objects
            .create_multipart(&inner.target, &key, "application/octet-stream")
            .await?;
        Ok(Self {
            staging: staging.clone(),
            staging_id,
            key,
            provider_upload_id,
            provider_version_id: None,
            etag: None,
            parts: 0,
            even_parts: 0,
            part_sha256: Vec::new(),
            complete: false,
        })
    }

    /// Sends one scratch file as the next part, beside the others.
    fn send(
        &mut self,
        sending: &mut JoinSet<Result<StoredPart, StagingError>>,
        mut scratch: Scratch,
    ) -> Result<(), StagingError> {
        if self.parts >= MULTIPART_MAX_PART_COUNT {
            return Err(StagingError::TooLarge);
        }
        self.parts += 1;
        if scratch.capacity == MULTIPART_MIN_PART_BYTES {
            self.even_parts += 1;
        }
        let part_number = self.parts;
        let staging = self.staging.clone();
        let key = self.key.clone();
        let provider_upload_id = self.provider_upload_id.clone();
        sending.spawn(async move {
            scratch.writer.flush().await?;
            let checksum_sha256: [u8; 32] = scratch.digest.finalize().into();
            let etag = staging
                .0
                .objects
                .upload_part(UploadPartRequest {
                    target: &staging.0.target,
                    key: &key,
                    provider_upload_id: &provider_upload_id,
                    part_number,
                    path: &scratch.path,
                    offset: 0,
                    size: scratch.size,
                    checksum_sha256: &checksum_sha256,
                })
                .await?;
            Ok(StoredPart {
                part_number,
                etag,
                checksum_sha256,
            })
        });
        Ok(())
    }

    async fn complete(&mut self, parts: &[StoredPart], size: u64) -> Result<(), StagingError> {
        let inner = Arc::clone(&self.staging.0);
        let stored = inner
            .objects
            .complete_multipart(
                &inner.target,
                &self.key,
                &self.provider_upload_id,
                parts,
                size,
            )
            .await?;
        self.etag = stored.etag;
        self.provider_version_id = stored.provider_version_id;
        self.part_sha256 = parts
            .iter()
            .take(self.even_parts)
            .map(|part| part.checksum_sha256)
            .collect();
        self.complete = true;
        Ok(())
    }
}

impl Drop for StagingObject {
    fn drop(&mut self) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let inner = Arc::clone(&self.staging.0);
        let staging_id = self.staging_id;
        let key = self.key.clone();
        let provider_upload_id = std::mem::take(&mut self.provider_upload_id);
        let provider_version_id = self.provider_version_id.take();
        let complete = self.complete;
        drop(runtime.spawn(async move {
            if !complete {
                // Its last part may still be arriving, so the row stays for the worker.
                let _ = inner
                    .objects
                    .abort_multipart(&inner.target, &key, &provider_upload_id)
                    .await;
                return;
            }
            let deleted = inner
                .objects
                .delete(&inner.target, &key, provider_version_id.as_deref())
                .await;
            let forgotten = match deleted {
                Ok(()) => sqlx::query("DELETE FROM briefcase.staged_uploads WHERE staging_id = $1")
                    .bind(staging_id)
                    .execute(&inner.ledger)
                    .await
                    .is_ok(),
                Err(_) => false,
            };
            if !forgotten {
                tracing::warn!(
                    event = "staged_upload_left_for_worker",
                    staging_id = %staging_id,
                    "a staged upload waits for the worker to delete it"
                );
            }
        }));
    }
}
