//! What the render function makes of files, from the worker's call to the reader's answer.

use std::{collections::HashMap, sync::Arc};

use axum::{
    body::Body,
    http::{HeaderMap, Method, Request, StatusCode},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use tower::ServiceExt as _;
use uuid::Uuid;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{body_string_contains, method},
};

use super::{
    archive_tests::publish, drive_access_tests::in_drive, drives_tests::World,
    memory_store::MemoryStore,
};
use crate::{
    application::{ports::ObjectKey, service::SearchQuery},
    infrastructure::render::RenderFunction,
    worker::{maintenance, previews},
};

const JPEG: [u8; 6] = [0xff, 0xd8, 0xff, 0xe0, 0, 1];

async fn answers(server: &MockServer, name: &str, answer: ResponseTemplate) {
    Mock::given(method("POST"))
        .and(body_string_contains(name))
        .respond_with(answer)
        .mount(server)
        .await;
}

/// A render function that fails for every file it has no answer for: the files other tests left.
async fn render_function() -> MockServer {
    let server = MockServer::start().await;
    let failed = ResponseTemplate::new(200)
        .insert_header("x-amz-function-error", "Unhandled")
        .set_body_json(json!({"errorType": "NotOfThisTest"}));
    Mock::given(method("POST"))
        .respond_with(failed)
        .with_priority(u8::MAX)
        .mount(&server)
        .await;
    server
}

async fn read(w: &World, uri: String) -> anyhow::Result<(StatusCode, HeaderMap, Vec<u8>)> {
    let request = Request::get(uri).header("authorization", format!("Bearer {}", w.ada.token));
    let response =
        w.f.router
            .clone()
            .oneshot(request.body(Body::empty())?)
            .await?;
    let (parts, body) = response.into_parts();
    let bytes = axum::body::to_bytes(body, 1 << 24).await?;
    Ok((parts.status, parts.headers, bytes.to_vec()))
}

/// What a folder's listing says of each file's picture.
async fn pictures(w: &World, folder: &str) -> anyhow::Result<HashMap<String, Value>> {
    let uri = format!("/api/v1/entries?parent_id={folder}");
    let (_, listed) = w.call(&w.ada, Method::GET, &uri, None).await?;
    let items = listed["items"].as_array().cloned().unwrap_or_default();
    Ok(items
        .into_iter()
        .map(|entry| {
            let id = entry["id"].as_str().unwrap_or_default().to_owned();
            (id, entry["picture"].clone())
        })
        .collect())
}

async fn object_key(w: &World, entry: &str) -> anyhow::Result<ObjectKey> {
    let key: String =
        sqlx::query_scalar("SELECT object_key FROM briefcase.entry_versions WHERE entry_id = $1")
            .bind(Uuid::parse_str(entry)?)
            .fetch_one(&w.f.admin)
            .await?;
    Ok(ObjectKey::new(key)?)
}

