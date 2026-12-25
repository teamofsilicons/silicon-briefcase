//! Moving file bytes straight between this machine and storage.
//!
//! Briefcase authorizes every transfer and hands out short-lived links; the
//! bytes themselves do not pass through it. Whoever holds a link holds the
//! file, so nothing here sends a credential along with one or repeats one in
//! an error.

use std::{
    collections::HashMap,
    io::{ErrorKind, Read, SeekFrom},
    ops::Range,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use reqwest::{
    RequestBuilder, Response, StatusCode,
    header::{CONTENT_LENGTH, CONTENT_RANGE, ETAG, HeaderMap, HeaderName, LOCATION, RANGE},
};
use serde::{Deserialize, de::DeserializeOwned};
use sha2::{Digest as _, Sha256};
use tokio::{
    io::{AsyncReadExt as _, AsyncSeekExt as _, AsyncWriteExt as _},
    task::{JoinError, JoinSet},
};
use tokio_util::io::ReaderStream;
use url::Url;
use uuid::Uuid;

use super::content::ContentStream;
use crate::{
    client::{Client, PARTS_AT_ONCE},
    config::is_loopback,
    error::{ApiError, Error, Result, io, transport},
    requests::{ByteRange, UploadSource},
};

const MIB: u64 = 1024 * 1024;
/// Larger files are sent to storage in parts of at least this size.
const MIN_PART_BYTES: u64 = 8 * MIB;
/// Files of this size and more are read from storage in several ranges at once.
pub(super) const RANGED_BYTES: u64 = 32 * MIB;
const RANGES: u64 = 4;
/// Tries without any progress before a transfer is given up.
const TRIES: u32 = 3;
/// A connection that stays silent this long is replaced.
const STALLED: Duration = Duration::from_secs(30);

fn pause(tries: u32) -> tokio::time::Sleep {
    tokio::time::sleep(Duration::from_millis(500) * 2_u32.pow(tries))
}

/// Accepts a link to storage: https, or this machine for tests.
fn storage_url(value: &str) -> Result<Url> {
    Url::parse(value)
        .ok()
        .filter(|url| url.scheme() == "https" || (url.scheme() == "http" && is_loopback(url)))
        .ok_or_else(|| {
            Error::Protocol("Briefcase named a storage address that does not use https".into())
        })
}

fn linked(response: &Response) -> Result<Url> {
    storage_url(&text(response, &LOCATION).unwrap_or_default())
}

fn text(response: &Response, name: &HeaderName) -> Option<String> {
    let value = response.headers().get(name)?;
    value.to_str().ok().map(ToOwned::to_owned)
}

/// What storage answered instead of doing what was asked, without its link.
fn storage_refusal(what: &str, response: Response) -> Error {
    let reason = format!("storage answered {} {what}", response.status());
    match response.error_for_status() {
        Err(source) => Error::Transport {
            reason,
            source: source.without_url(),
        },
        Ok(_) => Error::Protocol(reason),
    }
}

fn joined<T>(result: std::result::Result<T, JoinError>) -> T {
    match result {
        Ok(value) => value,
        Err(error) => std::panic::resume_unwind(error.into_panic()),
    }
}

// ---- reading ------------------------------------------------------------------

/// Where the bytes of an open file read can be asked for again.
#[derive(Clone)]
pub(super) struct Stored {
    client: Client,
    /// The read Briefcase answered with `link`.
    ask: Url,
    signed_in: bool,
    link: Url,
    etag: String,
}

/// Why a range stopped before its end.
enum Stop {
    /// Worth another try from the byte it got to.
    Again(Error),
    Final(Error),
}

impl Client {
    /// Turns the answer to a file read into its bytes, following the one link
    /// to storage it may be. `signed_in` says whether the read carried the
    /// configured bearer; the link never does.
    pub(super) async fn content(
        &self,
        response: Response,
        range: Option<ByteRange>,
        signed_in: bool,
    ) -> Result<ContentStream> {
        if response.status() != StatusCode::TEMPORARY_REDIRECT {
            return Self::successful(response).await.map(ContentStream::new);
        }
        let ask = response.url().clone();
        let link = linked(&response)?;
        if let Ok(stored) = self.read_link(link.clone(), range).await
            && stored.status().is_success()
        {
            let etag = text(&stored, &ETAG);
            let mut stream = ContentStream::new(stored);
            stream.stored = etag.map(|etag| Stored {
                client: self.clone(),
                ask,
                signed_in,
                link,
                etag,
            });
            return Ok(stream);
        }
        // A network that does not let storage through, or a range past the end:
        // Briefcase serves the first itself and explains the second.
        let mut relayed = ask;
        let query = relayed.query().unwrap_or_default();
        let query = query.replace("direct=true", "direct=false");
        relayed.set_query(Some(&query));
        let response = Self::send(self.file_request(relayed, range, signed_in)).await?;
        Self::successful(response).await.map(ContentStream::new)
    }

    pub(super) async fn successful(response: Response) -> Result<Response> {
        if response.status().is_success() {
            Ok(response)
        } else {
            Err(Self::refusal(response).await)
        }
    }

    async fn read_link(&self, link: Url, range: Option<ByteRange>) -> Result<Response> {
        let mut request = self.files.get(link).timeout(self.transfer_timeout());
        if let Some(range) = range {
            request = request.header(RANGE, range.header_value());
        }
        Self::send(request).await
    }
}

impl Stored {
    /// Fills `file` with the `size` bytes `opened` starts to deliver, the
    /// later ranges on connections of their own.
    pub(super) async fn write(self, opened: Response, file: Replacement, size: u64) -> Result<u64> {
        let step = size.div_ceil(RANGES);
        let file = Arc::new(file);
        let mut opened = Some(opened);
        let mut ranges = JoinSet::new();
        for start in (0..RANGES).map(|index| index * step) {
            let range = start..size.min(start + step);
            let file = Arc::clone(&file);
            ranges.spawn(self.clone().fetch(opened.take(), file, range, size));
        }
        while let Some(range) = ranges.join_next().await {
            if let Err(error) = joined(range) {
                ranges.shutdown().await;
                return Err(error);
            }
        }
        tokio::fs::rename(&file.temporary, &file.destination)
            .await
            .map_err(|error| file.failed(error))?;
        Ok(size)
    }

    async fn fetch(
        mut self,
        mut opened: Option<Response>,
        destination: Arc<Replacement>,
        mut range: Range<u64>,
        size: u64,
    ) -> Result<()> {
        // The response already open waits for nobody: storage would close it.
        let slots = Arc::clone(&self.client.parts);
        let _slot = match opened {
            Some(_) => None,
            None => slots.acquire_owned().await.ok(),
        };
        let local = |error| destination.failed(error);
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .open(&destination.temporary)
            .await
            .map_err(local)?;
        file.seek(SeekFrom::Start(range.start))
            .await
            .map_err(local)?;
        let mut tries = 0;
        while !range.is_empty() {
            let before = range.start;
            let response = match opened.take() {
                Some(response) => Ok(response),
                None => self.open(&range, size).await,
            };
            let stopped = match response {
                Ok(response) => copy(response, &mut file, &mut range, local).await,
                Err(stop) => Err(stop),
            };
            match stopped {
                Ok(()) => {}
                Err(Stop::Final(error)) => return Err(error),
                Err(Stop::Again(error)) => {
                    tries = if range.start > before { 1 } else { tries + 1 };
                    if tries > TRIES {
                        return Err(error);
                    }
                    pause(tries).await;
                }
            }
        }
        file.flush().await.map_err(local)
    }

    /// Asks storage for `range` of exactly the version this read began with.
    async fn open(&mut self, range: &Range<u64>, size: u64) -> std::result::Result<Response, Stop> {
        let last = range.end - 1;
        let wanted = Some(ByteRange::inclusive(range.start, last));
        let read = self.client.read_link(self.link.clone(), wanted).await;
        let mut response = read.map_err(Stop::Again)?;
        if response.status() == StatusCode::FORBIDDEN {
            self.link = self.fresh_link().await?;
            let read = self.client.read_link(self.link.clone(), wanted).await;
            response = read.map_err(Stop::Again)?;
        }
        if response.status() != StatusCode::PARTIAL_CONTENT {
            let what = "to a range of the file";
            return Err(Stop::Again(storage_refusal(what, response)));
        }
        let expected = format!("bytes {}-{last}/{size}", range.start);
        if text(&response, &ETAG).as_ref() != Some(&self.etag)
            || text(&response, &CONTENT_RANGE) != Some(expected)
        {
            return Err(Stop::Final(changed()));
        }
        Ok(response)
    }

    async fn fresh_link(&self) -> std::result::Result<Url, Stop> {
        let ask = self
            .client
            .file_request(self.ask.clone(), None, self.signed_in);
        let response = Client::send(ask).await.map_err(Stop::Again)?;
        match response.status() {
            StatusCode::TEMPORARY_REDIRECT => linked(&response).map_err(Stop::Final),
            // Only another version can be small enough for Briefcase to serve itself.
            status if status.is_success() => Err(Stop::Final(changed())),
            status if status.is_server_error() => Err(Stop::Again(Client::refusal(response).await)),
            _ => Err(Stop::Final(Client::refusal(response).await)),
        }
    }
}

/// Copies `range` out of a response that starts at its first byte, moving the
/// start along with what was written.
async fn copy(
    mut response: Response,
    file: &mut tokio::fs::File,
    range: &mut Range<u64>,
    local: impl Fn(std::io::Error) -> Error,
) -> std::result::Result<(), Stop> {
    while !range.is_empty() {
        let chunk = match tokio::time::timeout(STALLED, response.chunk()).await {
            Ok(Ok(Some(chunk))) => chunk,
            Ok(Err(error)) => return Err(Stop::Again(transport(error))),
            Ok(Ok(None)) | Err(_) => {
                let reason = "storage stopped in the middle of the file".to_owned();
                return Err(Stop::Again(Error::Protocol(reason)));
            }
        };
        let left = usize::try_from(range.end - range.start).unwrap_or(usize::MAX);
        let chunk = &chunk[..chunk.len().min(left)];
        file.write_all(chunk)
            .await
            .map_err(|error| Stop::Final(local(error)))?;
        range.start += chunk.len() as u64;
    }
    Ok(())
}

fn changed() -> Error {
    Error::from(ApiError {
        status: StatusCode::PRECONDITION_FAILED.as_u16(),
        code: "file_changed".to_owned(),
        message:
            "The file changed while it was being downloaded; nothing was saved. Download it again"
                .to_owned(),
        hint: None,
        request_id: None,
        retry_after: None,
        unsatisfied_range_length: None,
    })
}

/// A file written next to its destination, which it replaces once complete.
pub(super) struct Replacement {
    temporary: PathBuf,
    destination: PathBuf,
}

impl Replacement {
    /// Makes room for `size` bytes beside `path`, or returns `None` where only
    /// writing in place works: a device, a pipe, a folder that takes no new file.
    pub(super) async fn beside(path: &Path, size: u64) -> Option<Self> {
        let existing = tokio::fs::metadata(path).await.ok();
        let in_place = match &existing {
            Some(existing) => !existing.is_file() || existing.permissions().readonly(),
            // A symbolic link to nothing yet.
            None => tokio::fs::symlink_metadata(path).await.is_ok(),
        };
        if in_place {
            return None;
        }
        // Through a symbolic link, so the link itself stays.
        let destination = tokio::fs::canonicalize(path).await;
        let destination = destination.unwrap_or_else(|_| path.to_owned());
        let name = format!(".briefcase-download-{}", Uuid::new_v4());
        let temporary = destination.with_file_name(name);
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .await
            .ok()?;
        let replacement = Self {
            temporary,
            destination,
        };
        file.set_len(size).await.ok()?;
        if let Some(existing) = existing {
            file.set_permissions(existing.permissions()).await.ok()?;
        }
        Some(replacement)
    }

    fn failed(&self, error: std::io::Error) -> Error {
        io(self.destination.display().to_string(), error)
    }
}

impl Drop for Replacement {
    fn drop(&mut self) {
        // After a rename there is nothing left under this name.
        let _ = std::fs::remove_file(&self.temporary);
    }
}

// ---- sending ------------------------------------------------------------------

/// What a file is made of: its size, and the SHA-256 of the whole and of every
/// part it is sent in, read in one pass.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileHashes {
    /// Bytes in the file.
    pub size: u64,
    /// SHA-256 of the whole file, in lowercase hexadecimal.
    pub sha256: String,
    /// SHA-256 of every part in order, in lowercase hexadecimal.
    pub part_sha256: Vec<String>,
}

