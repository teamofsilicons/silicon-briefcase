//! A copy that is told to stop while a file is still arriving, seen through
//! our own client.

use std::{sync::Arc, time::Duration};

use axum::http::{Method, StatusCode};
use briefcase_client::{Client, Config, Destination, Error, IdempotencyKey, Upload};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    net::{TcpListener, TcpStream},
};

use super::{
    drives_tests::World, memory_store::MemoryStore, router, serve_until_shutdown, state::AppState,
    tests::test_state,
};
use crate::{
    application::ports::StorageTarget, domain::storage::EncryptionMode,
    infrastructure::staging::UploadStaging, shutdown::Stopping,
};

const FILE: usize = 6 << 20;

/// A connection so slow that a file of [`FILE`] bytes needs about ten seconds.
async fn slow_connection_to(server: std::net::SocketAddr) -> anyhow::Result<std::net::SocketAddr> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        while let Ok((client, _)) = listener.accept().await {
            tokio::spawn(async move {
                let server = TcpStream::connect(server).await?;
                let (mut from_client, mut to_client) = client.into_split();
                let (mut from_server, mut to_server) = server.into_split();
                let answers = tokio::io::copy(&mut from_server, &mut to_client);
                let sends = async {
                    let mut bytes = vec![0; 1 << 16];
                    loop {
                        let read = from_client.read(&mut bytes).await?;
                        if read == 0 {
                            return to_server.shutdown().await;
                        }
                        to_server.write_all(&bytes[..read]).await?;
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                };
                tokio::try_join!(answers, sends)
            });
        }
    });
    Ok(address)
}

fn client(address: std::net::SocketAddr, token: &str) -> anyhow::Result<Client> {
    let config = Config::new(&format!("http://{address}/api/v1/"))?;
    Ok(Client::new_unchecked(config.with_token(token))?)
}

#[tokio::test]
#[allow(clippy::too_many_lines, reason = "one scenario, read top to bottom")]
async fn an_upload_cut_off_by_an_update_says_so_and_can_be_sent_again() -> anyhow::Result<()> {
    let store = MemoryStore::default();
    let Some(w) = World::with_store(Arc::new(store.clone())).await? else {
        return Ok(());
    };
    let (_, mut settings, webhook) = test_state(w.f.state.database.clone())?;
    settings.shutdown_timeout = Duration::from_secs(7);
    settings.upload_timeout = Duration::from_secs(30);
    let scratch = tempfile::tempdir()?;
    let target = StorageTarget {
        bucket: "briefcase-test".to_owned(),
        region: "ap-south-1".to_owned(),
        prefix: "organizations/staging".to_owned(),
        role_arn: None,
        external_id: None,
        encryption: EncryptionMode::SseS3,
        kms_key_arn: None,
    };
    let copy = || {
        let stopping = Stopping::default();
        AppState {
            staging: UploadStaging::new(
                Arc::new(store.clone()),
                w.f.state.database.clone(),
                target.clone(),
                scratch.path().to_owned(),
                64,
                stopping.clone(),
            ),
            stopping,
            ..w.f.state.clone()
        }
    };
    let bytes: Vec<u8> = (0..=250).cycle().take(FILE).collect();
    let upload = Upload::bytes(Destination::top(), "report.bin", bytes)
        .with_idempotency_key(IdempotencyKey::new("report-1")?);

    let state = copy();
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let slow = slow_connection_to(listener.local_addr()?).await?;
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    // The database stays open for the second copy, so this one gets its own handle.
    let own = sqlx::PgPool::connect_with((*w.f.admin.connect_options()).clone()).await?;
    let first = tokio::spawn({
        let (application, settings) =
            (router(state.clone(), &settings, &webhook), settings.clone());
        async move {
            let stop = async {
                let _ = stopped.await;
            };
            serve_until_shutdown(listener, application, own, &state.stopping, &settings, stop).await
        }
    });
    let sending = tokio::spawn({
        let (client, upload) = (client(slow, &w.ada.token)?, upload.clone());
        async move { client.upload(&upload).await }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(stop.send(()).is_ok());
    let asked = std::time::Instant::now();
    let outcome = sending.await?;
    let refusal = match outcome {
        Err(Error::Api(refusal)) => refusal,
        other => anyhow::bail!("an update is not a broken connection: {other:?}"),
    };
    assert_eq!(refusal.status, 503);
    assert_eq!(refusal.code, "upload_interrupted");
    assert_eq!(refusal.retry_after, Some(Duration::from_secs(15)));
    assert!(Error::Api(refusal).is_retryable());
    assert!(asked.elapsed() < settings.shutdown_timeout);
    first.await??;

    // Nothing of it is there, neither as a file nor on this disk nor in storage.
    assert_eq!(std::fs::read_dir(scratch.path())?.count(), 0);
    assert_eq!(store.held(), Vec::<String>::new());
    let (status, list) = w.call(&w.ada, Method::GET, "/api/v1/entries", None).await?;
    assert_eq!(status, StatusCode::OK);
    assert!(!list.to_string().contains("report.bin"), "{list}");

    // The next copy takes it, under the same key, exactly once.
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let next = client(listener.local_addr()?, &w.ada.token)?;
    let application = router(copy(), &settings, &webhook);
    tokio::spawn(async move { axum::serve(listener, application).await });
    let sent = next.upload(&upload).await?;
    let again = next.upload(&upload).await?;
    assert_eq!(sent.id, again.id);
    let versions = format!("/api/v1/entries/{}/versions", sent.id);
    let (_, versions) = w.call(&w.ada, Method::GET, &versions, None).await?;
    assert_eq!(
        versions["items"].as_array().map(Vec::len),
        Some(1),
        "{versions}"
    );
    assert_eq!(versions["items"][0]["size"], FILE);
    Ok(())
}

/// The answer to a refused file arrives before the file does: the connection stays open until
/// the sender is done, so that the sender reads why and not that the connection broke.
#[tokio::test]
async fn a_file_refused_before_it_arrives_does_not_break_the_connection() -> anyhow::Result<()> {
    let Some(w) = World::with_store(Arc::new(MemoryStore::default())).await? else {
        return Ok(());
    };
    let (_, settings, webhook) = test_state(w.f.state.database.clone())?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let mut connection = TcpStream::connect(listener.local_addr()?).await?;
    let application = router(w.f.state.clone(), &settings, &webhook);
    tokio::spawn(async move { axum::serve(listener, application).await });

    let file = vec![b'x'; 1 << 20];
    let head = format!(
        "POST /api/v1/uploads HTTP/1.1\r\nhost: briefcase\r\ncontent-length: {}\r\n\
         content-type: multipart/form-data; boundary=file\r\n\r\n",
        file.len()
    );
    for _ in 0..2 {
        connection.write_all(head.as_bytes()).await?;
        let mut answer = vec![0; 1 << 14];
        let read = connection.read(&mut answer).await?;
        let answer = String::from_utf8_lossy(&answer[..read]).into_owned();
        assert!(answer.starts_with("HTTP/1.1 401"), "{answer}");
        // The next round uses the same connection, so all of this was taken.
        connection.write_all(&file).await?;
    }
    Ok(())
}
