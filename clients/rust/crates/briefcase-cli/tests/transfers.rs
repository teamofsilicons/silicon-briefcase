//! Moving files: how many trips a command makes, several files at once, and
//! an upload that goes on where the last run stopped.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use common::{
    ENTRY_ID, FOLDER_ID, Home, UUID, api, briefcase, briefcase_service, entry, json_error, stderr,
    stdout,
};
use serde_json::{Value, json};
use wiremock::{
    Mock, MockServer, Request, ResponseTemplate,
    matchers::{body_string_contains, method, path, query_param, query_param_is_missing},
};

/// A signed-in home and the Briefcase it is signed in to.
async fn signed_in() -> (Home, MockServer) {
    let (home, server) = (Home::new(), briefcase_service("http://127.0.0.1:1").await);
    home.sign_in(&api(&server), "http://127.0.0.1:1", 1800);
    (home, server)
}

/// The requests since the last call, as `METHOD path`.
async fn requests(server: &MockServer) -> Vec<String> {
    let requests = server.received_requests().await.unwrap();
    let requests = requests
        .iter()
        .map(|request| format!("{} {}", request.method, request.url.path()));
    requests.collect()
}

fn refusal(status: u16, code: &str) -> ResponseTemplate {
    ResponseTemplate::new(status)
        .set_body_json(json!({"error": {"code": code, "message": "No.", "request_id": "r1"}}))
}

