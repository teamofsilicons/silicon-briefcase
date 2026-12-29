//! What tells its host that a worker runs: `/healthz` and `/readyz`.

use std::net::SocketAddr;

use anyhow::Context as _;
use axum::{Router, extract::State, http::StatusCode, routing::get};
use sqlx::PgPool;
use tokio::{net::TcpListener, task::JoinHandle};
use tokio_util::sync::CancellationToken;

use crate::infrastructure::postgres;

/// Answers on `address` until the returned task is aborted.
///
/// `/healthz` asks nothing of anyone. `/readyz` asks the database, and says 503
/// once the worker stops.
pub(super) async fn serve(
    address: SocketAddr,
    pool: PgPool,
    stop: CancellationToken,
) -> anyhow::Result<JoinHandle<()>> {
    let listener = TcpListener::bind(address)
        .await
        .with_context(|| format!("the worker cannot answer health checks on {address}"))?;
    let routes = Router::new()
        .route("/health", get(async || "ok"))
        .route("/healthz", get(async || "ok"))
        .route("/readyz", get(ready))
        .with_state((pool, stop));
    Ok(tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, routes).await {
            tracing::error!(event = "worker_health_failed", error = %error, "health checks are no longer answered");
        }
    }))
}

async fn ready(
    State((pool, stop)): State<(PgPool, CancellationToken)>,
) -> (StatusCode, &'static str) {
    if stop.is_cancelled() {
        (StatusCode::SERVICE_UNAVAILABLE, "stopping")
    } else if postgres::ready(&pool).await {
        (StatusCode::OK, "ready")
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "database")
    }
}
