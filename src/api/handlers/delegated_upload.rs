//! Proof-authorized upload control and narrowly capability-authorized byte transfer.

use std::sync::Arc;

use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse as _, Response},
};
use secrecy::{ExposeSecret as _, SecretString};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

use super::{
    super::{extract, state::AppState, upload},
    delegated::{authorize_json, destination_folder, require_operation_id},
};
use crate::{
    application::{
        content::DirectUpload,
        delegated_upload::{DelegatedUploadScope, DelegatedUploadStatus, ReserveDelegatedUpload},
    },
    domain::{account::is_tenant_key, actor::OrganizationId, entry::EntryName},
    error::AppError,
    request_context,
};

pub(crate) const RESERVE_PATH: &str = "/api/v1/obo/uploads/reserve";
pub(crate) const COMMIT_PATH: &str = "/api/v1/obo/uploads/commit";
pub(crate) const STATUS_PATH: &str = "/api/v1/obo/uploads/status";
pub(crate) const CANCEL_PATH: &str = "/api/v1/obo/uploads/cancel";
pub(crate) const TRANSFER_PATH: &str = "/api/v1/obo/uploads/{upload_id}/content";
pub(crate) const PARTS_PATH: &str = "/api/v1/obo/uploads/{upload_id}/parts";
pub(crate) const CAPABILITY_HEADER: &str = "x-briefcase-upload-capability";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReserveRequest {
    operation_id: Uuid,
    parent_path: String,
    name: String,
    content_type: String,
    size: u64,
    sha256: String,
    // Preserve the exact manifest hash of reservations made before this field existed.
    #[serde(skip_serializing_if = "Option::is_none")]
    self_destruct_minutes: Option<crate::domain::lifetime::LifetimeMinutes>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OperationRequest {
    operation_id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommitRequest {
    operation_id: Uuid,
    upload_id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PartsRequest {
    part_sha256: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct ReserveResponse {
    #[serde(flatten)]
    status: DelegatedUploadStatus,
    // Deliberately no Debug implementation: this is the only capability reply.
    capability: Option<String>,
}

pub(crate) async fn reserve(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let (context, body): (_, ReserveRequest) =
        authorize_json(&state, &headers, &body, "briefcase.uploads.reserve").await?;
    require_operation_id(body.operation_id)?;
    if body.content_type.len() > 255 || body.content_type.parse::<mime::Mime>().is_err() {
        return Err(AppError::validation("invalid_content_type"));
    }
    let sha256 = extract::sha256(&body.sha256)?;
    let name = EntryName::new(&body.name).map_err(|_| AppError::validation("invalid_name"))?;
    let parent_id = destination_folder(&state, &context, &body.parent_path).await?;
    let manifest = serde_json::to_vec(&body).map_err(|_| AppError::Internal {
        category: "delegated_upload_manifest",
    })?;
    let command = ReserveDelegatedUpload {
        operation_id: body.operation_id,
        parent_path: body.parent_path,
        parent_id,
        name,
        content_type: body.content_type,
        size: body.size,
        sha256,
        self_destruct: body.self_destruct_minutes,
        request_hash: Sha256::digest(manifest).into(),
    };
    let reservation = extract::scoped(
        &context,
        state.delegated_uploads.reserve(&context, &command),
    )
    .await?;
    Ok((
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(ReserveResponse {
            status: reservation.status,
            capability: reservation
                .capability
                .map(|secret| secret.expose_secret().to_owned()),
        }),
    )
        .into_response())
}

pub(crate) async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<DelegatedUploadStatus>, AppError> {
    let (context, body): (_, OperationRequest) =
        authorize_json(&state, &headers, &body, "briefcase.uploads.status").await?;
    require_operation_id(body.operation_id)?;
    extract::scoped(
        &context,
        state.delegated_uploads.status(&context, body.operation_id),
    )
    .await
    .map(Json)
}

pub(crate) async fn cancel(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<DelegatedUploadStatus>, AppError> {
    let (context, body): (_, OperationRequest) =
        authorize_json(&state, &headers, &body, "briefcase.uploads.cancel").await?;
    require_operation_id(body.operation_id)?;
    extract::scoped(
        &context,
        state.delegated_uploads.cancel(&context, body.operation_id),
    )
    .await
    .map(Json)
}

pub(crate) async fn commit(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<DelegatedUploadStatus>, AppError> {
    let (context, body): (_, CommitRequest) =
        authorize_json(&state, &headers, &body, "briefcase.uploads.commit").await?;
    require_operation_id(body.operation_id)?;
    if body.upload_id.is_nil() {
        return Err(AppError::validation("invalid_upload_id"));
    }
    extract::scoped(
        &context,
        state
            .delegated_uploads
            .commit(&context, body.operation_id, body.upload_id),
    )
    .await
    .map(Json)
}

/// Moves a transfer its sender stores straight in the bucket on by one step:
/// `202` with a link for every missing part, or `200` with the staged status
/// once storage holds them all. The sender repeats the same call for both; the
/// app then commits, as after a relayed transfer.
pub(crate) async fn parts(
    State(state): State<AppState>,
    Path(upload_id): Path<Uuid>,
    headers: HeaderMap,
    body: Result<Json<PartsRequest>, JsonRejection>,
) -> Result<Response, AppError> {
    let (scope, capability) = byte_grant(&state, &headers, upload_id).await?;
    let part_sha256 = extract::json(body)?
        .part_sha256
        .iter()
        .map(|value| extract::sha256(value))
        .collect::<Result<Vec<_>, _>>()?;
    let near = extract::near_storage(&headers);
    Ok(
        match state
            .delegated_uploads
            .direct(&scope, upload_id, &capability, &part_sha256, near)
            .await?
        {
            DirectUpload::Missing(links) => (StatusCode::ACCEPTED, Json(links)).into_response(),
            DirectUpload::Stored(status) => Json(status).into_response(),
        },
    )
}

pub(crate) async fn transfer(
    State(state): State<AppState>,
    Path(upload_id): Path<Uuid>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<DelegatedUploadStatus>, AppError> {
    if headers.contains_key(header::TRANSFER_ENCODING)
        || headers.contains_key(header::CONTENT_ENCODING)
    {
        return Err(AppError::bad_request("invalid_upload_framing"));
    }
    let length = single_header(&headers, header::CONTENT_LENGTH.as_str())?;
    if length.is_empty() || !length.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(AppError::bad_request("invalid_content_length"));
    }
    let length: u64 = length
        .parse()
        .map_err(|_| AppError::bad_request("invalid_content_length"))?;
    let (scope, capability) = byte_grant(&state, &headers, upload_id).await?;
    let lease = state
        .delegated_uploads
        .claim_transfer(&scope, upload_id, &capability)
        .await?;
    if length != lease.size() {
        return Err(AppError::validation("delegated_upload_manifest_mismatch"));
    }
    let staged = upload::stage_body(body, &state.staging, length)
        .await
        .map_err(extract::map_staging_error)?;
    // The bytes are here: a caller or CDN that stops waiting must not fail the transfer.
    // It finishes on its own and the app reads the outcome from the status route.
    let uploads = Arc::clone(&state.delegated_uploads);
    tokio::spawn(request_context::scope(scope.request_id, async move {
        uploads.store(lease, staged.content()).await
    }))
    .await
    .map_err(|_| AppError::Internal {
        category: "delegated_upload_task",
    })?
    .map(Json)
}

/// Reads the byte-only grant of a transfer and finds the drive it is for.
async fn byte_grant(
    state: &AppState,
    headers: &HeaderMap,
    upload_id: Uuid,
) -> Result<(DelegatedUploadScope, SecretString), AppError> {
    // Account credentials cannot broaden or substitute for this byte-only grant.
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(AppError::bad_request("ambiguous_authentication"));
    }
    let capability = SecretString::from(single_header(headers, CAPABILITY_HEADER)?.to_owned());
    // The drive is found from the reservation; an `X-Org-ID` older clients
    // still send must name that same drive. Either way only the capability,
    // checked against the reservation row inside the drive, authorizes the
    // bytes.
    let drive = match optional_header(headers, "x-org-id")? {
        Some(tenant) => {
            if !is_tenant_key(tenant) {
                return Err(AppError::bad_request("invalid_org_id"));
            }
            tenant.to_owned()
        }
        None => state
            .content_adapter
            .metadata_repository()
            .delegated_upload_drive(upload_id)
            .await
            .map_err(|error| {
                tracing::error!(event = "upload_drive_lookup_failed", error = %error, "delegated upload drive lookup failed");
                AppError::Internal {
                    category: "upload_drive_lookup",
                }
            })?
            .ok_or(AppError::NotFound)?,
    };
    let organization_id =
        OrganizationId::new(drive).map_err(|_| AppError::bad_request("invalid_org_id"))?;
    let scope = DelegatedUploadScope {
        organization_id,
        request_id: request_context::current_request_id().ok_or(AppError::Internal {
            category: "request_scope_missing",
        })?,
    };
    Ok((scope, capability))
}

fn optional_header<'a>(
    headers: &'a HeaderMap,
    name: &'static str,
) -> Result<Option<&'a str>, AppError> {
    if headers.contains_key(name) {
        single_header(headers, name).map(Some)
    } else {
        Ok(None)
    }
}

fn single_header<'a>(headers: &'a HeaderMap, name: &'static str) -> Result<&'a str, AppError> {
    let mut values = headers.get_all(name).iter();
    let first = values
        .next()
        .ok_or_else(|| AppError::bad_request("missing_upload_header"))?;
    if values.next().is_some() {
        return Err(AppError::bad_request("duplicate_security_header"));
    }
    first
        .to_str()
        .map_err(|_| AppError::bad_request("invalid_upload_header"))
}
