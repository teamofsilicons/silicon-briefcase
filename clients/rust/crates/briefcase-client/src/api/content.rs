//! Uploading bytes, reading them back, and file versions.

use std::{path::Path, sync::Arc};

use reqwest::{
    Method,
    multipart::{Form, Part},
};
use tokio::io::AsyncWriteExt as _;
use uuid::Uuid;

use super::direct::{self, FileHashes, RANGED_BYTES, Replacement, Stored};
use crate::{
    client::{Client, IdempotencyKey},
    error::{Error, Result, io, transport},
    models::{ArchiveListing, Entry, FileVersionPage},
    requests::{ByteRange, Destination, Upload, UploadSource},
};

/// A file's bytes, arriving as they are read.
pub struct ContentStream {
    response: reqwest::Response,
    content_type: Option<String>,
    content_length: Option<u64>,
    content_range: Option<String>,
    /// Set when the bytes come from storage; holds a link, so never shown.
    pub(super) stored: Option<Stored>,
}

impl std::fmt::Debug for ContentStream {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ContentStream")
            .field("content_type", &self.content_type)
            .field("content_length", &self.content_length)
            .field("content_range", &self.content_range)
            .finish_non_exhaustive()
    }
}

impl ContentStream {
    /// Wraps a successful response for streaming.
    pub(crate) fn new(response: reqwest::Response) -> Self {
        let header = |name: reqwest::header::HeaderName| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(ToOwned::to_owned)
        };
        Self {
            content_type: header(reqwest::header::CONTENT_TYPE),
            content_length: response.content_length(),
            content_range: header(reqwest::header::CONTENT_RANGE),
            response,
            stored: None,
        }
    }

    /// Returns the media type Briefcase served the bytes as.
    #[must_use]
    pub fn content_type(&self) -> Option<&str> {
        self.content_type.as_deref()
    }

    /// Returns the length of this response, when it is known.
    #[must_use]
    pub const fn content_length(&self) -> Option<u64> {
        self.content_length
    }

    /// Returns the `Content-Range` of a partial response.
    #[must_use]
    pub fn content_range(&self) -> Option<&str> {
        self.content_range.as_deref()
    }

    /// Reads the next chunk, or `None` at the end of the body.
    ///
    /// # Errors
    ///
    /// Returns a transport error when the stream breaks mid-file.
    pub async fn chunk(&mut self) -> Result<Option<Vec<u8>>> {
        self.response
            .chunk()
            .await
            .map(|chunk| chunk.map(|bytes| bytes.to_vec()))
            .map_err(transport)
    }

    /// Reads the whole body into memory.
    ///
    /// # Errors
    ///
    /// Returns a transport error when the stream breaks mid-file.
    pub async fn bytes(self) -> Result<Vec<u8>> {
        Ok(self.response.bytes().await.map_err(transport)?.to_vec())
    }

    /// Writes the whole body to a local file, returning the bytes written.
    ///
    /// The file replaces `path` only when complete. A large one that comes
    /// straight from storage arrives in several ranges at once.
    ///
    /// # Errors
    ///
    /// Returns an I/O error when the file cannot be written, a transport
    /// error when the stream breaks mid-file, and `file_changed` when a large
    /// file is replaced in storage while its ranges arrive.
    pub async fn write_to_file(mut self, path: impl AsRef<Path>) -> Result<u64> {
        let path = path.as_ref();
        if self.content_range.is_none()
            && let Some(size) = self.content_length.filter(|size| *size >= RANGED_BYTES)
            && let Some(stored) = self.stored.take()
            && let Some(file) = Replacement::beside(path, size).await
        {
            return stored.write(self.response, file, size).await;
        }
        let display = path.display().to_string();
        // What was there stays until all of the new file is.
        let replacement = Replacement::beside(path, 0).await;
        let target = replacement.as_ref().map_or(path, Replacement::temporary);
        let mut file = tokio::fs::File::create(target)
            .await
            .map_err(|error| io(display.clone(), error))?;
        let mut written = 0_u64;
        while let Some(chunk) = self.chunk().await? {
            file.write_all(&chunk)
                .await
                .map_err(|error| io(display.clone(), error))?;
            written += chunk.len() as u64;
        }
        file.flush()
            .await
            .map_err(|error| io(display.clone(), error))?;
        if let Some(replacement) = replacement {
            replacement.finish().await?;
        }
        Ok(written)
    }
}

