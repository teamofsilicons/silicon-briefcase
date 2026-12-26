//! Files that go straight between their sender or reader and the bucket.
//!
//! ```bash
//! BRIEFCASE_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5460/briefcase_mig \
//!   cargo test --lib api::direct_tests -- --test-threads=1
//! ```

use std::sync::Arc;

use axum::{
    body::Body,
    http::{HeaderMap, Method, Request, StatusCode, header},
};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tower::ServiceExt as _;
use uuid::Uuid;

use super::{
    archive_tests::publish,
    delegation_tests::{delegated, proof},
    drive_access_tests::in_drive,
    drives_tests::{World, code},
    memory_store::MemoryStore,
};

const PART: usize = 8 * 1_048_576;

fn file() -> Vec<u8> {
    (0..=250).cycle().take(PART + 1_000).collect()
}

fn hashes(bytes: &[u8]) -> (String, Vec<String>) {
    let hash = |bytes: &[u8]| hex::encode(Sha256::digest(bytes));
    (hash(bytes), bytes.chunks(PART).map(hash).collect())
}

fn part_numbers(body: &Value) -> Vec<u64> {
    body["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| part["part_number"].as_u64())
        .collect()
}

async fn send(
    w: &World,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<&Value>,
) -> anyhow::Result<(StatusCode, HeaderMap, Vec<u8>)> {
    let mut request = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    if body.is_some() {
        request = request.header(header::CONTENT_TYPE, "application/json");
    }
    let body = body.map_or_else(Body::empty, |value| Body::from(value.to_string()));
    let response = w.f.router.clone().oneshot(request.body(body)?).await?;
    let (parts, body) = response.into_parts();
    let bytes = axum::body::to_bytes(body, 1 << 25).await?;
    Ok((parts.status, parts.headers, bytes.to_vec()))
}

#[tokio::test]
#[allow(clippy::too_many_lines, reason = "one scenario, read top to bottom")]
async fn one_repeated_call_sends_resumes_and_finishes_an_upload() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "films", None, None).await?;
    let bytes = file();
    let (sha256, part_sha256) = hashes(&bytes);
    let manifest = json!({
        "parent_id": folder, "name": "film.mp4", "content_type": "video/mp4",
        "size": bytes.len(), "sha256": sha256, "part_sha256": part_sha256,
    });
    let bearer = format!("Bearer {}", w.ada.token);
    let step = async |manifest: &Value, key: &str, country: &str| {
        let headers = [
            ("authorization", bearer.as_str()),
            ("idempotency-key", key),
            ("cloudfront-viewer-country", country),
        ];
        let uri = "/api/v1/uploads/direct";
        let (status, _, body) = send(&w, Method::POST, uri, &headers, Some(manifest)).await?;
        anyhow::Ok((status, serde_json::from_slice::<Value>(&body)?))
    };

    let key = Uuid::now_v7().to_string();
    let (status, body) = step(&manifest, &key, "IN").await?;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(part_numbers(&body), [1, 2]);
    assert_eq!(body["part_size"], PART);
    let link = |body: &Value, index: usize| {
        body["parts"][index]["url"]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    };
    assert!(link(&body, 0).starts_with("https://fast.test/"), "{body}");

    // What this upload may still bring leaves no room for another one like it.
    let limit = async |bytes: Option<usize>| {
        sqlx::query(
            "INSERT INTO briefcase.organization_usage \
                    (org_id, daily_window, daily_upload_bytes, daily_upload_limit_bytes) \
             VALUES ($1, CURRENT_DATE, 0, $2) ON CONFLICT (org_id) \
             DO UPDATE SET daily_upload_limit_bytes = EXCLUDED.daily_upload_limit_bytes",
        )
        .bind(&w.ada.uuid)
        .bind(bytes.map(i64::try_from).transpose()?)
        .execute(&w.f.admin)
        .await?;
        anyhow::Ok(())
    };
    limit(Some(bytes.len() * 3 / 2)).await?;
    let mut second = manifest.clone();
    second["name"] = json!("sequel.mp4");
    let (_, body_2) = step(&second, &Uuid::now_v7().to_string(), "IN").await?;
    assert_eq!(code(&body_2), "daily_upload_limit_exhausted", "{body_2}");

    // One part arrives, the sender is interrupted, and asks again: only the other is missing.
    store.put_part(&link(&body, 0), bytes[..PART].to_vec())?;
    let (status, body) = step(&manifest, &key, "US").await?;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(part_numbers(&body), [2]);
    assert!(link(&body, 0).starts_with("https://near.test/"), "{body}");

    // Bytes that are not the promised ones do not count.
    store.put_part(&link(&body, 0), vec![0; bytes.len() - PART])?;
    let (_, body) = step(&manifest, &key, "US").await?;
    assert_eq!(part_numbers(&body), [2]);

    store.put_part(&link(&body, 0), bytes[PART..].to_vec())?;
    let (status, stored) = step(&manifest, &key, "US").await?;
    assert_eq!(status, StatusCode::CREATED, "{stored}");
    assert_eq!(stored["size"], bytes.len());
    // A lost answer is asked for again, and is the same file.
    let (status, again) = step(&manifest, &key, "US").await?;
    assert_eq!(status, StatusCode::CREATED, "{again}");
    assert_eq!(again["id"], stored["id"]);
    limit(None).await?;

    let id = stored["id"].as_str().unwrap_or_default();
    let auth = [("authorization", bearer.as_str())];
    let uri = format!("/api/v1/entries/{id}/download");
    let (status, _, read) = send(&w, Method::GET, &uri, &auth, None).await?;
    assert_eq!(status, StatusCode::OK);
    assert!(read == bytes, "the stored file is the sent file");

    // A drive with its own bucket is refused, and the key is still free for the ordinary route.
    sqlx::query(
        "INSERT INTO briefcase.organization_storage_configs(org_id, storage_config_id, status, \
                bucket_name, region, role_arn, bucket_prefix, aws_account_id, encryption_mode, \
                created_by_type, created_by_id, external_id) \
         VALUES ($1, $2, 'active', 'their-bucket', 'us-east-1', \
                'arn:aws:iam::123456789012:role/briefcase', 'objects/', '123456789012', 'sse_s3', \
                'carbon', $1, repeat('b', 64))",
    )
    .bind(&w.ada.uuid)
    .bind(Uuid::now_v7())
    .execute(&w.f.admin)
    .await?;
    let refused = Uuid::now_v7().to_string();
    let (status, body) = step(&manifest, &refused, "IN").await?;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(code(&body), "direct_upload_unavailable");
    let claimed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM briefcase.idempotency_records WHERE idempotency_key = $1",
    )
    .bind(&refused)
    .fetch_one(&w.f.admin)
    .await?;
    assert_eq!(claimed, 0);
    sqlx::query("DELETE FROM briefcase.organization_storage_configs WHERE org_id = $1")
        .bind(&w.ada.uuid)
        .execute(&w.f.admin)
        .await?;

    for (field, value, expected) in [
        ("part_sha256", json!([sha256]), "invalid_part_checksums"),
        ("sha256", json!("nonsense"), "invalid_sha256"),
        ("size", json!(0), "invalid_multipart_size"),
    ] {
        let mut wrong = manifest.clone();
        wrong[field] = value;
        let (status, body) = step(&wrong, &Uuid::now_v7().to_string(), "US").await?;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(code(&body), expected);
    }
    // Someone who may not write there gets no links.
    let headers = [
        ("authorization", format!("Bearer {}", w.bob.token)),
        ("idempotency-key", Uuid::now_v7().to_string()),
    ];
    let headers = headers
        .each_ref()
        .map(|(name, value)| (*name, value.as_str()));
    let uri = "/api/v1/uploads/direct";
    let (status, _, _) = send(&w, Method::POST, uri, &headers, Some(&manifest)).await?;
    assert_eq!(status, StatusCode::NOT_FOUND);
    Ok(())
}

