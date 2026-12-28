//! Object-store checks that run against a live S3-compatible service.
//!
//! Content delivery streams provider bytes straight to the caller, including
//! one exact range for media seeking, so the relay is verified against a real
//! provider rather than a stub. Skipped unless `BRIEFCASE_TEST_S3_BUCKET` is
//! set; the AWS credential chain and endpoint come from the same
//! `BRIEFCASE_S3_*` variables the services use.
//!
//! `.github/workflows/pod.yml` runs them against `S3Mock` behind
//! `deploy/pods/test/s3-guard.mjs`, which checks signatures like S3 does.

use std::time::Duration;

use futures::TryStreamExt as _;
use sha2::{Digest as _, Sha256};
use silicon_briefcase::{
    application::ports::{
        ByteRange, CopyObjectRequest, CopyPartRequest, DirectPartsRequest, DirectReadRequest,
        ObjectKey, ObjectStore, ObjectStoreError, OpenObjectRequest, RelayObjectRequest,
        SourceObject, StorageTarget, StoredPart, UploadPartRequest,
    },
    config::{S3Encryption, S3Settings},
    domain::{multipart::MultipartPlan, storage::EncryptionMode},
    infrastructure::s3::S3ObjectStore,
};
use tokio::io::AsyncWriteExt as _;
use uuid::Uuid;

const CONTENT: &[u8] = b"apple cat banana apple";

fn settings(bucket: String) -> anyhow::Result<S3Settings> {
    let endpoint_url = match std::env::var("BRIEFCASE_S3_ENDPOINT_URL") {
        Ok(value) => Some(value.parse()?),
        Err(_) => None,
    };
    Ok(S3Settings {
        region: std::env::var("BRIEFCASE_S3_REGION").unwrap_or_else(|_| "us-east-1".to_owned()),
        bucket,
        former_bucket: None,
        key_prefix: "tests".to_owned(),
        force_path_style: endpoint_url.is_some(),
        endpoint_url,
        encryption: S3Encryption::SseS3,
        temporary_directory: std::env::temp_dir(),
        temporary_max_mib: std::num::NonZeroU32::MIN,
        operation_timeout: Duration::from_secs(30),
        files_url: std::env::var("BRIEFCASE_FILES_URL")
            .ok()
            .map(|value| value.parse())
            .transpose()?,
        accelerate: std::env::var("BRIEFCASE_S3_ACCELERATE").as_deref() == Ok("true"),
    })
}

#[tokio::test]
async fn opening_an_object_streams_the_whole_body_and_exact_ranges() -> anyhow::Result<()> {
    let Ok(bucket) = std::env::var("BRIEFCASE_TEST_S3_BUCKET") else {
        eprintln!("skipping: BRIEFCASE_TEST_S3_BUCKET is not set");
        return Ok(());
    };
    let settings = settings(bucket.clone())?;
    let store = S3ObjectStore::from_settings(&settings).await;
    let target = StorageTarget {
        bucket,
        region: settings.region.clone(),
        prefix: settings.key_prefix.clone(),
        role_arn: None,
        external_id: None,
        encryption: EncryptionMode::SseS3,
        kms_key_arn: None,
    };
    let key = ObjectKey::new(format!("objects/{}", Uuid::now_v7()))?;

    let staged = std::env::temp_dir().join(format!("briefcase-test-{}", Uuid::now_v7()));
    let mut file = tokio::fs::File::create(&staged).await?;
    file.write_all(CONTENT).await?;
    file.flush().await?;
    drop(file);
    let digest: [u8; 32] = Sha256::digest(CONTENT).into();
    let size = u64::try_from(CONTENT.len())?;
    let stored = store
        .put_file(&target, &key, &staged, "text/plain", size, &digest)
        .await?;
    tokio::fs::remove_file(&staged).await?;

    // The complete object streams back byte for byte.
    let whole = store
        .open_object(OpenObjectRequest {
            target: &target,
            key: &key,
            provider_version_id: None,
            range: None,
        })
        .await?;
    assert_eq!(whole.total_size, size);
    assert!(whole.range.is_none());
    assert_eq!(collect(whole.body).await?, CONTENT);

    // A range returns exactly those bytes and still reports the complete size,
    // which is what a seeking media player needs.
    let range = ByteRange { start: 6, end: 8 };
    let partial = store
        .open_object(OpenObjectRequest {
            target: &target,
            key: &key,
            provider_version_id: None,
            range: Some(range),
        })
        .await?;
    assert_eq!(partial.total_size, size, "the complete size is reported");
    assert_eq!(partial.range, Some(range));
    assert_eq!(collect(partial.body).await?, b"cat");

    // Restoring a version requires the provider to retain the supplied
    // SHA-256, and a server-side copy to preserve the exact content.
    let metadata = store.head(&target, &key, None).await?;
    assert_eq!(metadata.checksum, stored.checksum);
    let copied_key = ObjectKey::new(format!("objects/{}", Uuid::now_v7()))?;
    store
        .copy(CopyObjectRequest {
            target: &target,
            source: &key,
            source_provider_version_id: None,
            destination: &copied_key,
            content_type: "text/plain",
            expected_size: size,
            expected_checksum: stored
                .checksum
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("put has no checksum"))?,
            source_was_copied: false,
        })
        .await?;
    let copied = store
        .open_object(OpenObjectRequest {
            target: &target,
            key: &copied_key,
            provider_version_id: None,
            range: None,
        })
        .await?;
    assert_eq!(collect(copied.body).await?, CONTENT);
    store.delete(&target, &copied_key, None).await?;
    store.delete(&target, &key, None).await?;

    check_multipart(&store, &target).await?;
    Ok(())
}