/// Serves `name` at the top of the caller's drive, by entry and by content.
async fn serve(server: &MockServer, name: &str, content: ResponseTemplate) {
    let address = format!("/api/v1/paths/{UUID}/{name}");
    Mock::given(method("GET"))
        .and(path(address.clone()))
        .and(query_param("disposition", "attachment"))
        .and(query_param("direct", "true"))
        .respond_with(content)
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path(address))
        .and(query_param_is_missing("disposition"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(entry(ENTRY_ID, UUID, name, name, false)),
        )
        .mount(server)
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn one_file_is_one_trip_and_the_contract_is_asked_for_once_a_day() {
    let (home, server) = signed_in().await;
    serve(
        &server,
        "a.txt",
        ResponseTemplate::new(200).set_body_bytes(b"alpha"),
    )
    .await;
    let folder = ResponseTemplate::new(200).set_body_raw(b"packed".as_slice(), "application/zstd");
    serve(&server, "notes", folder).await;

    let first = briefcase(&home, &["get", "a.txt"], &[]).await;
    assert_eq!(
        stdout(&first),
        "a.txt → a.txt (5 B)\n",
        "{}",
        stderr(&first)
    );
    let second = briefcase(&home, &["get", " notes/"], &[]).await;
    assert_eq!(
        stdout(&second),
        "notes → notes.tar.zst (6 B)\n",
        "{}",
        stderr(&second)
    );
    assert_eq!(std::fs::read(home.home().join("a.txt")).unwrap(), b"alpha");
    assert_eq!(
        std::fs::read(home.home().join("notes.tar.zst")).unwrap(),
        b"packed"
    );
    assert_eq!(
        requests(&server).await,
        [
            "GET /api/version".to_owned(),
            format!("GET /api/v1/paths/{UUID}/a.txt"),
            format!("GET /api/v1/paths/{UUID}/notes"),
        ]
    );
    let checks = home.state().join("contract.json");
    #[cfg(unix)]
    assert_eq!(common::mode(&checks), 0o600);

    // A day later it is asked for again.
    let kept: Value = serde_json::from_slice(&std::fs::read(&checks).unwrap()).unwrap();
    let (key, at) = kept.as_object().unwrap().iter().next().unwrap();
    assert_eq!(
        key,
        &format!("{} {}", api(&server), env!("CARGO_PKG_VERSION"))
    );
    let old = json!({key: at.as_i64().unwrap() - 24 * 60 * 60});
    std::fs::write(&checks, old.to_string()).unwrap();
    server.reset().await;
    let stale = briefcase(&home, &["get", "a.txt"], &[]).await;
    assert!(!stale.status.success());
    assert_eq!(requests(&server).await, ["GET /api/version"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failure_a_changed_contract_would_explain_drops_the_kept_answer() {
    let (home, server) = signed_in().await;
    let checks = home.state().join("contract.json");
    for (status, kept) in [(404, true), (403, true), (400, false)] {
        let name = format!("{status}.txt");
        serve(&server, &name, refusal(status, "refused")).await;
        assert!(
            !briefcase(&home, &["get", &name], &[])
                .await
                .status
                .success()
        );
        assert_eq!(checks.exists(), kept, "after {status}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn several_downloads_report_in_order_and_one_failure_does_not_stop_the_rest() {
    let (home, server) = signed_in().await;
    let slow = ResponseTemplate::new(200)
        .set_body_bytes(b"alpha")
        .set_delay(Duration::from_millis(300));
    serve(&server, "a.txt", slow).await;
    serve(&server, "gone.txt", refusal(404, "not_found")).await;
    serve(
        &server,
        "c.txt",
        ResponseTemplate::new(200).set_body_bytes(b"gamma"),
    )
    .await;

    let text = briefcase(&home, &["get", "a.txt", "gone.txt", "c.txt"], &[]).await;
    assert_eq!(text.status.code(), Some(3));
    assert_eq!(stdout(&text), "a.txt → a.txt (5 B)\nc.txt → c.txt (5 B)\n");
    assert!(
        stderr(&text).starts_with("briefcase: gone.txt: No. (not_found"),
        "{}",
        stderr(&text)
    );
    assert_eq!(std::fs::read(home.home().join("c.txt")).unwrap(), b"gamma");

    let answer =
        |name: &str| json!({"bytes": 5, "entry_id": ENTRY_ID, "path": name, "written_to": name});
    let several = briefcase(&home, &["--json", "get", "a.txt", "gone.txt", "c.txt"], &[]).await;
    assert_eq!(several.status.code(), Some(3));
    let listed: Value = serde_json::from_slice(&several.stdout).unwrap();
    assert_eq!(listed, json!([answer("a.txt"), answer("c.txt")]));
    assert_eq!(json_error(&several)["file"], "gone.txt");
    assert_eq!(json_error(&several)["error"]["code"], "not_found");

    // One file answers exactly as it always did.
    let single = briefcase(&home, &["--json", "get", "a.txt"], &[]).await;
    let expected = serde_json::to_string_pretty(&answer("a.txt")).unwrap();
    assert_eq!(stdout(&single), format!("{expected}\n"));

    let named = briefcase(&home, &["get", "a.txt", "c.txt", "-o", "x"], &[]).await;
    assert_eq!(named.status.code(), Some(2));
    let twice = briefcase(&home, &["get", "c.txt", "c.txt"], &[]).await;
    assert_eq!(twice.status.code(), Some(2));
    assert!(stderr(&twice).contains("another file of this command"));
}

#[tokio::test(flavor = "multi_thread")]
async fn several_uploads_share_one_folder_lookup_and_outlive_a_failure() {
    let (home, server) = signed_in().await;
    let folder = format!("/api/v1/paths/{UUID}/notes");
    Mock::given(method("GET"))
        .and(path(folder))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(entry(FOLDER_ID, UUID, "notes", "notes", true)),
        )
        .expect(1)
        .mount(&server)
        .await;
    for name in ["a.txt", "c.txt"] {
        std::fs::write(home.home().join(name), name).unwrap();
        let stored = entry(ENTRY_ID, UUID, name, &format!("notes/{name}"), false);
        Mock::given(method("POST"))
            .and(path("/api/v1/uploads"))
            .and(body_string_contains(format!("filename=\"{name}\"")))
            .and(body_string_contains(FOLDER_ID))
            .respond_with(ResponseTemplate::new(201).set_body_json(stored))
            .mount(&server)
            .await;
    }
    let output = briefcase(&home, &["put", "a.txt", "gone.txt", "c.txt", "notes"], &[]).await;
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        stdout(&output),
        "a.txt → notes/a.txt (4 B)\n  \
         To update this file later (new version, same link), use: \
         briefcase put <new-file> notes --name a.txt\n\
         c.txt → notes/c.txt (4 B)\n  \
         To update this file later (new version, same link), use: \
         briefcase put <new-file> notes --name c.txt\n\
         Learn how put works: briefcase put --help\n"
    );
    assert!(
        stderr(&output).starts_with("briefcase: gone.txt: "),
        "{}",
        stderr(&output)
    );
}

/// Uploads `q3-final.md` with `arguments` and answers what `--json` says
/// updates the file, which is stored as `name` with `access`.
async fn update_command(arguments: &[&str], name: &str, access: &[&str]) -> Value {
    let (home, server) = signed_in().await;
    std::fs::write(home.home().join("q3-final.md"), "text").unwrap();
    for address in [
        format!("/api/v1/paths/{UUID}/my notes"),
        "/api/v1/paths/c:bob/plans".to_owned(),
        "/org/acme/plans".to_owned(),
    ] {
        let folder = entry(FOLDER_ID, UUID, "folder", "folder", true);
        Mock::given(method("GET"))
            .and(path(address.replace(' ', "%20")))
            .respond_with(ResponseTemplate::new(200).set_body_json(folder))
            .mount(&server)
            .await;
    }
    let mut stored = entry(ENTRY_ID, UUID, name, name, false);
    stored["effective_access"] = json!(access);
    Mock::given(method("POST"))
        .and(path("/api/v1/uploads"))
        .respond_with(ResponseTemplate::new(201).set_body_json(stored))
        .mount(&server)
        .await;
    let mut command = vec!["--json", "put", "q3-final.md"];
    command.extend(arguments);
    let output = briefcase(&home, &command, &[]).await;
    assert!(output.status.success(), "{}", stderr(&output));
    let mut listed: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(listed[0]["id"], ENTRY_ID);
    assert!(listed[0]["permanent_url"].is_string());
    assert_eq!(listed[0]["docs_command"], "briefcase put --help");
    listed[0]["update_command"].take()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_says_how_to_publish_the_next_version_of_the_same_file() {
    let all = ["read", "update"];
    assert_eq!(
        update_command(&["my notes", "--name", "Ada's q3.md"], "Ada's q3.md", &all).await,
        r"briefcase put <new-file> 'my notes' --name 'Ada'\''s q3.md'"
    );
    assert_eq!(
        update_command(
            &[
                "@c:bob/plans",
                "--content-type",
                "text/plain",
                "--profile",
                "default"
            ],
            "q3-final.md",
            &all
        )
        .await,
        "briefcase --profile default put <new-file> @c:bob/plans --name q3-final.md --content-type text/plain"
    );
    // The timer belongs to the first upload; repeating it would refuse the next version.
    assert_eq!(
        update_command(&[FOLDER_ID, "--self-destruct", "1d"], "q3-final.md", &all).await,
        format!("briefcase put <new-file> {FOLDER_ID} --name q3-final.md")
    );
    // An address from before personal drives is named by the folder it leads to.
    let old = "https://briefcase.teamofsilicons.com/org/acme/plans";
    assert_eq!(
        update_command(&[old], "q3-final.md", &all).await,
        format!("briefcase put <new-file> {FOLDER_ID} --name q3-final.md")
    );
    // Someone who may only add files is not told to update them.
    assert_eq!(
        update_command(&[FOLDER_ID], "q3-final.md", &["read"]).await,
        Value::Null
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_restarted_command_sends_only_the_parts_the_last_one_did_not() {
    let (home, server) = signed_in().await;
    let storage = MockServer::start().await;
    let size = 20 * 1024 * 1024;
    std::fs::write(home.home().join("big.bin"), vec![7; size]).unwrap();
    let held = Arc::new(Mutex::new(BTreeSet::new()));
    let (asked, link) = (Arc::clone(&held), storage.uri());
    let missing = move |_: &Request| {
        let held = asked.lock().unwrap();
        let parts: Vec<Value> = (1..=3)
            .filter(|number| !held.contains(number))
            .map(|number| json!({"part_number": number, "url": format!("{link}/{number}"), "headers": {}}))
            .collect();
        if parts.is_empty() {
            let stored = entry(ENTRY_ID, UUID, "big.bin", "big.bin", false);
            return ResponseTemplate::new(201).set_body_json(stored);
        }
        ResponseTemplate::new(202).set_body_json(json!({
            "upload_id": ENTRY_ID, "part_size": 8 * 1024 * 1024, "part_count": 3,
            "expires_at": "2099-01-01T00:00:00Z", "parts": parts
        }))
    };
    Mock::given(method("GET"))
        .and(path(format!("/api/v1/paths/{UUID}")))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(entry(FOLDER_ID, UUID, "", "", true)),
        )
        .mount(&server)
        .await;
    // The first run gets links once, loses part 2, and is then turned away.
    Mock::given(path("/api/v1/uploads/direct"))
        .respond_with(missing.clone())
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(path("/api/v1/uploads/direct"))
        .respond_with(refusal(500, "internal_error"))
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(path("/api/v1/uploads/direct"))
        .respond_with(missing)
        .mount(&server)
        .await;
    Mock::given(path("/2"))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(1)
        .mount(&storage)
        .await;
    Mock::given(method("PUT"))
        .respond_with(move |request: &Request| {
            let number: i32 = request.url.path()[1..].parse().unwrap();
            held.lock().unwrap().insert(number);
            ResponseTemplate::new(200)
        })
        .mount(&storage)
        .await;

    let first = briefcase(&home, &["put", "big.bin", "/"], &[]).await;
    assert_eq!(first.status.code(), Some(1), "{}", stderr(&first));
    assert_eq!(requests(&storage).await.len(), 3);
    let second = briefcase(&home, &["put", "big.bin", "/"], &[]).await;
    assert!(second.status.success(), "{}", stderr(&second));
    assert_eq!(requests(&storage).await[3..], ["PUT /2"]);
    let calls = server.received_requests().await.unwrap();
    let keys: BTreeSet<_> = calls
        .iter()
        .filter_map(|call| call.headers.get("idempotency-key"))
        .map(|key| key.to_str().unwrap())
        .collect();
    assert_eq!(keys.len(), 1, "both runs are one upload");
}
