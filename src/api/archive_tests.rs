//! Listing archives through the router: zip, tar.gz and 7z files read from
//! an object store in memory, with the caller's read access deciding.
//!
//! ```bash
//! BRIEFCASE_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5460/briefcase_mig \
//!   cargo test --lib api::archive_tests -- --test-threads=1
//! ```

use std::{io::Write as _, sync::Arc};

use axum::http::{Method, StatusCode};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

use super::{
    drive_access_tests::in_drive,
    drives_tests::{World, code},
    memory_store::MemoryStore,
};
use crate::{
    application::{
        content::{
            ContentRepository as _, Prepared, SmallUploadCommand, StagedBytes, StagedContent,
        },
        context::ExecutionContext,
        idempotency::IdempotencyKey,
        ports::{ObjectChecksum, ObjectChecksumAlgorithm, ObjectChecksumType, StoredObject},
    },
    domain::{entry::EntryName, ids::EntryId},
};

/// Publishes a file whose bytes the memory store then serves.
pub(super) async fn publish(
    w: &World,
    store: &MemoryStore,
    context: &ExecutionContext,
    parent: &str,
    name: &str,
    content_type: &str,
    bytes: &[u8],
) -> anyhow::Result<String> {
    let staged = std::env::temp_dir().join(format!("briefcase-archive-{}", Uuid::now_v7()));
    tokio::fs::write(&staged, bytes).await?;
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    let payload = StagedContent {
        bytes: StagedBytes::File(staged.as_path()),
        size: bytes.len() as u64,
        sha256: digest,
    };
    let command = SmallUploadCommand {
        parent_id: EntryId::from_uuid(Uuid::parse_str(parent)?)?,
        name: EntryName::new(name)?,
        content_type: content_type.to_owned(),
        idempotency_key: IdempotencyKey::new(Uuid::now_v7().to_string())?,
        request_hash: [9; 32],
        self_destruct: None,
    };
    let repository = &w.f.state.content_adapter;
    let Prepared::Acquired(preparation) = repository
        .prepare_small_upload(context, &command, &payload)
        .await
        .map_err(|error| anyhow::anyhow!("{error:?}"))?
    else {
        anyhow::bail!("a fresh upload is never a replay");
    };
    store.insert(&preparation.key, bytes.to_vec());
    let stored = StoredObject {
        key: preparation.key.clone(),
        etag: None,
        provider_version_id: None,
        size: payload.size,
        checksum: Some(ObjectChecksum::new(
            ObjectChecksumAlgorithm::Sha256,
            ObjectChecksumType::FullObject,
            STANDARD.encode(digest),
        )?),
    };
    let entry = repository
        .commit_small_upload(context, &command, &payload, &preparation, &stored)
        .await
        .map_err(|error| anyhow::anyhow!("{error:?}"))?;
    tokio::fs::remove_file(&staged).await?;
    Ok(entry.to_string())
}

fn paths(listing: &Value) -> Vec<String> {
    listing["entries"].as_array().map_or_default(|entries| {
        entries
            .iter()
            .filter_map(|entry| entry["path"].as_str().map(ToOwned::to_owned))
            .collect()
    })
}

fn zip_bytes() -> anyhow::Result<Vec<u8>> {
    use zip::{CompressionMethod, write::SimpleFileOptions};
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    writer.add_directory("site/", options)?;
    writer.start_file("site/index.html", options)?;
    writer.write_all(b"<h1>hello</h1>")?;
    writer.start_file("site/style.css", options)?;
    writer.write_all(b"h1 {}")?;
    Ok(writer.finish()?.into_inner())
}

fn tar_gz_bytes() -> anyhow::Result<Vec<u8>> {
    let mut builder = tar::Builder::new(Vec::new());
    let mut header = tar::Header::new_gnu();
    header.set_size(4);
    header.set_mode(0o644);
    builder.append_data(&mut header, "logs/today.log", &b"ok\n\n"[..])?;
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(&builder.into_inner()?)?;
    Ok(gzip.finish()?)
}