impl FileHashes {
    /// Reads the bytes once and hashes them.
    ///
    /// # Errors
    ///
    /// Returns an I/O error when the file cannot be read.
    pub async fn of(source: UploadSource) -> Result<Self> {
        let hashes = tokio::task::spawn_blocking(move || match source {
            UploadSource::Bytes(bytes) => hash(bytes.as_slice(), bytes.len() as u64)
                .map_err(|error| io("the upload's bytes", error)),
            UploadSource::File(path) => std::fs::File::open(&path)
                .and_then(|file| {
                    let size = file.metadata()?.len();
                    hash(file, size)
                })
                .map_err(|error| io(path.display().to_string(), error)),
        });
        joined(hashes.await)
    }
}

/// The part size of the contract: a thousandth of the file in whole MiB,
/// between 8 MiB and 5 GiB.
fn part_size(size: u64) -> u64 {
    (size.div_ceil(1_000).div_ceil(MIB) * MIB).clamp(MIN_PART_BYTES, 5 * 1024 * MIB)
}

fn hash(mut reader: impl Read, size: u64) -> std::io::Result<FileHashes> {
    let part_size = part_size(size);
    let (mut whole, mut part) = (Sha256::new(), Sha256::new());
    let (mut size, mut filled) = (0_u64, 0_u64);
    let mut part_sha256 = Vec::new();
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        let room = usize::try_from(part_size - filled).unwrap_or(usize::MAX);
        let room = room.min(buffer.len());
        let count = match reader.read(&mut buffer[..room]) {
            Ok(count) => count,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let data = &buffer[..count];
        // Side by side: without SHA instructions, hashing is the slow half of reading.
        std::thread::scope(|scope| {
            scope.spawn(|| whole.update(data));
            part.update(data);
        });
        size += count as u64;
        filled += count as u64;
        if filled == part_size || (count == 0 && (filled > 0 || size == 0)) {
            part_sha256.push(format!("{:x}", part.finalize_reset()));
            filled = 0;
        }
        if count == 0 {
            return Ok(FileHashes {
                size,
                sha256: format!("{:x}", whole.finalize()),
                part_sha256,
            });
        }
    }
}