#[tokio::test]
async fn readers_that_ask_are_sent_to_storage_for_large_files() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "papers", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let large = vec![7_u8; 1_048_576];
    let kind = "application/pdf";
    let big = publish(&w, &store, &own, &folder, "big.pdf", kind, &large).await?;
    let small = publish(&w, &store, &own, &folder, "small.pdf", kind, b"%PDF").await?;
    let bearer = format!("Bearer {}", w.ada.token);
    let auth = ("authorization", bearer.as_str());
    let get = |uri: String, tag: Option<String>| {
        let w = &w;
        async move {
            let tag = tag.unwrap_or_else(|| "\"other\"".to_owned());
            send(w, Method::GET, &uri, &[auth, ("if-none-match", &tag)], None).await
        }
    };

    let download = format!("/api/v1/entries/{big}/download");
    let (status, headers, body) = get(format!("{download}?direct=true"), None).await?;
    assert_eq!(status, StatusCode::TEMPORARY_REDIRECT);
    assert!(body.is_empty());
    let location = url::Url::parse(headers["location"].to_str()?)?;
    assert_eq!(location.host_str(), Some("files.test"));
    let query = |name: &str| {
        location
            .query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
            .unwrap_or_default()
    };
    assert_eq!(query("type"), "application/octet-stream");
    assert!(query("disposition").starts_with("attachment; filename=\"big.pdf\""));

    // Nobody who did not ask is redirected, and a small file is quicker relayed.
    let (status, headers, body) = get(download.clone(), None).await?;
    assert_eq!((status, body.len()), (StatusCode::OK, large.len()));
    assert_eq!(headers["cache-control"], "private, no-cache");
    let tag = headers["etag"].to_str()?.to_owned();
    let (status, _, body) =
        get(format!("/api/v1/entries/{small}/content?direct=true"), None).await?;
    assert_eq!((status, body.as_slice()), (StatusCode::OK, &b"%PDF"[..]));
    // Whoever holds these bytes already gets neither.
    let (status, _, body) = get(format!("{download}?direct=true"), Some(tag)).await?;
    assert_eq!((status, body.len()), (StatusCode::NOT_MODIFIED, 0));

    let by_path = format!("/api/v1/paths/{}/papers/big.pdf", w.ada.id);
    let uri = format!("{by_path}?disposition=inline&direct=true");
    let (status, headers, _) = get(uri, None).await?;
    assert_eq!(status, StatusCode::TEMPORARY_REDIRECT);
    assert!(headers["location"].to_str()?.contains("inline"));

    // The link anyone may open works the same way, and not before it is opened.
    let public = format!(
        "/api/v1/public/{}/papers/big.pdf?view=inline&direct=true",
        w.ada.id
    );
    let (status, _, _) = send(&w, Method::GET, &public, &[], None).await?;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let access = format!("/api/v1/entries/{big}/link-access");
    let (status, body) = w
        .call(&w.ada, Method::PUT, &access, Some(json!({"enabled": true})))
        .await?;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, headers, _) = send(&w, Method::GET, &public, &[], None).await?;
    assert_eq!(status, StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(headers["access-control-allow-origin"], "*");
    Ok(())
}

