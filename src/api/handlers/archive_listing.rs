//! `GET /api/v1/entries/{entry_id}/archive`: what a zip, tar, tar.gz,
//! tar.zst or 7z file holds, listed without extracting anything.
//!
//! The caller needs read access to the file, exactly as for its content.
//! Zip archives are listed from their central directory (ranged reads of the
//! end of the file); tar archives are read as a stream within byte and entry
//! limits; the index of a 7z archive of up to 512 MiB is read in ranges too.
//! Nothing is copied to a disk. The listing reports whether it was cut short.

use std::{
    collections::VecDeque,
    io::{Read, Seek, SeekFrom},
};

use axum::{
    Json,
    extract::{
        Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse as _, Response},
};
use futures::StreamExt as _;
use serde::Deserialize;
use tokio_util::io::{StreamReader, SyncIoBridge};
use uuid::Uuid;

use super::super::{auth::Action, drives, extract, mapping::metadata_error, state::AppState};
use crate::{
    application::{
        archive_listing::{
            self, ArchiveError, ArchiveFormat, ArchiveListing, MAX_LISTED_ENTRIES,
            MAX_SEVEN_ZIP_BYTES, MAX_ZIP_DIRECTORY_BYTES, ZIP_TAIL_BYTES, ZipLocation,
        },
        content::ContentIntent,
        context::ExecutionContext,
        ports::RangeRequest,
    },
    domain::{entry::EntryKind, ids::EntryId},
    error::AppError,
};

/// Listings that read a whole archive (tar streams) or go back and forth in one
/// (7z) run a few at a time; the others wait for a slot.
static LISTING_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

/// Query of an archive listing.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ArchiveQuery {
    /// The most entries to return (1 to 10,000; default 10,000).
    pub(crate) limit: Option<usize>,
}

pub(crate) async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<ArchiveQuery>, QueryRejection>,
) -> Result<Response, AppError> {
    let id = extract::path(path)?;
    let query = extract::query(query)?;
    let limit = query.limit.unwrap_or(MAX_LISTED_ENTRIES);
    if !(1..=MAX_LISTED_ENTRIES).contains(&limit) {
        return Err(AppError::validation("invalid_limit"));
    }
    let context =
        extract::authenticate(&state, &headers, Action::ReadContent, &id.to_string()).await?;
    let entry_id = extract::entry_id(id)?;
    let context = drives::for_entry(&state, context, entry_id).await?;
    let entry = extract::scoped(&context, state.metadata.get_entry(&context, entry_id))
        .await
        .map_err(metadata_error)?;
    let format = (entry.entry.kind == EntryKind::File)
        .then(|| {
            ArchiveFormat::detect(entry.entry.name.as_str(), entry.entry.content_type.as_deref())
        })
        .flatten()
        .ok_or_else(|| {
            AppError::unprocessable(
                "not_an_archive",
                format!(
                    "Briefcase lists zip, tar, tar.gz, tar.zst and 7z files; {} is not one of them.",
                    entry.entry.name.as_str()
                ),
            )
        })?;
    let listing = extract::scoped(&context, async {
        if format == ArchiveFormat::Zip {
            return list_zip(&state, &context, entry_id, limit).await;
        }
        let _slot = LISTING_SLOTS
            .acquire()
            .await
            .map_err(|_| AppError::Internal {
                category: "archive_listing_slots",
            })?;
        if format == ArchiveFormat::SevenZip {
            list_seven_zip(&state, &context, entry_id, limit).await
        } else {
            list_tar(&state, &context, entry_id, format, limit).await
        }
    })
    .await?;
    let mut response = Json(listing).into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}

/// Reads one byte range of the file into memory.
async fn read_range(
    state: &AppState,
    context: &ExecutionContext,
    entry_id: EntryId,
    range: RangeRequest,
) -> Result<(Vec<u8>, u64), AppError> {
    let delivery = state
        .content
        .open_content(context, entry_id, ContentIntent::Render, Some(range))
        .await
        .map_err(empty_as_malformed)?;
    let total = delivery.total_size;
    let mut bytes = Vec::new();
    let mut body = delivery.body;
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| storage_failed())?;
        bytes.extend_from_slice(&chunk);
    }
    Ok((bytes, total))
}

async fn list_zip(
    state: &AppState,
    context: &ExecutionContext,
    entry_id: EntryId,
    limit: usize,
) -> Result<ArchiveListing, AppError> {
    let (tail, total) =
        read_range(state, context, entry_id, RangeRequest::Last(ZIP_TAIL_BYTES)).await?;
    let tail_start = total - tail.len() as u64;
    let directory = match archive_listing::locate_zip_directory(&tail, total).map_err(refused)? {
        ZipLocation::Directory(directory) => directory,
        ZipLocation::Zip64Record(offset) => {
            let record = if offset >= tail_start && offset + 56 <= total {
                let at = usize::try_from(offset - tail_start).map_err(|_| storage_failed())?;
                tail[at..at + 56].to_vec()
            } else {
                read_range(
                    state,
                    context,
                    entry_id,
                    RangeRequest::Between(offset, offset + 55),
                )
                .await?
                .0
            };
            archive_listing::zip64_directory(&record).map_err(refused)?
        }
    };
    let wanted = directory.size.min(MAX_ZIP_DIRECTORY_BYTES);
    let bytes = if wanted == 0 {
        Vec::new()
    } else if directory.offset >= tail_start {
        let at = usize::try_from(directory.offset - tail_start).map_err(|_| storage_failed())?;
        let end = usize::try_from(directory.offset - tail_start + wanted)
            .map_err(|_| storage_failed())?;
        tail.get(at..end).map(<[u8]>::to_vec).unwrap_or_default()
    } else {
        read_range(
            state,
            context,
            entry_id,
            RangeRequest::Between(directory.offset, directory.offset + wanted - 1),
        )
        .await?
        .0
    };
    Ok(archive_listing::zip_entries(
        &bytes,
        directory.entries,
        limit,
    ))
}

