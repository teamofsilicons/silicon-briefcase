//! Shared HTTP correlation, deadline, and error-normalization middleware.

use std::{
    any::Any,
    pin::Pin,
    task::{Context, Poll},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, BodyDataStream},
    extract::{MatchedPath, Request, State},
    http::{HeaderValue, Version, header},
    middleware::Next,
    response::{IntoResponse as _, Response},
};
use bytes::Bytes;
use futures::{Stream, StreamExt as _};
use tracing::{Instrument as _, info, info_span};
use uuid::Uuid;

use crate::{error::AppError, request_context, shutdown::Stopping};

/// Keep the original bytes of paths and queries, including escaped file names.
pub(crate) async fn version_prefix(mut request: Request, next: Next) -> Result<Response, AppError> {
    if request.uri().path().starts_with("/v1/") {
        let mut parts = request.uri().clone().into_parts();
        if let Some(path) = parts.path_and_query {
            parts.path_and_query = Some(
                format!("/api{path}")
                    .parse()
                    .map_err(|_| AppError::bad_request("invalid_path"))?,
            );
            *request.uri_mut() =
                http::Uri::from_parts(parts).map_err(|_| AppError::bad_request("invalid_path"))?;
        }
    }
    Ok(next.run(request).await)
}

/// Negotiates and enforces the contract on every versioned request.
pub(crate) async fn contract(request: Request, next: Next) -> Response {
    use super::versioning::{self, SELECTED_VERSION_HEADER, SUPPORTED_VERSIONS_HEADER};
    if request.uri().path() != "/api/version" && !request.uri().path().starts_with("/api/v1/") {
        return next.run(request).await;
    }
    let values = request.headers().get_all(&SUPPORTED_VERSIONS_HEADER);
    let mut values = values.iter();
    let advertised = values.next();
    if values.next().is_some() || advertised.is_some_and(|v| v.to_str().is_err()) {
        return AppError::bad_request("invalid_api_versions").into_response();
    }
    let Some(selected) = versioning::select(advertised.and_then(|v| v.to_str().ok())) else {
        return AppError::UnsupportedApiVersion.into_response();
    };
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        SELECTED_VERSION_HEADER,
        axum::http::HeaderValue::from_static(selected),
    );
    response.headers_mut().append(
        axum::http::header::VARY,
        axum::http::HeaderValue::from_static("Briefcase-Supported-API-Versions"),
    );
    response
}