/// What DM's page does: its server reserves and commits, the browser sends the
/// parts with nothing but the reservation's capability.
#[tokio::test]
async fn an_apps_page_sends_the_parts_itself() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let scopes = [
        "briefcase.uploads.reserve",
        "briefcase.uploads.commit",
        "briefcase.uploads.cancel",
    ];
    let issuers = scopes.map(|scope| format!("{scope}=dm")).join(" ");
    let Some(w) = World::build(&issuers, "", Some(Arc::new(store.clone()))).await? else {
        return Ok(());
    };
    let token = "sap_dm_bob_direct_upload";
    proof(&w, token, "dm", &w.bob, "carbon", &scopes).await;
    let bytes = file();
    let (sha256, part_sha256) = hashes(&bytes);
    let reserve = async |operation: Uuid| {
        let body = json!({
            "operation_id": operation, "parent_path": "", "name": format!("{operation}.mp4"),
            "content_type": "video/mp4", "size": bytes.len(), "sha256": sha256,
        });
        let (status, body) = delegated(&w, token, "/api/v1/obo/uploads/reserve", body).await?;
        anyhow::ensure!(status == StatusCode::OK, "{body}");
        let text = |name: &str| body[name].as_str().unwrap_or_default().to_owned();
        Ok((text("upload_id"), text("capability")))
    };
    let step = async |upload: &str, capability: &str, parts: &[String]| {
        let uri = format!("/api/v1/obo/uploads/{upload}/parts");
        let headers = [("x-briefcase-upload-capability", capability)];
        let body = json!({ "part_sha256": parts });
        let (status, headers, body) = send(&w, Method::POST, &uri, &headers, Some(&body)).await?;
        assert_eq!(headers["access-control-allow-origin"], "*");
        anyhow::Ok((status, serde_json::from_slice::<Value>(&body)?))
    };

    let operation = Uuid::now_v7();
    let (upload, capability) = reserve(operation).await?;
    // The browser asks first whether this page may call.
    let preflight = [
        ("origin", "https://dm.teamofsilicons.com"),
        ("access-control-request-method", "POST"),
        (
            "access-control-request-headers",
            "content-type,x-briefcase-upload-capability",
        ),
    ];
    let uri = format!("/api/v1/obo/uploads/{upload}/parts");
    let (status, headers, _) = send(&w, Method::OPTIONS, &uri, &preflight, None).await?;
    assert_eq!(status, StatusCode::OK);
    assert!(headers.contains_key("access-control-allow-headers"));

    let (status, _) = step(&upload, &"0".repeat(64), &part_sha256).await?;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // Parts that do not fit the reservation change nothing about it.
    let (status, body) = step(&upload, &capability, &part_sha256[..1]).await?;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");

    let (status, body) = step(&upload, &capability, &part_sha256).await?;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    assert_eq!(part_numbers(&body), [1, 2]);
    for (part, chunk) in body["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .zip(bytes.chunks(PART))
    {
        store.put_part(part["url"].as_str().unwrap_or_default(), chunk.to_vec())?;
    }
    let commit = json!({ "operation_id": operation, "upload_id": upload });
    let uri = "/api/v1/obo/uploads/commit";
    let (status, body) = delegated(&w, token, uri, commit.clone()).await?;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    let (status, body) = step(&upload, &capability, &part_sha256).await?;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["state"], "staged");
    // The capability is spent with the last step, and only the app can publish.
    let (status, _) = step(&upload, &capability, &part_sha256).await?;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body) = delegated(&w, token, uri, commit).await?;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["state"], "committed");

    // Stopping an upload that began frees its parts in minutes, not at the end of its day.
    let operation = Uuid::now_v7();
    let (upload, capability) = reserve(operation).await?;
    let (status, body) = step(&upload, &capability, &part_sha256).await?;
    assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    let uri = "/api/v1/obo/uploads/cancel";
    let (status, body) = delegated(&w, token, uri, json!({ "operation_id": operation })).await?;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (soon, uploaded): (bool, bool) = sqlx::query_as(
        "SELECT cleanup_after < clock_timestamp() + interval '1 hour', status = 'cleanup_pending' \
           FROM briefcase.delegated_uploads WHERE upload_id = $1",
    )
    .bind(Uuid::parse_str(&upload)?)
    .fetch_one(&w.f.admin)
    .await?;
    assert!(soon && uploaded);
    let (status, _) = step(&upload, &capability, &part_sha256).await?;
    assert_eq!(status, StatusCode::NOT_FOUND);
    Ok(())
}