#[derive(Deserialize)]
struct Links {
    part_size: u64,
    parts: Vec<PartLink>,
}

#[derive(Deserialize)]
struct PartLink {
    part_number: u32,
    url: String,
    headers: HashMap<String, String>,
}

/// Whether these bytes go to storage in parts: more than one part's worth that
/// can be read again, which a pipe or standard input cannot.
pub(super) async fn sent_in_parts(source: &UploadSource) -> bool {
    match source {
        UploadSource::Bytes(bytes) => bytes.len() as u64 > MIN_PART_BYTES,
        UploadSource::File(path) => tokio::fs::metadata(path)
            .await
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() > MIN_PART_BYTES),
    }
}

impl Client {
    /// Repeats one call until Briefcase answers that the file is stored,
    /// sending the parts it reports missing in between. A lost answer, a
    /// refused part and an expired link are all just parts still missing.
    ///
    /// Returns `None` when the bytes have to go through Briefcase instead:
    /// this drive takes no direct uploads, storage cannot be reached from
    /// here, or an earlier attempt under this key ended without a file.
    pub(super) async fn send_directly<T: DeserializeOwned>(
        &self,
        source: &Arc<UploadSource>,
        hashes: &FileHashes,
        ask: impl Fn() -> RequestBuilder,
    ) -> Result<Option<T>> {
        let mut missing = usize::MAX;
        let mut tries = 0;
        let mut lost = None;
        loop {
            let mut progress = false;
            let failure = match Self::send(ask()).await {
                Ok(response) if response.status() == StatusCode::ACCEPTED => {
                    let links: Links = Self::decode_json(response).await?;
                    // Progress is what storage holds by now, not what was sent.
                    progress = links.parts.len() < missing;
                    missing = missing.min(links.parts.len());
                    let (sent, failure) = self.send_parts(source, hashes, links).await?;
                    if let Some(Error::Transport { source, .. }) = &failure
                        && source.is_connect()
                        && sent == 0
                        && missing == hashes.part_sha256.len()
                    {
                        return Ok(None);
                    }
                    lost = None;
                    failure
                }
                Ok(response) if response.status().is_success() => {
                    return Self::decode_json(response).await.map(Some);
                }
                Ok(response) => {
                    let error = Self::refusal(response).await;
                    match (error.status(), error.code()) {
                        (
                            _,
                            Some(
                                "direct_upload_unavailable"
                                | "multipart_expired"
                                | "multipart_not_completable",
                            ),
                        ) => return Ok(None),
                        (Some(502..=504), _) => lost = Some(error),
                        // The call whose answer was lost is still storing the file.
                        (_, Some("metadata_conflict")) if lost.is_some() => {}
                        _ => return Err(error),
                    }
                    None
                }
                Err(error) => {
                    lost = Some(error);
                    None
                }
            };
            tries = if progress { 0 } else { tries + 1 };
            if tries > TRIES {
                return Err(failure.or(lost).unwrap_or_else(|| {
                    Error::Protocol("storage took every part, yet some are still missing".into())
                }));
            }
            if failure.is_some() || tries > 0 {
                pause(tries).await;
            }
        }
    }