impl Client {
    /// Uploads a file of any supported size.
    ///
    /// A file of more than 8 MiB is hashed first and its bytes go straight to
    /// storage, several parts at once. Repeating the call with the same
    /// `idempotency_key` sends only the parts still missing.
    ///
    /// Uploading a name an active file already carries publishes that file's
    /// next version and returns the same entry; the history keeps the complete
    /// immutable history.
    ///
    /// # Errors
    ///
    /// Returns an error when the destination is not writable, the file is not
    /// readable locally, the drive's daily upload allowance is spent
    /// (`daily_upload_limit_exhausted`, retryable after the reported delay), or
    /// its storage is full (`storage_limit_exhausted`). The bytes count against
    /// the drive they land in, whoever uploads them.
    pub async fn upload(&self, upload: &Upload) -> Result<Entry> {
        if direct::sent_in_parts(&upload.source).await {
            let hashes = FileHashes::of(upload.source.clone()).await?;
            return self.upload_hashed(upload, &hashes).await;
        }
        let key = upload.idempotency_key.clone();
        self.upload_relayed(upload, &key.unwrap_or_else(IdempotencyKey::random))
            .await
    }

    /// [`Client::upload`] for a file that was already hashed, so a caller that
    /// needs the hash itself reads the file once.
    ///
    /// # Errors
    ///
    /// The same as [`Client::upload`]. A file that changed since it was hashed
    /// is refused rather than stored half old, half new.
    pub async fn upload_hashed(&self, upload: &Upload, hashes: &FileHashes) -> Result<Entry> {
        let key = upload.idempotency_key.clone();
        let key = key.unwrap_or_else(IdempotencyKey::random);
        if hashes.part_sha256.len() > 1 && direct::sent_in_parts(&upload.source).await {
            let (parent_id, drive, path) = match &upload.destination {
                Destination::Id(id) => (Some(id), None, None),
                Destination::Path { drive, path } => (None, drive.as_ref(), Some(path)),
            };
            let body = serde_json::json!({
                "parent_id": parent_id,
                "drive": drive,
                "path": path.filter(|path| !path.is_empty()),
                "name": upload.file_name,
                "content_type": upload.content_type,
                "size": hashes.size,
                "sha256": hashes.sha256,
                "part_sha256": hashes.part_sha256,
                "self_destruct_minutes": upload.self_destruct_minutes,
            });
            let url = self.api_url(&["uploads", "direct"])?;
            let ask = || {
                self.request(Method::POST, url.clone())
                    .header("idempotency-key", key.as_str())
                    .json(&body)
                    .timeout(self.transfer_timeout())
            };
            let source = Arc::new(upload.source.clone());
            match self.send_directly(&source, hashes, ask).await {
                Ok(Some(entry)) => return Ok(entry),
                Ok(None) => {}
                // The key names an attempt that ended without a file, so it needs another name.
                Err(error)
                    if matches!(
                        error.code(),
                        Some("multipart_expired" | "multipart_not_completable")
                    ) =>
                {
                    let again = IdempotencyKey::new(format!("{}-again", key.as_str()))?;
                    return self.upload_relayed(upload, &again).await;
                }
                Err(error) => return Err(error),
            }
        }
        self.upload_relayed(upload, &key).await
    }

