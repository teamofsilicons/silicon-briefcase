//! An object store in memory, for router tests that read file bytes.
//!
//! It takes whole files, serves `open_object` (whole objects and ranges), and
//! keeps multipart sessions whose parts a test sends to the direct links;
//! everything else reports the store unavailable.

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
        ByteRange, CopyObjectRequest, DirectPart, DirectPartsRequest, DirectReadRequest,
        DirectWrite, DownloadRangeRequest, ObjectChecksum, ObjectChecksumAlgorithm,
        ObjectChecksumType, ObjectKey, ObjectMetadata, ObjectStore, ObjectStoreError, OpenObject,
        OpenObjectRequest, StorageTarget, StorageValidation, StoredObject, StoredPart,
        UploadPartRequest,
    },
    domain::multipart::CompletedPart,
};

/// Objects by key.
#[derive(Clone, Default)]
pub(crate) struct MemoryStore {
    objects: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    sessions: Arc<Mutex<HashMap<String, Parts>>>,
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

    async fn get_to_file(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _provider_version_id: Option<&str>,
        _path: &Path,
    ) -> Result<ObjectMetadata, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn get_range_to_file(
        &self,
        _request: DownloadRangeRequest<'_>,
    ) -> Result<(), ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn head(
        &self,
        _target: &StorageTarget,
        key: &ObjectKey,
        _provider_version_id: Option<&str>,
    ) -> Result<ObjectMetadata, ObjectStoreError> {
        self.assembled
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .get(key.as_str())
            .cloned()
            .ok_or(ObjectStoreError::NotFound)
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
        _key: &ObjectKey,
        _provider_version_id: Option<&str>,
    ) -> Result<(), ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn create_multipart(
        &self,
        _target: &StorageTarget,
        _key: &ObjectKey,
        _content_type: &str,
    ) -> Result<String, ObjectStoreError> {
        let session = uuid::Uuid::now_v7().to_string();
        self.sessions
            .lock()
            .map_err(|_| ObjectStoreError::Unavailable)?
            .insert(session.clone(), BTreeMap::new());
        Ok(session)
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
        _request: UploadPartRequest<'_>,
    ) -> Result<String, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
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
        _provider_upload_id: &str,
    ) -> Result<(), ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }

    async fn validate_configuration(
        &self,
        _target: &StorageTarget,
        _expected_account_id: &str,
    ) -> Result<StorageValidation, ObjectStoreError> {
        Err(ObjectStoreError::Unavailable)
    }
}