fn seven_zip_bytes() -> anyhow::Result<Vec<u8>> {
    let source = tempfile::tempdir()?;
    std::fs::write(source.path().join("track.wav"), b"RIFF....")?;
    let target = tempfile::tempdir()?;
    let archive = target.path().join("takes.7z");
    sevenz_rust2::compress_to_path(source.path(), &archive)?;
    Ok(std::fs::read(archive)?)
}

#[tokio::test]
async fn archives_list_their_contents_for_whoever_may_read_them() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "bundles", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let zip = publish(
        &w,
        &store,
        &own,
        &folder,
        "site.zip",
        "application/zip",
        &zip_bytes()?,
    )
    .await?;
    let logs = publish(
        &w,
        &store,
        &own,
        &folder,
        "logs.tar.gz",
        "application/gzip",
        &tar_gz_bytes()?,
    )
    .await?;
    let takes = publish(
        &w,
        &store,
        &own,
        &folder,
        "takes.7z",
        "application/x-7z-compressed",
        &seven_zip_bytes()?,
    )
    .await?;
    let notes = publish(
        &w,
        &store,
        &own,
        &folder,
        "notes.md",
        "text/markdown",
        b"# Notes",
    )
    .await?;
    let listing = |entry: &str| format!("/api/v1/entries/{entry}/archive");

    for (entry, format, expected) in [
        (
            &zip,
            "zip",
            vec!["site/", "site/index.html", "site/style.css"],
        ),
        (&logs, "tar.gz", vec!["logs/today.log"]),
        (&takes, "7z", vec!["track.wav"]),
    ] {
        let (status, body) = w.call(&w.ada, Method::GET, &listing(entry), None).await?;
        assert_eq!(status, StatusCode::OK, "{format}: {body}");
        assert_eq!(body["format"], format);
        assert_eq!(body["truncated"], false);
        assert_eq!(paths(&body), expected, "{format}");
    }
    let (status, body) = w
        .call(
            &w.ada,
            Method::GET,
            &format!("{}?limit=1", listing(&zip)),
            None,
        )
        .await?;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(paths(&body), vec!["site/"]);
    assert_eq!(body["truncated"], true);
    assert_eq!(body["truncated_because"], "entry_limit");

    for (entry, expected) in [(&notes, "not_an_archive"), (&folder, "not_an_archive")] {
        let (status, body) = w.call(&w.ada, Method::GET, &listing(entry), None).await?;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(code(&body), expected);
    }
    let (status, body) = w
        .call(
            &w.ada,
            Method::GET,
            &format!("{}?limit=0", listing(&zip)),
            None,
        )
        .await?;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");

    // Someone who may not read the file learns nothing; a share opens it.
    let (status, _) = w.call(&w.bob, Method::GET, &listing(&zip), None).await?;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = w
        .share(&w.ada, &folder, "carbon", &w.bob.id, &["read"])
        .await?;
    assert_eq!(status, StatusCode::CREATED);
    let (status, body) = w.call(&w.bob, Method::GET, &listing(&zip), None).await?;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(paths(&body).len(), 3);
    Ok(())
}