    /// Sends the bytes through Briefcase in one request.
    async fn upload_relayed(&self, upload: &Upload, key: &IdempotencyKey) -> Result<Entry> {
        let content_type = upload
            .content_type
            .clone()
            .unwrap_or_else(|| "application/octet-stream".to_owned());
        let mut part = match &upload.source {
            UploadSource::Bytes(bytes) => Part::bytes(bytes.clone()),
            UploadSource::File(path) => {
                let file = tokio::fs::File::open(path)
                    .await
                    .map_err(|error| io(path.display().to_string(), error))?;
                Part::stream(reqwest::Body::wrap_stream(
                    tokio_util::io::ReaderStream::new(file),
                ))
            }
        };
        part = part
            .file_name(upload.file_name.clone())
            .mime_str(&content_type)
            .map_err(|error| Error::Configuration(format!("invalid content type: {error}")))?;

        let mut form = match &upload.destination {
            Destination::Id(id) => Form::new().text("parent_id", id.to_string()),
            Destination::Path { drive, path } => {
                let mut form = Form::new();
                if let Some(drive) = drive {
                    form = form.text("drive", drive.clone());
                }
                // Without a folder the file goes to the top of the drive.
                if !path.is_empty() {
                    form = form.text("path", path.clone());
                }
                form
            }
        };
        if let Some(minutes) = upload.self_destruct_minutes {
            form = form.text("self_destruct_minutes", minutes.to_string());
        }
        let form = form.part("file", part);

        let request = self
            .request(Method::POST, self.api_url(&["uploads"])?)
            .header("idempotency-key", key.as_str())
            .multipart(form)
            .timeout(self.transfer_timeout());
        self.receive_json(request).await
    }

    /// Opens a file's bytes for reading, optionally one range of them.
    ///
    /// Briefcase checks the caller's access, then the bytes of a file of 1 MiB
    /// or more come straight from storage over a short-lived link that is
    /// followed without any credential.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the file is not visible to the caller,
    /// and a range error when the requested range lies past the end.
    pub async fn read_content(
        &self,
        entry_id: Uuid,
        range: Option<ByteRange>,
    ) -> Result<ContentStream> {
        let mut url = self.api_url(&["entries", &entry_id.to_string(), "content"])?;
        url.set_query(Some("direct=true"));
        self.open_content(url, range).await
    }

    /// Opens a file's bytes as an attachment.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the file is not visible to the caller.
    pub async fn download(&self, entry_id: Uuid) -> Result<ContentStream> {
        let mut url = self.api_url(&["entries", &entry_id.to_string(), "download"])?;
        url.set_query(Some("direct=true"));
        self.open_content(url, None).await
    }

    /// Opens the authenticated generated preview image for a file.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the file is not visible to the caller or
    /// has no preview yet.
    pub async fn preview(&self, entry_id: Uuid) -> Result<ContentStream> {
        let url = self.api_url(&["entries", &entry_id.to_string(), "preview"])?;
        self.open_content(url, None).await
    }

    /// Downloads a file straight to a local path, returning the bytes written.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the file is not visible, and an I/O
    /// error when the local file cannot be written.
    pub async fn download_to_file(&self, entry_id: Uuid, path: impl AsRef<Path>) -> Result<u64> {
        self.download(entry_id).await?.write_to_file(path).await
    }

    /// Opens the bytes at an address: the drive owner's `c:`/`si:` id or uuid
    /// and the file's path in that drive. Follows one `308` when the owner's id
    /// moved.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when nothing readable sits at that path, or
    /// when the path names a folder rather than a file.
    pub async fn read_content_at(&self, owner: &str, path: &str) -> Result<ContentStream> {
        self.open_address(owner, path, "disposition=inline&direct=true")
            .await
    }

    /// Opens what sits at an address as an attachment, in one trip: a file's
    /// bytes, or a folder as a `tar.zst` archive, served as `application/zstd`.
    /// Files are always served as `application/octet-stream`.
    ///
    /// # Errors
    ///
    /// Returns a not-found error when nothing readable sits at that path.
    pub async fn download_at(&self, owner: &str, path: &str) -> Result<ContentStream> {
        self.open_address(owner, path, "disposition=attachment&direct=true")
            .await
    }