/// Runs one request inside a validated request-ID scope and tracing span.
pub async fn request_scope(mut request: Request, next: Next) -> Response {
    let request_id = validated_request_id(&request).unwrap_or_else(|| Uuid::now_v7().to_string());
    if let Ok(value) = request_id.parse() {
        request.headers_mut().insert(request_id_header(), value);
    }
    let method = request.method().clone();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or("<unmatched>", MatchedPath::as_str)
        .to_owned();
    let started_at = Instant::now();
    let span = info_span!(
        "http.request",
        request_id = %request_id,
        method = %method,
        route = %route,
        status = tracing::field::Empty,
        latency_ms = tracing::field::Empty,
    );

    let future = async move { normalize_error_response(next.run(request).await) };
    let mut response = request_context::scope(request_id.clone(), future)
        .instrument(span.clone())
        .await;
    span.record("status", response.status().as_u16());
    let latency_ms = u64::try_from(started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
    span.record("latency_ms", latency_ms);
    if !matches!(route.as_str(), "/health" | "/healthz" | "/readyz") {
        info!(parent: &span, "HTTP request completed");
    }
    if let Ok(value) = request_id.parse() {
        response.headers_mut().insert(request_id_header(), value);
    }
    response
}

/// Enforces one route group's complete processing deadline.
pub async fn enforce_timeout(timeout: Duration, request: Request, next: Next) -> Response {
    match tokio::time::timeout(timeout, next.run(request)).await {
        Ok(response) => response,
        Err(_) => AppError::Timeout.into_response(),
    }
}

/// Converts a caught handler panic to the stable public error envelope.
pub fn handle_panic(_panic: Box<dyn Any + Send + 'static>) -> Response {
    AppError::Internal {
        category: "request_handler_panic",
    }
    .into_response()
}

fn validated_request_id(request: &Request) -> Option<String> {
    let mut values = request.headers().get_all(request_id_header()).iter();
    let value = values.next()?;
    if values.next().is_some() {
        return None;
    }
    let value = value.to_str().ok()?;
    let valid = (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    valid.then(|| value.to_owned())
}

fn normalize_error_response(response: Response) -> Response {
    if !response.status().is_client_error() && !response.status().is_server_error() {
        return response;
    }
    let is_json = response
        .headers()
        .get(http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"));
    if is_json {
        return response;
    }

    let replacement = match response.status() {
        http::StatusCode::NOT_FOUND => AppError::NotFound.into_response(),
        http::StatusCode::METHOD_NOT_ALLOWED => AppError::MethodNotAllowed.into_response(),
        http::StatusCode::PAYLOAD_TOO_LARGE => AppError::PayloadTooLarge.into_response(),
        http::StatusCode::REQUEST_TIMEOUT | http::StatusCode::GATEWAY_TIMEOUT => {
            AppError::Timeout.into_response()
        }
        status => AppError::TransportRejected { status }.into_response(),
    };
    let (original_parts, _) = response.into_parts();
    let (mut replacement_parts, replacement_body) = replacement.into_parts();
    replacement_parts.status = original_parts.status;
    for (name, value) in &original_parts.headers {
        if name != http::header::CONTENT_TYPE && name != http::header::CONTENT_LENGTH {
            replacement_parts
                .headers
                .append(name.clone(), value.clone());
        }
    }
    Response::from_parts(replacement_parts, replacement_body)
}

/// Asks for a kept connection to be closed once this copy is stopping, so that
/// no request is sent into one that closes at the same moment.
pub(crate) async fn give_back_connection(
    State(stopping): State<Stopping>,
    request: Request,
    next: Next,
) -> Response {
    let keeps_connection = matches!(request.version(), Version::HTTP_10 | Version::HTTP_11);
    let mut response = next.run(request).await;
    if keeps_connection && stopping.has_begun() {
        response
            .headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    response
}

/// How much of a refused file is still read, and for how long.
const REFUSED_BYTES: usize = 16 << 20;
const REFUSED_TIME: Duration = Duration::from_secs(5);

/// Lets a sender finish sending what was refused, for example without a sign-in. Closing the
/// connection in the middle of it could lose the answer that says why. A stopping copy reads
/// everything, since its senders come back with the same file.
pub(crate) async fn read_on_after_a_refusal(
    State(stopping): State<Stopping>,
    request: Request,
    next: Next,
) -> Response {
    let request = request.map(|body| {
        Body::from_stream(ReadToTheEnd {
            body: Some(body.into_data_stream()),
            stopping,
        })
    });
    next.run(request).await
}

struct ReadToTheEnd {
    body: Option<BodyDataStream>,
    stopping: Stopping,
}

impl Stream for ReadToTheEnd {
    type Item = Result<Bytes, axum::Error>;

    fn poll_next(mut self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let Some(body) = self.body.as_mut() else {
            return Poll::Ready(None);
        };
        let next = std::task::ready!(body.poll_next_unpin(context));
        if !matches!(next, Some(Ok(_))) {
            self.body = None;
        }
        Poll::Ready(next)
    }
}

impl Drop for ReadToTheEnd {
    fn drop(&mut self) {
        let Some(mut rest) = self.body.take() else {
            return;
        };
        if self.stopping.uploads_are_over() {
            tokio::spawn(async move { while let Some(Ok(_)) = rest.next().await {} });
        } else {
            tokio::spawn(tokio::time::timeout(REFUSED_TIME, async move {
                let mut read = 0;
                while let Some(Ok(bytes)) = rest.next().await {
                    read += bytes.len();
                    if read > REFUSED_BYTES {
                        break;
                    }
                }
            }));
        }
    }
}

const fn request_id_header() -> http::HeaderName {
    http::HeaderName::from_static("x-request-id")
}

#[cfg(test)]
mod tests {
    use axum::body::Body;

    use super::validated_request_id;

    #[test]
    fn accepts_only_log_safe_request_identifiers() {
        let safe = axum::http::Request::builder()
            .header("x-request-id", "req_123-ABC")
            .body(Body::empty())
            .unwrap_or_else(|error| panic!("test fixture: {error}"));
        let unsafe_value = axum::http::Request::builder()
            .header("x-request-id", "contains spaces")
            .body(Body::empty())
            .unwrap_or_else(|error| panic!("test fixture: {error}"));

        assert_eq!(validated_request_id(&safe).as_deref(), Some("req_123-ABC"));
        assert_eq!(validated_request_id(&unsafe_value), None);
    }
}