/// What DM's website relies on: a photo's small copy and its bytes load straight from the public
/// link, are asked for again cheaply, and stop at once when the link is turned off.
#[tokio::test]
#[allow(clippy::too_many_lines, reason = "one scenario, read top to bottom")]
async fn public_photos_load_directly_and_revalidate() -> anyhow::Result<()> {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt as _;

    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "photos", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let mut photo = Vec::new();
    image::RgbImage::from_fn(1_600, 1_200, |x, y| {
        image::Rgb([(x % 251) as u8, (y % 241) as u8, ((x * y) % 239) as u8])
    })
    .write_to(
        &mut std::io::Cursor::new(&mut photo),
        image::ImageFormat::Jpeg,
    )?;
    let name = "20261224-101112-k3f9a2-beach day.jpg";
    let id = publish(&w, &store, &own, &folder, name, "image/jpeg", &photo).await?;
    let link = |enabled: bool| {
        let uri = format!("/api/v1/entries/{id}/link-access");
        let w = &w;
        async move {
            w.call(
                &w.ada,
                Method::PUT,
                &uri,
                Some(serde_json::json!({ "enabled": enabled })),
            )
            .await
        }
    };
    assert_eq!(link(true).await?.0, StatusCode::OK);
    let read = |query: &str, extra: &[(&str, &str)]| {
        let mut request = Request::get(format!(
            "/api/v1/public/{}/photos/20261224-101112-k3f9a2-beach%20day.jpg?{query}",
            w.ada.id
        ));
        for (name, value) in extra {
            request = request.header(*name, *value);
        }
        let router = w.f.router.clone();
        async move {
            let response = router.oneshot(request.body(Body::empty())?).await?;
            let (parts, body) = response.into_parts();
            let bytes = axum::body::to_bytes(body, 1 << 24).await?;
            anyhow::Ok((parts.status, parts.headers, bytes))
        }
    };

    // Before the worker has been: the photo itself.
    let (status, headers, bytes) = read("view=preview", &[]).await?;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes, photo);
    assert_eq!(headers["access-control-allow-origin"], "*");
    assert_eq!(headers["cross-origin-resource-policy"], "same-site");
    assert_eq!(headers["cache-control"], "private, no-cache");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    let original = headers["etag"].to_str()?.to_owned();

    let same = [("if-none-match", original.as_str())];
    let (status, headers, bytes) = read("view=inline", &same).await?;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(headers["etag"], original.as_str());
    assert_eq!(headers["access-control-allow-origin"], "*");
    assert!(bytes.is_empty());

    // Then its small copy, under a tag of its own, so a browser holding the photo fetches it.
    let admin = &w.f.admin;
    let pending: bool = sqlx::query_scalar(
        "SELECT p.status='pending' AND p.version_id=e.current_version_id
         FROM briefcase.entries e JOIN briefcase.entry_previews p USING(org_id,entry_id)
         WHERE e.entry_id = $1",
    )
    .bind(Uuid::parse_str(&id)?)
    .fetch_one(admin)
    .await?;
    assert!(pending);
    while sqlx::query_scalar::<_, bool>(
        "SELECT status = 'pending' FROM briefcase.entry_previews WHERE entry_id = $1",
    )
    .bind(Uuid::parse_str(&id)?)
    .fetch_one(admin)
    .await?
    {
        crate::worker::previews::run(admin, &store, None, 100).await?;
    }
    let (status, headers, small) = read("view=preview", &same).await?;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "image/jpeg");
    assert!(
        small.len() * 2 < photo.len(),
        "{} of {}",
        small.len(),
        photo.len()
    );
    assert_eq!(image::load_from_memory(&small)?.width(), 800);
    let tag = headers["etag"].to_str()?.to_owned();
    assert_ne!(tag, original);
    let (status, _, _) = read("view=preview", &[("if-none-match", &tag)]).await?;
    assert_eq!(status, StatusCode::NOT_MODIFIED);

    // Parts, only of the version the reader already has the rest of.
    let part = ("range", "bytes=10-19");
    let (status, _, bytes) = read("view=inline", &[part, ("if-range", &original)]).await?;
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(bytes, photo[10..20]);
    let (status, _, bytes) = read("view=inline", &[part, ("if-range", "\"older\"")]).await?;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bytes, photo);

    // Saved under the end of its name, never under another.
    for (asked, saved) in [
        ("beach%20day.jpg", "beach%20day%2Ejpg"),
        (
            "invoice.exe",
            "20261224%2D101112%2Dk3f9a2%2Dbeach%20day%2Ejpg",
        ),
    ] {
        let (_, headers, _) = read(&format!("view=attachment&filename={asked}"), &[]).await?;
        let disposition = headers["content-disposition"].to_str()?;
        assert!(disposition.starts_with("attachment;"), "{disposition}");
        assert!(
            disposition.ends_with(&format!("''{saved}")),
            "{disposition}"
        );
    }

    // Turned off: a kept copy is refused too, because it is always asked for again.
    assert_eq!(link(false).await?.0, StatusCode::OK);
    for query in ["view=preview", "view=inline"] {
        assert_eq!(read(query, &same).await?.0, StatusCode::NOT_FOUND);
    }
    Ok(())
}
