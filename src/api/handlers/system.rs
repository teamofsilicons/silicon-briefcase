//! Liveness, readiness and build identity routes.

use std::collections::BTreeMap;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use axum::{
    Json,
    extract::{MatchedPath, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode},
    middleware::Next,
    response::IntoResponse,
};
use serde::Serialize;
use serde_json::{Value, json};

use crate::{error::AppError, infrastructure::postgres};

use super::super::{state::AppState, versioning};

#[derive(Serialize)]
pub(crate) struct StatusBody {
    status: &'static str,
}

/// The compatibility document a client reads before its first real call.
#[derive(Serialize)]
pub(crate) struct VersionBody {
    service: &'static str,
    selected_api_version: &'static str,
    supported_api_versions: [&'static str; versioning::SUPPORTED_API_VERSIONS.len()],
    contract_version: &'static str,
    build: &'static str,
    operations: &'static [versioning::OperationVersion],
}

struct Metrics {
    started: Instant,
    requests_total: AtomicU64,
    requests_by_endpoint: Mutex<BTreeMap<String, u64>>,
}
static METRICS: OnceLock<Metrics> = OnceLock::new();
fn metrics() -> &'static Metrics {
    METRICS.get_or_init(|| Metrics {
        started: Instant::now(),
        requests_total: AtomicU64::new(0),
        requests_by_endpoint: Mutex::new(BTreeMap::new()),
    })
}
fn record(endpoint: String) {
    let m = metrics();
    m.requests_total.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut by) = m.requests_by_endpoint.lock() {
        *by.entry(endpoint).or_default() += 1;
    }
}

/// Existing request middleware seam for the process metrics. Health itself is excluded.
pub(crate) async fn count(req: Request, next: Next) -> axum::response::Response {
    let path = req.uri().path().to_owned();
    let method = req.method().to_string();
    let endpoint = req
        .extensions()
        .get::<MatchedPath>()
        .map(|route| route.as_str().to_owned())
        .unwrap_or_else(|| path.clone());
    let response = next.run(req).await;
    if path != "/health" && path != "/healthz" && path != "/readyz" {
        record(format!("{method} {endpoint}"));
    }
    response
}

fn proc_bytes(file: &str, key: &str) -> Option<u64> {
    std::fs::read_to_string(file)
        .ok()?
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.trim() != key {
                return None;
            }
            value
                .split_whitespace()
                .next()?
                .parse::<u64>()
                .ok()
                .map(|n| n * 1024)
        })
}
fn memory() -> (Option<u64>, Option<u64>) {
    (
        proc_bytes("/proc/self/status", "VmRSS"),
        proc_bytes("/proc/meminfo", "MemTotal"),
    )
}
fn storage() -> (Option<u64>, Option<u64>) {
    let Ok(output) = Command::new("df").args(["-kP", "/"]).output() else {
        return (None, None);
    };
    let Some(line) = String::from_utf8_lossy(&output.stdout)
        .lines()
        .nth(1)
        .map(str::to_owned)
    else {
        return (None, None);
    };
    let fields: Vec<_> = line.split_whitespace().collect();
    if fields.len() < 3 {
        return (None, None);
    }
    let total = fields[1].parse::<u64>().ok().map(|n| n * 1024);
    let used = fields[2].parse::<u64>().ok().map(|n| n * 1024);
    (used, total)
}

pub(crate) async fn health() -> Json<StatusBody> {
    Json(StatusBody { status: "ok" })
}

pub(crate) async fn metrics_health() -> Json<Value> {
    let m = metrics();
    let (memory_used, memory_total) = memory();
    let (storage_used, storage_total) = storage();
    let counts = m
        .requests_by_endpoint
        .lock()
        .map(|v| v.clone())
        .unwrap_or_default();
    Json(json!({
        "status": "ok",
        "service": "silicon-briefcase",
        "uptime_seconds": m.started.elapsed().as_secs(),
        "memory": { "used_bytes": memory_used, "total_bytes": memory_total },
        "storage": { "used_bytes": storage_used, "total_bytes": storage_total },
        "requests_total": m.requests_total.load(Ordering::Relaxed),
        "requests_by_endpoint": counts,
        "process": { "pid": std::process::id() },
    }))
}

pub(crate) async fn ready(State(state): State<AppState>) -> Result<Json<StatusBody>, AppError> {
    if state.stopping.has_begun() {
        return Err(AppError::DependencyUnavailable {
            dependency: "stopping",
        });
    }
    // A database user the row rules do not hold back would answer every request, with too much.
    if let Err(error) = postgres::verify_tenant_isolated_role(&state.database).await {
        tracing::warn!(event = "not_ready", reason = %error, "this copy takes no requests");
        return Err(AppError::DependencyUnavailable {
            dependency: "database",
        });
    }
    Ok(Json(StatusBody { status: "ready" }))
}

/// Serves the compatibility document, negotiating the API major first.
///
/// The response is cacheable only per advertised client catalog, so `Vary`
/// names the request header the selection depends on. A client that supports
/// no served major is told so with `406` rather than being handed a document
/// for a contract it cannot speak.
pub(crate) async fn version(headers: HeaderMap) -> Result<impl IntoResponse, AppError> {
    let advertised = headers
        .get(versioning::SUPPORTED_VERSIONS_HEADER)
        .and_then(|value| value.to_str().ok());
    let selected = versioning::select(advertised).ok_or(AppError::UnsupportedApiVersion)?;
    let mut response = Json(VersionBody {
        service: versioning::SERVICE_NAME,
        selected_api_version: selected,
        supported_api_versions: versioning::SUPPORTED_API_VERSIONS,
        contract_version: versioning::CONTRACT_VERSION,
        build: env!("CARGO_PKG_VERSION"),
        operations: &versioning::OPERATIONS,
    })
    .into_response();
    let headers = response.headers_mut();
    if let Ok(value) = HeaderValue::from_str(selected) {
        headers.insert(versioning::SELECTED_VERSION_HEADER, value);
    }
    if let Ok(value) = HeaderValue::from_str(versioning::SUPPORTED_VERSIONS_HEADER.as_str()) {
        headers.insert(http::header::VARY, value);
    }
    Ok(response)
}

/// Answers the retired `submitTelemetry` operation without reading its body.
///
/// Briefcase records no telemetry. The operation stays in the catalogue only
/// because 4.0 clients verify it before their first call and treat delivery as
/// best effort; remove it with the next contract major.
#[allow(
    clippy::unused_async,
    reason = "Axum handlers must remain async while returning an immediate retirement response"
)]
pub(crate) async fn telemetry_removed() -> AppError {
    AppError::Explained {
        status: StatusCode::GONE,
        code: "telemetry_removed".into(),
        message: "Telemetry was removed from Briefcase; nothing is recorded.".into(),
    }
}
