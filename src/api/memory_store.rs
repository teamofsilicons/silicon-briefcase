//! An object store in memory, for router tests that read file bytes.
//!
//! It takes whole files and copies of objects it holds, serves `open_object`
//! (whole objects and ranges), and keeps multipart sessions whose parts come
//! from Briefcase or, through the direct links, from a test; everything else
//! reports the store unavailable.

use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    sync::{Arc, Mutex},
};

use async_trait::async_trait;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use bytes::Bytes;
use futures::stream;
use sha2::{Digest as _, Sha256};
use url::Url;

use crate::{
    application::ports::{
        ByteRange, CopyObjectRequest, CopyPartRequest, DirectPart, DirectPartsRequest,
        DirectReadRequest, DirectWrite, ObjectChecksum, ObjectChecksumAlgorithm,
        ObjectChecksumType, ObjectKey, ObjectMetadata, ObjectStore, ObjectStoreError, OpenObject,
        OpenObjectRequest, RelayObjectRequest, StorageTarget, StorageValidation, StoredObject,
        StoredPart, UploadPartRequest,
    },
    domain::multipart::CompletedPart,
};

/// Objects by key.
#[derive(Clone, Default)]
pub(crate) struct MemoryStore {
    objects: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    sessions: Arc<Mutex<HashMap<String, Parts>>>,
    /// The key each session was opened for.
    session_keys: Arc<Mutex<HashMap<String, String>>>,
    /// What storage says about the objects it assembled, by key.
    assembled: Arc<Mutex<HashMap<String, ObjectMetadata>>>,
}

/// A session's bytes by part number.
type Parts = BTreeMap<u32, Vec<u8>>;

impl MemoryStore {
    /// Stores `bytes` under `key`.
    pub(crate) fn insert(&self, key: &ObjectKey, bytes: Vec<u8>) {
        if let Ok(mut objects) = self.objects.lock() {
            objects.insert(key.as_str().to_owned(), bytes);
        }
    }

    /// Takes a whole object, checking what its sender says of it as storage does.
    fn put_whole(
        &self,
        key: &ObjectKey,
        bytes: Vec<u8>,
        size: u64,
        sha256: &[u8; 32],
    ) -> Result<StoredObject, ObjectStoreError> {
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        if bytes.len() as u64 != size || digest != *sha256 {
            return Err(ObjectStoreError::Conflict);
        }
        self.insert(key, bytes);
        let checksum = ObjectChecksum::new(
            ObjectChecksumAlgorithm::Sha256,
            ObjectChecksumType::FullObject,
            STANDARD.encode(digest),
        )
        .map_err(|error| ObjectStoreError::Internal(error.into()))?;
        Ok(StoredObject {
            key: key.clone(),
            etag: None,
            provider_version_id: None,
            size,
            checksum: Some(checksum),
        })
    }

    /// The bytes held under `key`.
    pub(crate) fn object(&self, key: &ObjectKey) -> Option<Vec<u8>> {
        self.objects.lock().ok()?.get(key.as_str()).cloned()
    }

    /// Keys of the objects and sessions the store holds.
    pub(crate) fn held(&self) -> Vec<String> {
        let objects = self
            .objects
            .lock()
            .map(|held| held.keys().cloned().collect());
        let sessions = self
            .sessions
            .lock()
            .map(|held| held.keys().cloned().collect());
        let held: [Vec<String>; 2] = [objects.unwrap_or_default(), sessions.unwrap_or_default()];
        held.concat()
    }

    /// A range of an object the store holds.
    fn range(&self, key: &ObjectKey, offset: u64, size: u64) -> Result<Vec<u8>, ObjectStoreError> {
        let start = usize::try_from(offset).unwrap_or(usize::MAX);
        let end = start.saturating_add(usize::try_from(size).unwrap_or(usize::MAX));
        self.objects
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .get(key.as_str())
            .ok_or(ObjectStoreError::NotFound)?
            .get(start..end)
            .map(<[u8]>::to_vec)
            .ok_or(ObjectStoreError::Conflict)
    }

    /// Fills one part of a session, checking its SHA-256 as storage does.
    fn fill(
        &self,
        session: &str,
        part_number: u32,
        bytes: Vec<u8>,
        sha256: Option<&[u8; 32]>,
    ) -> Result<StoredPart, ObjectStoreError> {
        let checksum_sha256: [u8; 32] = Sha256::digest(&bytes).into();
        if sha256.is_some_and(|expected| *expected != checksum_sha256) {
            return Err(ObjectStoreError::Conflict);
        }
        self.sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .get_mut(session)
            .ok_or(ObjectStoreError::NotFound)?
            .insert(part_number, bytes);
        Ok(StoredPart {
            part_number,
            etag: "etag".to_owned(),
            checksum_sha256,
        })
    }