    /// Sends missing parts, a few at a time, and says how many arrived and
    /// what stopped the rest.
    async fn send_parts(
        &self,
        source: &Arc<UploadSource>,
        hashes: &FileHashes,
        links: Links,
    ) -> Result<(usize, Option<Error>)> {
        let part_size = part_size(hashes.size);
        let mut parts = links.parts.into_iter();
        let mut running = JoinSet::new();
        let (mut sent, mut failure) = (0, None);
        loop {
            // After a failure the parts under way finish and the rest wait for fresh links.
            while failure.is_none()
                && running.len() < PARTS_AT_ONCE
                && let Some(part) = parts.next()
            {
                let start = u64::from(part.part_number.saturating_sub(1)) * part_size;
                if links.part_size != part_size || part.part_number == 0 || start >= hashes.size {
                    return Err(Error::Protocol(
                        "Briefcase asked for parts this file does not have".into(),
                    ));
                }
                let range = start..hashes.size.min(start + part_size);
                running.spawn(self.clone().send_part(Arc::clone(source), part, range));
            }
            match running.join_next().await.map(joined) {
                None => return Ok((sent, failure)),
                Some(Ok(())) => sent += 1,
                Some(Err(error @ Error::Transport { .. })) => failure = Some(error),
                Some(Err(error)) => return Err(error),
            }
        }
    }