#[tokio::test]
#[allow(clippy::too_many_lines, reason = "one scenario, read top to bottom")]
async fn documents_and_sound_get_a_picture_words_and_a_light_copy() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "desk", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let mark = Uuid::now_v7().simple().to_string();
    let name = |kind: &str| format!("{mark}-{kind}");
    let pdf = (name("plan.pdf"), "application/pdf");
    let sound = (name("call.wav"), "audio/wav");
    let broken = (name("odd.pdf"), "application/pdf");
    let loud = vec![1_u8; 1 << 20];
    let pdf_id = publish(&w, &store, &own, &folder, &pdf.0, pdf.1, b"%PDF").await?;
    let sound_id = publish(&w, &store, &own, &folder, &sound.0, sound.1, &loud).await?;
    let broken_id = publish(&w, &store, &own, &folder, &broken.0, broken.1, b"%PDF").await?;

    let uri = format!("/api/v1/entries/{pdf_id}/link-access");
    let on = Some(json!({"enabled": true}));
    assert_eq!(
        w.call(&w.ada, Method::PUT, &uri, on).await?.0,
        StatusCode::OK
    );
    let public = format!("/api/v1/public/{}/desk/{}?view=preview", w.ada.id, pdf.0);
    assert_eq!(read(&w, public.clone()).await?.0, StatusCode::NOT_FOUND);

    let function = render_function().await;
    let picture = json!({
        "content_type": "image/jpeg", "data": STANDARD.encode(JPEG), "width": 565, "height": 800,
    });
    let made = json!({"image": picture, "text": "a zeppelin\u{0} over Pune", "audio": null, "error": null});
    answers(
        &function,
        &pdf.0,
        ResponseTemplate::new(200).set_body_json(made),
    )
    .await;
    let made = json!({
        "image": picture, "text": null, "audio": {"size": 5, "duration_ms": 9}, "error": null,
    });
    answers(
        &function,
        &sound.0,
        ResponseTemplate::new(200).set_body_json(made),
    )
    .await;
    let failed = ResponseTemplate::new(200)
        .insert_header("x-amz-function-error", "Unhandled")
        .set_body_json(json!({"errorType": "Network"}));
    answers(&function, &broken.0, failed).await;

    // Before the worker has looked: a picture will follow, and the card is nothing to keep.
    assert_eq!(pictures(&w, &folder).await?[&pdf_id], "pending");
    let (_, headers, _) = read(&w, format!("/api/v1/entries/{pdf_id}/preview")).await?;
    assert_eq!(headers["content-type"], "image/svg+xml");
    assert_eq!(headers["cache-control"], "private, no-store");
    let reader = RenderFunction::at(&function.uri());
    maintenance::run(&w.f.admin).await?;
    previews::run(&w.f.admin, &store, Some(&reader), 1_000).await?;
    // The light copy is stored by the function itself.
    store.insert(
        &object_key(&w, &sound_id).await?.light_copy(),
        b"light".to_vec(),
    );

    let preview = format!("/api/v1/entries/{pdf_id}/preview");
    let (status, headers, bytes) = read(&w, preview.clone()).await?;
    assert_eq!((status, bytes.as_slice()), (StatusCode::OK, &JPEG[..]));
    assert_eq!(headers["content-type"], "image/jpeg");
    assert_eq!(headers["cache-control"], "private, no-cache");
    assert_eq!(pictures(&w, &folder).await?[&pdf_id], "ready");
    // Kept by whoever read it: asked again, nothing travels.
    let again = Request::get(preview)
        .header("authorization", format!("Bearer {}", w.ada.token))
        .header("if-none-match", headers["etag"].clone());
    let again =
        w.f.router
            .clone()
            .oneshot(again.body(Body::empty())?)
            .await?;
    assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
    let (status, _, bytes) = read(&w, public).await?;
    assert_eq!((status, bytes.as_slice()), (StatusCode::OK, &JPEG[..]));
    let (_, found) = w
        .call(&w.ada, Method::GET, "/api/v1/search?q=zeppelin", None)
        .await?;
    assert_eq!(found["items"][0]["entry"]["id"], pdf_id.as_str(), "{found}");

    let content = format!("/api/v1/entries/{sound_id}/content");
    let (_, plain, bytes) = read(&w, content.clone()).await?;
    assert_eq!(
        (plain["content-type"].to_str()?, bytes.len()),
        ("audio/wav", 1 << 20)
    );
    let (status, light, bytes) = read(&w, format!("{content}?light=true&direct=true")).await?;
    assert_eq!((status, bytes.as_slice()), (StatusCode::OK, &b"light"[..]));
    assert_eq!(light["content-type"], "audio/ogg");
    assert_ne!(light["etag"], plain["etag"]);
    let (_, headers, _) = read(&w, format!("/api/v1/entries/{pdf_id}/content?light=true")).await?;
    assert_eq!(headers["content-type"], "application/pdf");

    // A try that failed waits its turn; after the last one the file has its card and no words.
    let state = async || -> anyhow::Result<(String, i16, String)> {
        Ok(sqlx::query_as(
            "SELECT preview.status, preview.attempts, document.extraction_status \
               FROM briefcase.entry_previews AS preview \
               JOIN briefcase.search_documents AS document USING (org_id, entry_id) \
              WHERE entry_id = $1",
        )
        .bind(Uuid::parse_str(&broken_id)?)
        .fetch_one(&w.f.admin)
        .await?)
    };
    let waiting = ("pending".to_owned(), 1, "pending".to_owned());
    assert_eq!(state().await?, waiting);
    previews::run(&w.f.admin, &store, Some(&reader), 1_000).await?;
    assert_eq!(state().await?, waiting);
    sqlx::query(
        "ALTER TABLE briefcase.entry_previews DISABLE TRIGGER entry_previews_set_updated_at",
    )
    .execute(&w.f.admin)
    .await?;
    sqlx::query(
        "UPDATE briefcase.entry_previews SET attempts = 4, \
                updated_at = clock_timestamp() - interval '1 day' WHERE entry_id = $1",
    )
    .bind(Uuid::parse_str(&broken_id)?)
    .execute(&w.f.admin)
    .await?;
    sqlx::query(
        "ALTER TABLE briefcase.entry_previews ENABLE TRIGGER entry_previews_set_updated_at",
    )
    .execute(&w.f.admin)
    .await?;
    previews::run(&w.f.admin, &store, Some(&reader), 1_000).await?;
    let settled = ("ready".to_owned(), 4, "unsupported".to_owned());
    assert_eq!(state().await?, settled);
    assert_eq!(pictures(&w, &folder).await?[&broken_id], Value::Null);
    Ok(())
}