    /// Sends a part to a direct link's address, as its sender would.
    pub(crate) fn put_part(&self, url: &str, bytes: Vec<u8>) -> anyhow::Result<()> {
        let url = Url::parse(url)?;
        let session = url.path().trim_start_matches('/');
        let number = url.query().unwrap_or_default().parse()?;
        self.sessions
            .lock()
            .map_err(|_| anyhow::anyhow!("poisoned"))?
            .get_mut(session)
            .ok_or_else(|| anyhow::anyhow!("no such session"))?
            .insert(number, bytes);
        Ok(())
    }
}

#[async_trait]
impl ObjectStore for MemoryStore {
    async fn put_file(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        path: &Path,
        _content_type: &str,
        size: u64,
        checksum_sha256: &[u8; 32],
    ) -> Result<StoredObject, ObjectStoreError> {
        let bytes = tokio::fs::read(path)
            .await
            .map_err(|error| ObjectStoreError::Internal(error.into()))?;
        self.put_whole(key, bytes, size, checksum_sha256)
    }

    async fn open_object(
        &self,
        request: OpenObjectRequest<'_>,
    ) -> Result<OpenObject, ObjectStoreError> {
        let bytes = self
            .objects
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .get(request.key.as_str())
            .cloned()
            .ok_or(ObjectStoreError::NotFound)?;
        let total_size = bytes.len() as u64;
        let (start, end) = request
            .range
            .map_or((0, bytes.len()), |ByteRange { start, end }| {
                (
                    usize::try_from(start).unwrap_or(usize::MAX),
                    usize::try_from(end + 1).unwrap_or(usize::MAX),
                )
            });
        let slice = bytes
            .get(start..end.min(bytes.len()))
            .ok_or(ObjectStoreError::NotFound)?
            .to_vec();
        Ok(OpenObject {
            total_size,
            range: request.range,
            etag: None,
            body: Box::pin(stream::iter([Ok(Bytes::from(slice))])),
        })
    }

    async fn head(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        _provider_version_id: Option<&str>,
    ) -> Result<ObjectMetadata, ObjectStoreError> {
        let bytes = self.object(key).ok_or(ObjectStoreError::NotFound)?;
        let checksum = ObjectChecksum::new(
            ObjectChecksumAlgorithm::Sha256,
            ObjectChecksumType::FullObject,
            STANDARD.encode(Sha256::digest(&bytes)),
        )
        .map_err(|error| ObjectStoreError::Internal(error.into()))?;
        let assembled = self
            .assembled
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?;
        Ok(assembled
            .get(key.as_str())
            .cloned()
            .unwrap_or(ObjectMetadata {
                size: bytes.len() as u64,
                etag: None,
                provider_version_id: None,
                checksum: Some(checksum),
            }))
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
        key: &ObjectKey,
        _provider_version_id: Option<&str>,
    ) -> Result<(), ObjectStoreError> {
        self.objects
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .remove(key.as_str());
        Ok(())
    }

    async fn relay_object(
        &self,
        request: RelayObjectRequest<'_>,
    ) -> Result<StoredObject, ObjectStoreError> {
        let bytes = self.range(request.source.key, 0, request.size)?;
        self.put_whole(request.key, bytes, request.size, request.checksum_sha256)
    }

    async fn copy_part(
        &self,
        request: CopyPartRequest<'_>,
    ) -> Result<StoredPart, ObjectStoreError> {
        let bytes = self.range(request.source.key, request.offset, request.size)?;
        self.fill(
            request.provider_upload_id,
            request.part_number,
            bytes,
            request.checksum_sha256,
        )
    }

    async fn create_multipart(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        _content_type: &str,
    ) -> Result<String, ObjectStoreError> {
        let session = uuid::Uuid::now_v7().to_string();
        self.session_keys
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .insert(session.clone(), key.as_str().to_owned());
        self.sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .insert(session.clone(), BTreeMap::new());
        Ok(session)
    }

    async fn list_multipart_uploads_for_key(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
    ) -> Result<Vec<String>, ObjectStoreError> {
        let open = self
            .sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?;
        let keys = self
            .session_keys
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?;
        Ok(keys
            .iter()
            .filter(|(session, held)| *held == key.as_str() && open.contains_key(*session))
            .map(|(session, _)| session.clone())
            .collect())
    }