    async fn send_part(
        self,
        source: Arc<UploadSource>,
        part: PartLink,
        range: Range<u64>,
    ) -> Result<()> {
        let _slot = self.parts.acquire().await;
        let url = storage_url(&part.url)?;
        let length = range.end - range.start;
        let mut headers = HeaderMap::try_from(&part.headers)
            .map_err(|_| Error::Protocol("Briefcase named an invalid storage header".into()))?;
        headers.insert(CONTENT_LENGTH, length.into());
        let body = match &*source {
            UploadSource::Bytes(bytes) => {
                let at = |offset| usize::try_from(offset).unwrap_or(usize::MAX);
                let part = bytes.get(at(range.start)..at(range.end));
                part.unwrap_or_default().to_vec().into()
            }
            UploadSource::File(path) => {
                let local = |error| io(path.display().to_string(), error);
                let mut file = tokio::fs::File::open(path).await.map_err(local)?;
                file.seek(SeekFrom::Start(range.start))
                    .await
                    .map_err(local)?;
                reqwest::Body::wrap_stream(ReaderStream::with_capacity(
                    file.take(length),
                    256 * 1024,
                ))
            }
        };
        let request = self
            .files
            .put(url)
            .headers(headers)
            .body(body)
            .timeout(self.transfer_timeout());
        let response = Self::send(request).await?;
        if response.status().is_success() {
            return Ok(());
        }
        let advice = if response.status() == StatusCode::BAD_REQUEST {
            "; if the file changed while it was being sent, upload it again"
        } else {
            ""
        };
        let what = format!("to part {} of the upload{advice}", part.part_number);
        Err(storage_refusal(&what, response))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_are_cut_the_way_briefcase_cuts_them() {
        assert_eq!(part_size(1), 8 * MIB);
        assert_eq!(part_size(8_000 * MIB), 8 * MIB);
        assert_eq!(part_size(8_000 * MIB + 1), 9 * MIB);
        assert_eq!(part_size(5 * 1024 * 1024 * MIB), 5 * 1024 * MIB);

        let bytes = vec![7; 8 * 1024 * 1024 + 1];
        let hashes = hash(bytes.as_slice(), bytes.len() as u64).unwrap();
        let digest = |bytes: &[u8]| format!("{:x}", Sha256::digest(bytes));
        assert_eq!(hashes.sha256, digest(&bytes));
        let (first, last) = bytes.split_at(8 * 1024 * 1024);
        assert_eq!(hashes.part_sha256, [digest(first), digest(last)]);
    }
}