async fn check_multipart(store: &S3ObjectStore, target: &StorageTarget) -> anyhow::Result<()> {
    // Exercise real provider multipart assembly and its composite checksum.
    let multipart_key = ObjectKey::new(format!("objects/{}", Uuid::now_v7()))?;
    let upload = store
        .create_multipart(target, &multipart_key, "text/plain")
        .await?;
    let mut bytes = vec![b'a'; 5 * 1024 * 1024];
    bytes.extend_from_slice(CONTENT);
    let staged = std::env::temp_dir().join(format!("briefcase-parts-{}", Uuid::now_v7()));
    tokio::fs::write(&staged, &bytes).await?;
    let mut parts = Vec::new();
    for (index, chunk) in bytes.chunks(5 * 1024 * 1024).enumerate() {
        let checksum_sha256: [u8; 32] = Sha256::digest(chunk).into();
        let part_number = u32::try_from(index + 1)?;
        let etag = store
            .upload_part(UploadPartRequest {
                target,
                key: &multipart_key,
                provider_upload_id: &upload,
                part_number,
                path: &staged,
                offset: u64::try_from(index * 5 * 1024 * 1024)?,
                size: u64::try_from(chunk.len())?,
                checksum_sha256: &checksum_sha256,
            })
            .await?;
        parts.push(StoredPart {
            part_number,
            etag,
            checksum_sha256,
        });
    }
    let completed = store
        .complete_multipart(
            target,
            &multipart_key,
            &upload,
            &parts,
            u64::try_from(bytes.len())?,
        )
        .await?;
    assert!(
        completed
            .checksum
            .ok_or_else(|| anyhow::anyhow!("multipart checksum missing"))?
            .encoded_value()
            .ends_with("-2")
    );
    let assembled = store
        .open_object(OpenObjectRequest {
            target,
            key: &multipart_key,
            provider_version_id: None,
            range: None,
        })
        .await?;
    assert_eq!(collect(assembled.body).await?, bytes);
    store.delete(target, &multipart_key, None).await?;
    tokio::fs::remove_file(staged).await?;
    Ok(())
}

async fn collect(
    body: futures::stream::BoxStream<'static, std::io::Result<bytes::Bytes>>,
) -> anyhow::Result<Vec<u8>> {
    let chunks: Vec<bytes::Bytes> = body.try_collect().await?;
    Ok(chunks.concat())
}