async fn list_tar(
    state: &AppState,
    context: &ExecutionContext,
    entry_id: EntryId,
    format: ArchiveFormat,
    limit: usize,
) -> Result<ArchiveListing, AppError> {
    let delivery = state
        .content
        .open_content(context, entry_id, ContentIntent::Render, None)
        .await?;
    let reader = SyncIoBridge::new(StreamReader::new(delivery.body));
    tokio::task::spawn_blocking(move || archive_listing::tar_entries(format, reader, limit))
        .await
        .map_err(|_| AppError::Internal {
            category: "archive_listing",
        })?
        .map_err(refused)
}

async fn list_seven_zip(
    state: &AppState,
    context: &ExecutionContext,
    entry_id: EntryId,
    limit: usize,
) -> Result<ArchiveListing, AppError> {
    let block = RangeRequest::Between(0, BLOCK_BYTES - 1);
    let (first, size) = read_range(state, context, entry_id, block).await?;
    if size > MAX_SEVEN_ZIP_BYTES {
        return Err(refused(ArchiveError::TooLarge {
            limit: MAX_SEVEN_ZIP_BYTES,
        }));
    }
    let mut archive = RangedArchive {
        state: state.clone(),
        context: context.clone(),
        entry_id,
        runtime: tokio::runtime::Handle::current(),
        size,
        position: 0,
        blocks: VecDeque::from([(0, first)]),
        failure: None,
    };
    tokio::task::spawn_blocking(move || {
        let listing = archive_listing::seven_zip_entries(&mut archive, limit);
        match archive.failure {
            Some(failure) => Err(failure),
            None => listing.map_err(refused),
        }
    })
    .await
    .map_err(|_| AppError::Internal {
        category: "archive_listing",
    })?
}

/// Bytes of a 7z archive read at a time, and how many such blocks are kept:
/// its index is a few reads at the end of the file, close to each other.
const BLOCK_BYTES: u64 = 1024 * 1024;
const KEPT_BLOCKS: usize = 4;

/// A stored file read from a blocking thread, in blocks and in any order.
struct RangedArchive {
    state: AppState,
    context: ExecutionContext,
    entry_id: EntryId,
    runtime: tokio::runtime::Handle,
    size: u64,
    position: u64,
    /// The blocks read last, by their place in the file.
    blocks: VecDeque<(u64, Vec<u8>)>,
    /// Why storage could not be read; the archive itself may be fine.
    failure: Option<AppError>,
}

impl RangedArchive {
    fn load(&mut self, block: u64) -> std::io::Result<()> {
        let start = block * BLOCK_BYTES;
        let end = (start + BLOCK_BYTES).min(self.size) - 1;
        let read = self.runtime.block_on(read_range(
            &self.state,
            &self.context,
            self.entry_id,
            RangeRequest::Between(start, end),
        ));
        let failure = match read {
            Ok((bytes, size)) if size == self.size && bytes.len() as u64 == end - start + 1 => {
                self.blocks.truncate(KEPT_BLOCKS - 1);
                self.blocks.push_front((block, bytes));
                return Ok(());
            }
            // Another version took its place in the meantime.
            Ok(_) => AppError::conflict("version_conflict"),
            Err(error) => error,
        };
        self.failure = Some(failure);
        Err(std::io::Error::other("the archive could not be read"))
    }
}

impl Read for RangedArchive {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.position >= self.size || buffer.is_empty() {
            return Ok(0);
        }
        let block = self.position / BLOCK_BYTES;
        if !self.blocks.iter().any(|(held, _)| *held == block) {
            self.load(block)?;
        }
        let offset = usize::try_from(self.position % BLOCK_BYTES).unwrap_or(usize::MAX);
        let bytes = self
            .blocks
            .iter()
            .find(|(held, _)| *held == block)
            .and_then(|(_, bytes)| bytes.get(offset..))
            .unwrap_or_default();
        let taken = bytes.len().min(buffer.len());
        buffer[..taken].copy_from_slice(&bytes[..taken]);
        self.position += taken as u64;
        Ok(taken)
    }
}

impl Seek for RangedArchive {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let position = match to {
            SeekFrom::Start(position) => Some(position),
            SeekFrom::End(offset) => self.size.checked_add_signed(offset),
            SeekFrom::Current(offset) => self.position.checked_add_signed(offset),
        };
        self.position =
            position.ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
        Ok(self.position)
    }
}

fn refused(error: ArchiveError) -> AppError {
    match error {
        ArchiveError::Malformed(reason) => AppError::unprocessable(
            "archive_unreadable",
            format!(
                "The file is not a readable archive of its kind ({reason}); download it to inspect it."
            ),
        ),
        ArchiveError::Encrypted => AppError::unprocessable(
            "archive_encrypted",
            "The archive's list of contents is encrypted; download it and open it with its password.",
        ),
        ArchiveError::TooLarge { limit } => AppError::unprocessable(
            "archive_too_large_to_list",
            format!(
                "Briefcase lists archives of this kind up to {} MiB; download it to see its contents.",
                limit / (1024 * 1024)
            ),
        ),
    }
}

fn empty_as_malformed(error: AppError) -> AppError {
    match error {
        AppError::RangeNotSatisfiable { .. } => refused(ArchiveError::Malformed("empty_file")),
        other => other,
    }
}

const fn storage_failed() -> AppError {
    AppError::DependencyUnavailable {
        dependency: "object_storage",
    }
}