/// One file as a browser's form sends it.
fn form(name: &str, bytes: &[u8]) -> Vec<u8> {
    [
        format!(
            "--edge\r\ncontent-disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\
             content-type: video/mp4\r\n\r\n"
        )
        .as_bytes(),
        bytes,
        b"\r\n--edge--\r\n",
    ]
    .concat()
}

#[tokio::test]
async fn a_page_of_the_website_sends_a_file_with_a_ticket_and_no_sign_in() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let site = "https://briefcase.example";
    let bearer = format!("Bearer {}", w.ada.token);
    let tickets = "/api/v1/uploads/tickets";
    let (status, _, _) = send(&w, Method::POST, tickets, &[], None).await?;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let signed_in = [("authorization", bearer.as_str())];
    let (status, headers, body) = send(&w, Method::POST, tickets, &signed_in, None).await?;
    assert_eq!(status, StatusCode::CREATED);
    // Only the website's server asks for one: no page may read the answer.
    assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    let body: Value = serde_json::from_slice(&body)?;
    let ticket = body["ticket"].as_str().unwrap_or_default().to_owned();
    assert!(!body.to_string().contains(&w.ada.token));
    assert_eq!(body["url"], format!("{site}/api/v1/uploads"));

    // The browser asks first. The website's pages may send a file; no other page may.
    let allowed = async |origin: &str| {
        let preflight = [
            ("origin", origin),
            ("access-control-request-method", "POST"),
            (
                "access-control-request-headers",
                "idempotency-key,x-briefcase-upload-ticket",
            ),
        ];
        let uri = "/api/v1/uploads";
        let (_, headers, _) = send(&w, Method::OPTIONS, uri, &preflight, None).await?;
        assert!(!headers.contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS));
        anyhow::Ok(headers.get(header::ACCESS_CONTROL_ALLOW_ORIGIN).cloned())
    };
    assert_eq!(
        allowed(site).await?,
        Some(http::HeaderValue::from_static(site))
    );
    for other in [
        "https://dm.briefcase.example",
        "https://briefcase.example.evil.example",
        "http://briefcase.example",
        "null",
    ] {
        assert_eq!(allowed(other).await?, None, "{other}");
    }

    let upload = async |ticket: &str, name: &str| {
        let request = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/uploads")
            .header(header::ORIGIN, site)
            .header("x-briefcase-upload-ticket", ticket)
            .header("idempotency-key", Uuid::now_v7().to_string())
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=edge")
            .body(Body::from(form(name, b"moving pictures")))?;
        let response = w.f.router.clone().oneshot(request).await?;
        let (parts, body) = response.into_parts();
        let body = axum::body::to_bytes(body, 1 << 20).await?;
        assert_eq!(parts.headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], site);
        anyhow::Ok((parts.status, serde_json::from_slice::<Value>(&body)?))
    };
    let (status, body) = upload(&ticket, "film.mp4").await?;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["name"], "film.mp4");
    assert_eq!(body["size_bytes"], 15, "{body}");
    let (status, body) = upload("bm90IGEgdGlja2V0IG9mIG91cnMgYXQgYWxs", "other.mp4").await?;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(code(&body), "upload_ticket_invalid");

    // It opens no other route.
    let header = [("x-briefcase-upload-ticket", ticket.as_str())];
    let (status, _, _) = send(&w, Method::GET, "/api/v1/me", &header, None).await?;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    Ok(())
}