    async fn direct_read(
        &self,
        request: DirectReadRequest<'_>,
    ) -> Result<Option<Url>, ObjectStoreError> {
        Url::parse_with_params(
            &format!("https://files.test/{}", request.key.as_str()),
            [
                ("type", request.content_type),
                ("disposition", request.disposition),
            ],
        )
        .map(Some)
        .map_err(|error| ObjectStoreError::Internal(error.into()))
    }

    async fn direct_write(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        _content_type: &str,
    ) -> Result<Option<DirectWrite>, ObjectStoreError> {
        Url::parse(&format!("https://store.test/{}", key.as_str()))
            .map(|url| {
                Some(DirectWrite {
                    url,
                    headers: BTreeMap::new(),
                })
            })
            .map_err(|error| ObjectStoreError::Internal(error.into()))
    }

    async fn direct_parts(
        &self,
        request: DirectPartsRequest<'_>,
    ) -> Result<Option<Vec<DirectPart>>, ObjectStoreError> {
        let host = if request.near { "near" } else { "fast" };
        request
            .parts
            .iter()
            .map(|(part_number, _)| {
                let session = request.provider_upload_id;
                Ok(DirectPart {
                    part_number: *part_number,
                    url: Url::parse(&format!("https://{host}.test/{session}?{part_number}"))
                        .map_err(|error| ObjectStoreError::Internal(error.into()))?,
                    headers: BTreeMap::new(),
                })
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }

    async fn list_parts(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        provider_upload_id: &str,
    ) -> Result<Vec<CompletedPart>, ObjectStoreError> {
        self.sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .get(provider_upload_id)
            .ok_or(ObjectStoreError::NotFound)?
            .iter()
            .map(|(number, bytes)| {
                CompletedPart::new(
                    *number,
                    "etag",
                    bytes.len() as u64,
                    Sha256::digest(bytes).into(),
                )
                .map_err(|error| ObjectStoreError::Internal(error.into()))
            })
            .collect()
    }

    async fn upload_part(
        &self,
        request: UploadPartRequest<'_>,
    ) -> Result<String, ObjectStoreError> {
        let file = tokio::fs::read(request.path)
            .await
            .map_err(|error| ObjectStoreError::Internal(error.into()))?;
        let start = usize::try_from(request.offset).unwrap_or(usize::MAX);
        let end = start.saturating_add(usize::try_from(request.size).unwrap_or(usize::MAX));
        let bytes = file.get(start..end).ok_or(ObjectStoreError::Conflict)?;
        self.fill(
            request.provider_upload_id,
            request.part_number,
            bytes.to_vec(),
            Some(request.checksum_sha256),
        )
        .map(|part| part.etag)
    }

    async fn complete_multipart(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        provider_upload_id: &str,
        parts: &[StoredPart],
        _expected_size: u64,
    ) -> Result<StoredObject, ObjectStoreError> {
        let session = self
            .sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .remove(provider_upload_id)
            .ok_or(ObjectStoreError::NotFound)?;
        let digests = parts
            .iter()
            .flat_map(|part| part.checksum_sha256)
            .collect::<Vec<_>>();
        let bytes = session.into_values().flatten().collect::<Vec<_>>();
        let size = bytes.len() as u64;
        self.insert(key, bytes);
        let checksum = ObjectChecksum::new(
            ObjectChecksumAlgorithm::Sha256,
            ObjectChecksumType::Composite,
            format!(
                "{}-{}",
                STANDARD.encode(Sha256::digest(digests)),
                parts.len()
            ),
        )
        .map_err(|error| ObjectStoreError::Internal(error.into()))?;
        let metadata = ObjectMetadata {
            size,
            etag: None,
            provider_version_id: None,
            checksum: Some(checksum.clone()),
        };
        self.assembled
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .insert(key.as_str().to_owned(), metadata);
        Ok(StoredObject {
            key: key.clone(),
            etag: None,
            provider_version_id: None,
            size,
            checksum: Some(checksum),
        })
    }

    async fn abort_multipart(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        provider_upload_id: &str,
    ) -> Result<(), ObjectStoreError> {
        self.sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .remove(provider_upload_id);
        Ok(())
    }

    async fn validate_configuration(
        &self,
        _target: &StorageTarget,
        _expected_account_id: &str,
    ) -> Result<StorageValidation, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }
}
