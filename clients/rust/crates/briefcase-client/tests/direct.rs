//! File bytes going straight to and from storage, checked against two mock
//! servers: Briefcase, which holds the credentials, and storage, which must
//! never see one.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};

use briefcase_client::{
    ByteRange, Client, Config, Destination, IdempotencyKey, Upload, UploadSource,
    delegated::{DelegatedUploadState, UploadCapability},
};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use uuid::Uuid;
use wiremock::{
    Mock, MockServer, Request, ResponseTemplate,
    matchers::{header, method, path, query_param},
};

const ID: Uuid = Uuid::from_u128(0x01a0_67ce_7f19_7790_820a_0be6_b3d4_f828);
const MIB: usize = 1024 * 1024;

fn client(api: &MockServer) -> Client {
    let config = Config::new(&format!("{}/api/v1/", api.uri())).unwrap();
    Client::new_unchecked(config.with_token("test-token")).unwrap()
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Compares megabytes without printing them.
fn assert_same(left: &[u8], right: &[u8]) {
    let same = left == right;
    assert!(same, "{} and {} bytes differ", left.len(), right.len());
}

/// Bytes that differ from one MiB to the next.
fn content(size: usize) -> Vec<u8> {
    (0..size)
        .map(|at| (at / 7 + at / MIB).to_le_bytes()[0])
        .collect()
}

fn link(storage: &MockServer, object: &str) -> ResponseTemplate {
    let link = format!("{}/{object}?signature=secret", storage.uri());
    ResponseTemplate::new(307).insert_header("location", link)
}

fn refusal(status: u16, code: &str) -> ResponseTemplate {
    ResponseTemplate::new(status)
        .set_body_json(json!({"error": {"code": code, "message": "No.", "request_id": "r1"}}))
}

fn entry() -> Value {
    json!({
        "id": ID, "org_id": "zQo", "type": "file", "visibility": "full", "name": "big.bin",
        "path": "big.bin", "parent_id": null, "root_type": "private", "tag": null,
        "content_type": "application/octet-stream", "size": 1, "render": "unsupported",
        "permanent_url": "https://briefcase.example/c:ada/big.bin", "content_url": null,
        "download_url": null, "owner": {"type": "carbon", "id": "zQo"}, "origin_app_id": null,
        "effective_access": ["read"], "created_at": "2026-10-10T10:00:00Z",
        "updated_at": "2026-10-10T10:00:00Z", "deleted_at": null
    })
}

/// Serves `bytes` the way storage does, whole or one range of them.
fn object(request: &Request, bytes: &[u8], etag: &str) -> ResponseTemplate {
    let Some(range) = request.headers.get("range") else {
        return ResponseTemplate::new(200)
            .insert_header("etag", etag)
            .set_body_bytes(bytes);
    };
    let range = range.to_str().unwrap().strip_prefix("bytes=").unwrap();
    let (start, end) = range.split_once('-').unwrap();
    let (start, end): (usize, usize) = (start.parse().unwrap(), end.parse().unwrap());
    ResponseTemplate::new(206)
        .insert_header("etag", etag)
        .insert_header(
            "content-range",
            format!("bytes {start}-{end}/{}", bytes.len()),
        )
        .set_body_bytes(&bytes[start..=end])
}

async fn assert_no_credential_reached(storage: &MockServer) {
    for request in storage.received_requests().await.unwrap() {
        for (name, value) in &request.headers {
            assert!(
                name != "authorization" && !name.as_str().starts_with("x-briefcase"),
                "{name} reached storage"
            );
            assert!(!value.to_str().unwrap().contains("test-token"));
        }
    }
}

#[tokio::test]
async fn a_download_follows_one_link_to_storage_and_leaves_the_credential_behind() {
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    Mock::given(method("GET"))
        .and(path("/api/v1/paths/c:ada/notes/plan.md"))
        .and(query_param("disposition", "attachment"))
        .and(query_param("direct", "true"))
        .and(header("authorization", "Bearer test-token"))
        .respond_with(link(&storage, "plan"))
        .expect(1)
        .mount(&api)
        .await;
    Mock::given(path("/plan"))
        .respond_with(|request: &Request| object(request, b"0123456789", "\"one\""))
        .mount(&storage)
        .await;
    let client = client(&api);
    let whole = client.download_at("c:ada", "notes/plan.md").await.unwrap();
    assert_eq!(whole.bytes().await.unwrap(), b"0123456789");

    Mock::given(path(format!("/api/v1/entries/{ID}/content")))
        .and(query_param("direct", "true"))
        .respond_with(link(&storage, "plan"))
        .mount(&api)
        .await;
    let range = Some(ByteRange::inclusive(2, 4));
    let part = client.read_content(ID, range).await.unwrap();
    assert_eq!(part.content_range(), Some("bytes 2-4/10"));
    assert_eq!(part.bytes().await.unwrap(), b"234");
    assert_no_credential_reached(&storage).await;
}

#[tokio::test]
async fn a_link_is_followed_once_only_over_https_and_never_shown() {
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    let download = format!("/api/v1/entries/{ID}/download");
    Mock::given(path(download.clone()))
        .respond_with(
            ResponseTemplate::new(307)
                .insert_header("location", "http://storage.example/plan?signature=secret"),
        )
        .up_to_n_times(1)
        .mount(&api)
        .await;
    let client = client(&api);
    let error = client.download(ID).await.unwrap_err();
    assert!(error.to_string().contains("https"));
    assert!(!format!("{error:?}").contains("secret"));

    // Storage that does not hand over the file leaves it to Briefcase itself.
    Mock::given(path(download.clone()))
        .and(query_param("direct", "true"))
        .respond_with(link(&storage, "moved"))
        .mount(&api)
        .await;
    Mock::given(path(download))
        .and(query_param("direct", "false"))
        .and(header("authorization", "Bearer test-token"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(b"relayed"))
        .mount(&api)
        .await;
    Mock::given(path("/moved"))
        .respond_with(link(&storage, "elsewhere"))
        .expect(1)
        .mount(&storage)
        .await;
    let relayed = client.download(ID).await.unwrap();
    assert_eq!(relayed.bytes().await.unwrap(), b"relayed");
    assert_eq!(storage.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
async fn answers_are_unpacked_but_stored_bytes_are_never() {
    // `{"connected":true}`, compressed.
    let packed: &[u8] = &[
        31, 139, 8, 0, 0, 0, 0, 0, 2, 255, 171, 86, 74, 206, 207, 203, 75, 77, 46, 73, 77, 81, 178,
        42, 41, 42, 77, 173, 5, 0, 205, 135, 196, 140, 18, 0, 0, 0,
    ];
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    let gzipped = || {
        ResponseTemplate::new(200)
            .insert_header("content-encoding", "gzip")
            .set_body_bytes(packed)
    };
    Mock::given(path("/api/v1/contacts/connection"))
        .and(header("accept-encoding", "gzip"))
        .respond_with(gzipped())
        .mount(&api)
        .await;
    Mock::given(path(format!("/api/v1/entries/{ID}/content")))
        .respond_with(gzipped())
        .mount(&api)
        .await;
    Mock::given(path(format!("/api/v1/entries/{ID}/download")))
        .respond_with(link(&storage, "logs.gz"))
        .mount(&api)
        .await;
    Mock::given(path("/logs.gz"))
        .respond_with(gzipped())
        .mount(&storage)
        .await;
    let client = client(&api);
    assert_eq!(
        client.connect_contacts(true).await.unwrap()["connected"],
        true
    );
    let relayed = client.read_content(ID, None).await.unwrap();
    assert_eq!(relayed.content_length(), Some(packed.len() as u64));
    assert_eq!(relayed.bytes().await.unwrap(), packed);
    let stored = client.download(ID).await.unwrap();
    assert_eq!(stored.bytes().await.unwrap(), packed);
}

#[tokio::test]
async fn a_large_download_arrives_in_ranges_and_never_mixes_two_versions() {
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    let bytes = Arc::new(content(33 * MIB + 5));
    let expired = {
        let bytes = Arc::clone(&bytes);
        move |request: &Request| {
            if request.headers.contains_key("range") {
                ResponseTemplate::new(403)
            } else {
                object(request, &bytes, "\"one\"")
            }
        }
    };
    let good = {
        let bytes = Arc::clone(&bytes);
        move |request: &Request| object(request, &bytes, "\"one\"")
    };
    let download = path(format!("/api/v1/entries/{ID}/download"));
    Mock::given(download)
        .respond_with(link(&storage, "expired"))
        .up_to_n_times(1)
        .mount(&api)
        .await;
    Mock::given(path(format!("/api/v1/entries/{ID}/download")))
        .and(header("authorization", "Bearer test-token"))
        .respond_with(link(&storage, "good"))
        .mount(&api)
        .await;
    Mock::given(path("/expired"))
        .respond_with(expired)
        .mount(&storage)
        .await;
    // One range is refused once for no lasting reason.
    Mock::given(path("/good"))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(1)
        .mount(&storage)
        .await;
    Mock::given(path("/good"))
        .respond_with(good)
        .mount(&storage)
        .await;

    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("big.bin");
    let client = client(&api);
    let written = client.download_to_file(ID, &file).await.unwrap();
    assert_eq!(written, bytes.len() as u64);
    assert_same(&std::fs::read(&file).unwrap(), &bytes);
    let requests = storage.received_requests().await.unwrap();
    let ranges = requests
        .iter()
        .filter(|request| request.url.path() == "/good" && request.headers.contains_key("range"));
    assert_eq!(ranges.count(), 4, "three ranges, one of them twice");
    assert_no_credential_reached(&storage).await;

    // The same address now holds other bytes: the ranges say so.
    storage.reset().await;
    let changed = Arc::clone(&bytes);
    Mock::given(path("/good"))
        .respond_with(move |request: &Request| {
            let etag = if request.headers.contains_key("range") {
                "\"two\""
            } else {
                "\"one\""
            };
            object(request, &changed, etag)
        })
        .mount(&storage)
        .await;
    std::fs::write(&file, b"kept").unwrap();
    let error = client.download_to_file(ID, &file).await.unwrap_err();
    assert_eq!(error.code(), Some("file_changed"));
    assert_eq!(std::fs::read(&file).unwrap(), b"kept");
    let left = std::fs::read_dir(folder.path()).unwrap().count();
    assert_eq!(left, 1, "no temporary file stays behind");
}

/// Storage that keeps the parts it is sent, and Briefcase asking for the rest.
#[derive(Clone, Default)]
struct Parts(Arc<Mutex<BTreeMap<usize, Vec<u8>>>>);

impl Parts {
    /// Mounts the call at `asked`, answering `done` once every part is there.
    async fn mount(&self, api: &MockServer, storage: &MockServer, asked: &str, done: Value) {
        let (parts, uri) = (self.clone(), storage.uri());
        Mock::given(method("POST"))
            .and(path(asked))
            .respond_with(move |request: &Request| {
                let body: Value = request.body_json().unwrap();
                let hashes = body["part_sha256"].as_array().unwrap();
                let held = parts.0.lock().unwrap();
                let missing: Vec<Value> = (1..=hashes.len())
                    .filter(|number| !held.contains_key(number))
                    .map(|number| {
                        json!({
                            "part_number": number,
                            "url": format!("{uri}/part/{number}?signature=secret"),
                            "headers": {"x-amz-checksum-sha256": hashes[number - 1]}
                        })
                    })
                    .collect();
                if missing.is_empty() {
                    return ResponseTemplate::new(200).set_body_json(&done);
                }
                ResponseTemplate::new(202).set_body_json(json!({
                    "upload_id": ID, "part_size": 8 * MIB, "part_count": hashes.len(),
                    "expires_at": "2099-01-01T00:00:00Z", "parts": missing
                }))
            })
            .mount(api)
            .await;
        let parts = self.clone();
        Mock::given(method("PUT"))
            .respond_with(move |request: &Request| {
                let number = request.url.path().rsplit('/').next().unwrap();
                assert_eq!(
                    request.headers["x-amz-checksum-sha256"].to_str().unwrap(),
                    sha256(&request.body)
                );
                let mut held = parts.0.lock().unwrap();
                held.insert(number.parse().unwrap(), request.body.clone());
                ResponseTemplate::new(200)
            })
            .mount(storage)
            .await;
    }

    fn joined(&self) -> Vec<u8> {
        self.0.lock().unwrap().values().flatten().copied().collect()
    }
}

#[tokio::test]
async fn a_large_upload_repeats_one_call_and_sends_only_the_parts_still_missing() {
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    let bytes = content(20 * MIB);
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), &bytes).unwrap();
    // The first answer is lost, and storage refuses one part once.
    Mock::given(path("/api/v1/uploads/direct"))
        .respond_with(ResponseTemplate::new(504))
        .up_to_n_times(1)
        .mount(&api)
        .await;
    Mock::given(path("/part/2"))
        .respond_with(ResponseTemplate::new(500))
        .up_to_n_times(1)
        .mount(&storage)
        .await;
    let parts = Parts::default();
    parts
        .mount(&api, &storage, "/api/v1/uploads/direct", entry())
        .await;
    let mut upload = Upload::file(Destination::Id(ID), file.path()).unwrap();
    upload.idempotency_key = Some(IdempotencyKey::new("one-upload").unwrap());
    client(&api).upload(&upload).await.unwrap();

    assert_same(&parts.joined(), &bytes);
    let sent = storage.received_requests().await.unwrap();
    let mut sent: Vec<&str> = sent.iter().map(|request| request.url.path()).collect();
    sent.sort_unstable();
    assert_eq!(sent, ["/part/1", "/part/2", "/part/2", "/part/3"]);
    let calls = api.received_requests().await.unwrap();
    assert_eq!(calls.len(), 4, "lost, all parts, the refused part, done");
    for call in &calls {
        assert_eq!(call.headers["idempotency-key"], "one-upload");
        let body: Value = call.body_json().unwrap();
        assert_eq!(body["sha256"], sha256(&bytes));
        assert_eq!(body["size"], bytes.len());
        assert_eq!(body["parent_id"], ID.to_string());
    }
    assert_no_credential_reached(&storage).await;
}

#[tokio::test]
async fn an_upload_that_storage_keeps_refusing_ends_without_showing_a_link() {
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    Mock::given(method("PUT"))
        .respond_with(ResponseTemplate::new(400))
        .with_priority(1)
        .mount(&storage)
        .await;
    Parts::default()
        .mount(&api, &storage, "/api/v1/uploads/direct", entry())
        .await;
    let upload = Upload::bytes(Destination::Id(ID), "big.bin", content(9 * MIB));
    let error = client(&api).upload(&upload).await.unwrap_err();
    assert!(error.to_string().contains("400"), "{error}");
    assert!(!format!("{error:?}").contains("secret"), "{error:?}");
}

#[tokio::test]
async fn a_drive_without_direct_uploads_gets_the_same_upload_through_briefcase() {
    let api = MockServer::start().await;
    Mock::given(path("/api/v1/uploads/direct"))
        .respond_with(refusal(409, "direct_upload_unavailable"))
        .expect(1)
        .mount(&api)
        .await;
    Mock::given(path("/api/v1/uploads"))
        .and(header("idempotency-key", "one-upload"))
        .respond_with(ResponseTemplate::new(201).set_body_json(entry()))
        .expect(2)
        .mount(&api)
        .await;
    let client = client(&api);
    // Of these two only the first is worth asking about.
    for size in [8 * MIB + 1, 8 * MIB] {
        let mut upload = Upload::bytes(Destination::Id(ID), "big.bin", content(size));
        upload.idempotency_key = Some(IdempotencyKey::new("one-upload").unwrap());
        assert_eq!(client.upload(&upload).await.unwrap().id, ID);
    }
}

#[tokio::test]
async fn an_attempt_that_expired_is_sent_again_under_another_key() {
    let api = MockServer::start().await;
    Mock::given(path("/api/v1/uploads/direct"))
        .respond_with(refusal(409, "multipart_expired"))
        .expect(1)
        .mount(&api)
        .await;
    Mock::given(path("/api/v1/uploads"))
        .and(header("idempotency-key", "one-upload-again"))
        .respond_with(ResponseTemplate::new(201).set_body_json(entry()))
        .expect(1)
        .mount(&api)
        .await;
    let mut upload = Upload::bytes(Destination::Id(ID), "big.bin", content(9 * MIB));
    upload.idempotency_key = Some(IdempotencyKey::new("one-upload").unwrap());
    assert_eq!(client(&api).upload(&upload).await.unwrap().id, ID);
}

#[tokio::test]
async fn a_download_that_breaks_leaves_the_local_file_alone() {
    // Promises more bytes than it sends.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let _ = socket.readable().await;
        let head = b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nnew";
        tokio::io::AsyncWriteExt::write_all(&mut socket, head)
            .await
            .unwrap();
    });
    let folder = tempfile::tempdir().unwrap();
    let local = folder.path().join("notes.txt");
    std::fs::write(&local, "old").unwrap();
    let config = Config::new(&format!("http://{address}/api/v1/")).unwrap();
    let client = Client::new_unchecked(config.with_token("test-token")).unwrap();
    let stream = client.download(ID).await.unwrap();
    stream.write_to_file(&local).await.unwrap_err();
    assert_eq!(std::fs::read(&local).unwrap(), b"old");
    assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
}

#[tokio::test]
async fn a_reservations_bytes_go_to_storage_with_only_the_capability_to_ask() {
    let (api, storage) = (MockServer::start().await, MockServer::start().await);
    let bytes = content(9 * MIB);
    let parts = Parts::default();
    let staged = json!({
        "operation_id": ID, "upload_id": ID, "state": "staged",
        "expires_at": "2099-01-01T00:00:00Z", "published_entry_id": null
    });
    let asked = format!("/api/v1/obo/uploads/{ID}/parts");
    parts.mount(&api, &storage, &asked, staged).await;
    let status = client(&api)
        .transfer_delegated_upload_directly(
            ID,
            UploadCapability::new("only-this").unwrap(),
            &UploadSource::Bytes(bytes.clone()),
        )
        .await
        .unwrap();
    assert_eq!(status.state, DelegatedUploadState::Staged);
    assert_same(&parts.joined(), &bytes);
    for call in api.received_requests().await.unwrap() {
        assert_eq!(call.headers["x-briefcase-upload-capability"], "only-this");
        assert!(!call.headers.contains_key("authorization"));
    }
    assert_no_credential_reached(&storage).await;
}