#[tokio::test]
#[allow(clippy::too_many_lines, reason = "one scenario, read top to bottom")]
async fn direct_links_store_and_read_without_credentials() -> anyhow::Result<()> {
    let Ok(bucket) = std::env::var("BRIEFCASE_TEST_S3_BUCKET") else {
        eprintln!("skipping: BRIEFCASE_TEST_S3_BUCKET is not set");
        return Ok(());
    };
    let settings = settings(bucket.clone())?;
    let store = S3ObjectStore::from_settings(&settings).await;
    let target = StorageTarget {
        bucket,
        region: settings.region.clone(),
        prefix: settings.key_prefix.clone(),
        role_arn: None,
        external_id: None,
        encryption: EncryptionMode::SseS3,
        kms_key_arn: None,
    };
    let key = ObjectKey::new(format!("objects/{}", Uuid::now_v7()))?;
    let part_size = 8 * 1_048_576;
    let bytes: Vec<u8> = (0..=250).cycle().take(part_size + 1_000).collect();
    let parts: Vec<(u32, [u8; 32])> = (1..)
        .zip(bytes.chunks(part_size))
        .map(|(number, chunk)| (number, Sha256::digest(chunk).into()))
        .collect();
    let http = reqwest::Client::new();

    let session = store.create_multipart(&target, &key, "video/mp4").await?;
    for near in [false, true] {
        let links = store
            .direct_parts(DirectPartsRequest {
                target: &target,
                key: &key,
                provider_upload_id: &session,
                plan: MultipartPlan::for_file_size(bytes.len().try_into()?)?,
                parts: &parts,
                near,
            })
            .await?
            .ok_or_else(|| anyhow::anyhow!("the platform bucket has direct links"))?;
        // The large part goes once: the plain route is slow from far away.
        for (link, chunk) in links.iter().zip(bytes.chunks(part_size)).skip(near.into()) {
            let send = |body: Vec<u8>| {
                let mut request = http.put(link.url.clone()).body(body);
                for (name, value) in &link.headers {
                    request = request.header(name, value);
                }
                request.send()
            };
            let host = link.url.host_str().unwrap_or_default();
            assert_eq!(host.contains("accelerate"), settings.accelerate && !near);
            // The link takes the promised bytes and no others.
            if chunk.len() < part_size {
                assert_eq!(send(vec![1; chunk.len()]).await?.status(), 400);
                assert_eq!(send(vec![1; chunk.len() + 1]).await?.status(), 403);
            }
            let response = send(chunk.to_vec()).await?;
            assert_eq!(response.status(), 200, "{}", response.text().await?);
        }
    }
    let held = store.list_parts(&target, &key, &session).await?;
    assert_eq!(held.len(), 2);
    assert_eq!(held[1].byte_size(), 1_000);
    let stored = held
        .iter()
        .map(|part| StoredPart {
            part_number: part.part_number(),
            etag: part.etag().to_owned(),
            checksum_sha256: *part.checksum_sha256(),
        })
        .collect::<Vec<_>>();
    store
        .complete_multipart(&target, &key, &session, &stored, bytes.len() as u64)
        .await?;
    assert!(store.list_parts(&target, &key, &session).await.is_err());

    let read = || {
        store.direct_read(DirectReadRequest {
            target: &target,
            key: &key,
            provider_version_id: None,
            content_type: "application/octet-stream",
            disposition: "attachment; filename=\"a b.mp4\"; filename*=UTF-8''a%20b%C3%A9.mp4",
        })
    };
    let link = read()
        .await?
        .ok_or_else(|| anyhow::anyhow!("the platform bucket has direct links"))?;
    let response = http.get(link.clone()).send().await?;
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-type"],
        "application/octet-stream"
    );
    assert!(
        response.headers()["content-disposition"]
            .to_str()?
            .contains("a%20b%C3%A9.mp4")
    );
    assert_eq!(
        response.headers()["cache-control"],
        "max-age=3600, immutable"
    );
    assert!(
        response.bytes().await? == bytes,
        "the stored bytes are the sent bytes"
    );
    let part = http.get(link.clone()).header("range", "bytes=5-9");
    let part = part.send().await?;
    assert_eq!(part.status(), 206);
    assert_eq!(part.bytes().await?.as_ref(), &bytes[5..=9]);
    // Asking again gives the same address, so whoever holds the bytes can reuse them.
    assert_eq!(read().await?, Some(link.clone()));
    let mut other = link;
    other.set_path(&format!("{}x", other.path()));
    assert_eq!(http.get(other).send().await?.status(), 403);

    store.delete(&target, &key, None).await?;
    Ok(())
}

/// All versions and delete markers of the names below `target` that begin like `key`.
async fn held(
    settings: &S3Settings,
    target: &StorageTarget,
    key: &ObjectKey,
) -> anyhow::Result<usize> {
    let shared = aws_config::defaults(aws_config::BehaviorVersion::latest())
        .region(aws_config::Region::new(settings.region.clone()))
        .load()
        .await;
    let mut config =
        aws_sdk_s3::config::Builder::from(&shared).force_path_style(settings.force_path_style);
    if let Some(endpoint) = &settings.endpoint_url {
        config = config.endpoint_url(endpoint.as_str());
    }
    let page = aws_sdk_s3::Client::from_conf(config.build())
        .list_object_versions()
        .bucket(&target.bucket)
        .prefix(format!("{}/{}", target.prefix, key.as_str()))
        .send()
        .await?;
    Ok(page.versions().len() + page.delete_markers().len())
}