/// Without the right to ask the function, or to open the file, a file keeps all its tries.
#[tokio::test]
async fn a_missing_right_uses_up_no_tries() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "desk", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let name = format!("{}.pdf", Uuid::now_v7().simple());
    let id = publish(&w, &store, &own, &folder, &name, "application/pdf", b"%PDF").await?;
    maintenance::run(&w.f.admin).await?;
    let state = async || -> anyhow::Result<(String, i16)> {
        Ok(sqlx::query_as(
            "SELECT status, attempts FROM briefcase.entry_previews WHERE entry_id = $1",
        )
        .bind(Uuid::parse_str(&id)?)
        .fetch_one(&w.f.admin)
        .await?)
    };
    let denied = ResponseTemplate::new(403)
        .insert_header("x-amzn-errortype", "AccessDeniedException")
        .set_body_json(json!({"Message": "not authorized to perform: lambda:InvokeFunction"}));
    let unopened = ResponseTemplate::new(200)
        .insert_header("x-amz-function-error", "Unhandled")
        .set_body_json(json!({"errorType": "Network", "errorMessage": "HTTP 403"}));
    for answer in [denied, unopened] {
        let function = render_function().await;
        answers(&function, &name, answer).await;
        let reader = RenderFunction::at(&function.uri());
        for _ in 0..6 {
            previews::run(&w.f.admin, &store, Some(&reader), 1_000).await?;
            assert_eq!(state().await?, ("pending".to_owned(), 0));
        }
    }
    Ok(())
}

/// A list of numbers can hold more distinct words than one row of the index takes.
#[tokio::test]
async fn a_file_with_too_many_words_is_found_by_its_first_ones() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "lists", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let name = format!("{}.pdf", Uuid::now_v7().simple());
    let id = publish(&w, &store, &own, &folder, &name, "application/pdf", b"%PDF").await?;
    let numbers: Vec<String> = (1_000_000..1_130_000).map(|n| n.to_string()).collect();
    let made = json!({"image": null, "text": numbers.join(" "), "audio": null, "error": null});
    let function = render_function().await;
    let made = ResponseTemplate::new(200).set_body_json(made);
    answers(&function, &name, made).await;
    maintenance::run(&w.f.admin).await?;
    let reader = RenderFunction::at(&function.uri());
    previews::run(&w.f.admin, &store, Some(&reader), 1_000).await?;
    let (_, found) = w
        .call(&w.ada, Method::GET, "/api/v1/search?q=1000007", None)
        .await?;
    assert_eq!(found["items"][0]["entry"]["id"], id.as_str(), "{found}");
    Ok(())
}

/// Closeness of meaning orders files that share no word with the question, and only
/// files the asker may read are ranked.
#[tokio::test]
async fn meaning_finds_files_without_a_shared_word() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let folder = w.folder(&w.ada, "ideas", None, None).await?;
    let own = in_drive(&w, &w.ada, &w.ada).await?;
    let mut ids = Vec::new();
    for (name, embedding) in [
        ("near.txt", vec![0.9_f32, 0.3, -0.3]),
        ("exact.txt", vec![0.6, 0.6, -0.5]),
        ("far.txt", vec![-0.7, -0.7, 0.1]),
        ("other-model.txt", vec![1.0, 1.0]),
    ] {
        let id = publish(&w, &store, &own, &folder, name, "text/plain", b"-").await?;
        sqlx::query(
            "UPDATE briefcase.search_documents SET embedding = $2, embedding_model = 'test', \
                    embedding_version_id = $1, embedding_status = 'indexed', \
                    embedding_updated_at = clock_timestamp() WHERE entry_id = $1",
        )
        .bind(Uuid::parse_str(&id)?)
        .bind(embedding)
        .execute(&w.f.admin)
        .await?;
        ids.push(id);
    }
    let query = SearchQuery {
        query: "airships".to_owned(),
        filter: None,
        limit: 10,
    };
    let found = async |who| -> anyhow::Result<Vec<String>> {
        let context = in_drive(&w, who, &w.ada).await?;
        Ok(w.f
            .state
            .metadata
            .search_with_embedding(&context, &query, Some(&[0.6, 0.6, -0.5]))
            .await
            .map_err(|error| anyhow::anyhow!("{error:?}"))?
            .into_iter()
            .map(|result| result.entry.entry.id.to_string())
            .collect())
    };
    assert_eq!(found(&w.ada).await?, [&*ids[1], &*ids[0], &*ids[2]]);

    let (status, _): (_, Value) = w
        .share(&w.ada, &ids[2], "carbon", &w.bob.id, &["read"])
        .await?;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(found(&w.bob).await?, [&*ids[2]]);
    Ok(())
}