    async fn open_address(&self, owner: &str, path: &str, query: &str) -> Result<ContentStream> {
        let response = self
            .resolve_address(owner, path, |client, mut url| {
                url.set_query(Some(query));
                client.file_request(url, None, true)
            })
            .await?;
        self.content(response, None, true).await
    }

    /// Lists what an archive file holds without extracting it (zip, tar,
    /// tar.gz, tar.zst, 7z), up to `limit` entries (at most 10,000).
    ///
    /// # Errors
    ///
    /// Returns a not-found error when the file is not visible, and
    /// `not_an_archive`, `archive_unreadable`, `archive_encrypted` or
    /// `archive_too_large_to_list` when Briefcase cannot list it.
    pub async fn archive_contents(
        &self,
        entry_id: Uuid,
        limit: Option<u32>,
    ) -> Result<ArchiveListing> {
        let mut url = self.api_url(&["entries", &entry_id.to_string(), "archive"])?;
        if let Some(limit) = limit {
            url.query_pairs_mut()
                .append_pair("limit", &limit.to_string());
        }
        let request = self
            .request(Method::GET, url)
            .timeout(self.transfer_timeout());
        self.receive_json(request).await
    }

    pub(super) async fn open_content(
        &self,
        url: url::Url,
        range: Option<ByteRange>,
    ) -> Result<ContentStream> {
        let response = Self::send(self.file_request(url, range, true)).await?;
        self.content(response, range, true).await
    }

    /// Lists a file's retained versions, newest first.
    ///
    /// # Errors
    ///
    /// Returns an error when the file is not visible to the caller.
    pub async fn versions(&self, entry_id: Uuid) -> Result<FileVersionPage> {
        self.versions_page(entry_id, None).await
    }

    /// Continues through the complete retained version history.
    ///
    /// # Errors
    /// Returns visibility, cursor, or transport errors.
    pub async fn versions_page(
        &self,
        entry_id: Uuid,
        cursor: Option<&str>,
    ) -> Result<FileVersionPage> {
        let url = self.api_url(&["entries", &entry_id.to_string(), "versions"])?;
        let mut request = self
            .request(Method::GET, url)
            .timeout(self.request_timeout());
        if let Some(cursor) = cursor {
            request = request.query(&[("cursor", cursor)]);
        }
        self.receive_json(request).await
    }

    /// Restores an older version as the file's current content.
    ///
    /// Restoring adds to the history rather than erasing it, and stores a
    /// second copy of those bytes, so it answers to the storage ceiling.
    ///
    /// # Errors
    ///
    /// Returns an error when the caller cannot change the file, or the version
    /// is no longer retained.
    pub async fn restore_version(&self, entry_id: Uuid, version_id: Uuid) -> Result<Entry> {
        self.restore_version_with_key(entry_id, version_id, &IdempotencyKey::random())
            .await
    }

    /// Restores a version with a caller-owned retry identity.
    ///
    /// Persist `idempotency_key` before the first attempt and reuse it after an
    /// uncertain transport failure so a retry returns the original result.
    ///
    /// # Errors
    ///
    /// Returns an error when the caller cannot change the file, or the version
    /// is no longer retained.
    pub async fn restore_version_with_key(
        &self,
        entry_id: Uuid,
        version_id: Uuid,
        idempotency_key: &IdempotencyKey,
    ) -> Result<Entry> {
        let url = self.api_url(&[
            "entries",
            &entry_id.to_string(),
            "versions",
            &version_id.to_string(),
            "restore",
        ])?;
        let request = self
            .request(Method::POST, url)
            .header("idempotency-key", idempotency_key.as_str())
            .timeout(self.transfer_timeout());
        self.receive_json(request).await
    }
}