/// Bytes move between two places without a local copy, in one piece and in parts, and a
/// deletion for good leaves no version behind.
#[tokio::test]
#[allow(clippy::too_many_lines, reason = "one scenario, read top to bottom")]
async fn bytes_move_through_memory_and_vanish_with_every_version() -> anyhow::Result<()> {
    let Ok(bucket) = std::env::var("BRIEFCASE_TEST_S3_BUCKET") else {
        eprintln!("skipping: BRIEFCASE_TEST_S3_BUCKET is not set");
        return Ok(());
    };
    let settings = settings(bucket.clone())?;
    let store = S3ObjectStore::from_settings(&settings).await;
    let target = |prefix: &str| StorageTarget {
        bucket: bucket.clone(),
        region: settings.region.clone(),
        prefix: format!("{}/{prefix}", settings.key_prefix),
        role_arn: None,
        external_id: None,
        encryption: EncryptionMode::SseS3,
        kms_key_arn: None,
    };
    let (waiting, stored) = (target("waiting"), target("stored"));
    let new_key = || ObjectKey::new(format!("objects/{}", Uuid::now_v7()));
    let part_size = 8 * 1_048_576;
    let bytes: Vec<u8> = (0..=250).cycle().take(part_size + 70_000).collect();
    let digest: [u8; 32] = Sha256::digest(&bytes).into();
    let size = u64::try_from(bytes.len())?;
    let scratch = std::env::temp_dir().join(format!("briefcase-move-{}", Uuid::now_v7()));
    tokio::fs::write(&scratch, &bytes).await?;
    let source_key = new_key()?;
    let kept = store
        .put_file(&waiting, &source_key, &scratch, "text/plain", size, &digest)
        .await?;
    let source = SourceObject {
        target: &waiting,
        key: &source_key,
        provider_version_id: kept.provider_version_id.as_deref(),
        if_match: kept.etag.as_deref(),
    };
    let read = async |key: &ObjectKey| -> anyhow::Result<Vec<u8>> {
        let opened = store
            .open_object(OpenObjectRequest {
                target: &stored,
                key,
                provider_version_id: None,
                range: None,
            })
            .await?;
        collect(opened.body).await
    };

    let whole = new_key()?;
    let relay = RelayObjectRequest {
        source,
        size,
        checksum_sha256: &digest,
        target: &stored,
        key: &whole,
        content_type: "text/plain",
    };
    store.relay_object(relay).await?;
    assert_eq!(read(&whole).await?, bytes);
    // Neither a wrong digest nor a source that changed gets through.
    let refused = new_key()?;
    let wrong = store.relay_object(RelayObjectRequest {
        key: &refused,
        checksum_sha256: &[7; 32],
        ..relay
    });
    assert!(wrong.await.is_err());
    let changed = store.relay_object(RelayObjectRequest {
        key: &refused,
        source: SourceObject {
            if_match: Some("\"0123456789abcdef0123456789abcdef\""),
            ..source
        },
        ..relay
    });
    assert!(changed.await.is_err());
    assert_eq!(held(&settings, &stored, &refused).await?, 0);

    // In parts: copied by the storage itself, and through memory into "another" storage.
    let mut elsewhere = stored.clone();
    elsewhere.region = "eu-west-1".to_owned();
    for destination in [&stored, &elsewhere] {
        let key = new_key()?;
        let session = store
            .create_multipart(destination, &key, "text/plain")
            .await?;
        let mut parts = Vec::new();
        for (number, (offset, length)) in (1..).zip([(0, part_size), (part_size, 70_000)]) {
            let part = CopyPartRequest {
                source,
                offset: offset.try_into()?,
                size: length.try_into()?,
                checksum_sha256: None,
                target: destination,
                key: &key,
                provider_upload_id: &session,
                part_number: number,
            };
            let copied = store.copy_part(part).await?;
            let expected: [u8; 32] = Sha256::digest(&bytes[offset..offset + length]).into();
            assert_eq!(copied.checksum_sha256, expected);
            let wrong = store.copy_part(CopyPartRequest {
                checksum_sha256: Some(&[7; 32]),
                part_number: 9,
                ..part
            });
            assert!(wrong.await.is_err());
            parts.push(copied);
        }
        store
            .complete_multipart(destination, &key, &session, &parts, size)
            .await?;
        assert_eq!(read(&key).await?, bytes);
        store.erase(&stored, &key, None).await?;
        assert_eq!(held(&settings, &stored, &key).await?, 0);
    }

    // Written three times and deleted once, in a bucket that keeps versions: four are held.
    // Another name that begins the same stays.
    let neighbour = whole.light_copy();
    store
        .relay_object(RelayObjectRequest {
            key: &neighbour,
            ..relay
        })
        .await?;
    store.relay_object(relay).await?;
    store.relay_object(relay).await?;
    store.delete(&stored, &whole, None).await?;
    assert_eq!(
        held(&settings, &stored, &whole).await?,
        5,
        "the bucket of this test must keep versions"
    );
    for _ in 0..2 {
        store.erase(&stored, &whole, None).await?;
        assert_eq!(held(&settings, &stored, &whole).await?, 1);
        assert!(matches!(
            store.head(&stored, &whole, None).await,
            Err(ObjectStoreError::NotFound)
        ));
    }
    assert_eq!(read(&neighbour).await?, bytes);
    store.erase(&stored, &neighbour, None).await?;
    store.erase(&waiting, &source_key, None).await?;
    tokio::fs::remove_file(scratch).await?;
    Ok(())
}
