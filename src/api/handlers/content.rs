//! Streaming content, multipart, delivery, version, and storage handlers.

use axum::{
    Json,
    extract::{
        Multipart, Path, Query, State,
        multipart::{Field, MultipartRejection},
        rejection::{JsonRejection, PathRejection, QueryRejection},
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse as _, Response},
};
use serde::Deserialize;
use sha2::{Digest as _, Sha256};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    application::{
        content::{
            ConfigureStorageCommand, ContentDelivery, ContentIntent, ContentRepository as _,
            DirectUpload, DirectUploadCommand, DownloadTarget, InitiateMultipartCommand,
            RestoreVersionCommand, StagedContent, UploadCommand,
        },
        context::ExecutionContext,
        idempotency::{upload_fingerprint, with_self_destruct},
        service::{ListVersionsQuery, PageRequest},
    },
    domain::lifetime::LifetimeMinutes,
    domain::{
        entry::{EntryName, EntryPath},
        ids::EntryId,
        multipart::MAX_UPLOAD_BYTES,
        storage::EncryptionMode,
    },
    error::AppError,
    infrastructure::postgres::TenantContext,
};

use super::super::{
    auth::{self, Action},
    delivery, drives,
    dto::{
        BucketConfigurationDto, BucketConfigurationStateDto, BucketConfigurationStatusDto,
        DirectUploadDto, EncryptionModeDto, EntryDto, FileVersionPageDto, PageQuery,
        UploadTicketDto,
    },
    extract,
    mapping::metadata_error,
    state::AppState,
    upload::{self, StagedUpload},
    upload_ticket::LIFETIME,
    validation,
};

const DEFAULT_CONTENT_TYPE: &str = "application/octet-stream";

/// Below this a second trip to the CDN takes longer than relaying the bytes.
const DIRECT_MIN_BYTES: u64 = 1_048_576;
/// How long a browser follows the same direct link before it asks again. A link
/// works for at least an hour after it is given.
const DIRECT_REDIRECT_CACHE: HeaderValue = HeaderValue::from_static("private, max-age=300");
/// Kept by the browser that read them, but asked for again on every use: losing
/// access works at once, and an unchanged file costs a 304.
const REVALIDATED: HeaderValue = HeaderValue::from_static("private, no-cache");

/// How the caller wants file bytes delivered.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DeliveryQuery {
    /// Follow a redirect to storage for files of 1 MiB and more.
    #[serde(default)]
    pub direct: bool,
    /// Take the light copy of a sound file, when it has one.
    #[serde(default)]
    pub light: bool,
}

/// Streams current file bytes for in-place rendering.
pub(crate) async fn read_content(
    State(state): State<AppState>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<DeliveryQuery>, QueryRejection>,
) -> Result<Response, AppError> {
    let entry_id = extract::entry_id(extract::path(path)?)?;
    let how = extract::query(query)?;
    serve_entry_content(&state, &headers, entry_id, ContentIntent::Render, how).await
}

/// Streams current file bytes as a local download.
pub(crate) async fn download_content(
    State(state): State<AppState>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<DeliveryQuery>, QueryRejection>,
) -> Result<Response, AppError> {
    let entry_id = extract::entry_id(extract::path(path)?)?;
    let how = extract::query(query)?;
    serve_entry_content(&state, &headers, entry_id, ContentIntent::Download, how).await
}

async fn serve_entry_content(
    state: &AppState,
    headers: &HeaderMap,
    entry_id: EntryId,
    intent: ContentIntent,
    how: DeliveryQuery,
) -> Result<Response, AppError> {
    let resource = entry_id.to_string();
    let action = match intent {
        ContentIntent::Render => Action::ReadContent,
        ContentIntent::Download => Action::DownloadFile,
    };
    let context = extract::authenticate(state, headers, action, &resource).await?;
    let context = drives::for_entry(state, context, entry_id).await?;
    serve(state, headers, &context, entry_id, intent, how).await
}

/// Answers a caller's read of an entry they may see: a folder as an archive, a
/// file as [`deliver`] decides.
pub(crate) async fn serve(
    state: &AppState,
    headers: &HeaderMap,
    context: &ExecutionContext,
    entry_id: EntryId,
    intent: ContentIntent,
    how: DeliveryQuery,
) -> Result<Response, AppError> {
    if matches!(intent, ContentIntent::Download) {
        let entry = state
            .metadata
            .visible_entry(context, entry_id)
            .await
            .map_err(metadata_error)?;
        if entry.is_folder() {
            return super::archive::serve(state, context, entry_id, headers).await;
        }
    }
    extract::scoped(context, async {
        let files = state.content_adapter.as_ref();
        let target = files.authorize_download(context, entry_id).await?;
        let tenant = TenantContext::from_execution(context);
        let response = deliver(state, headers, &tenant, target, intent, how).await?;
        files
            .record_content_access(context, entry_id, intent)
            .await?;
        Ok(response)
    })
    .await
}

/// Names the bytes of a version, which never change, without asking storage.
fn version_tag(target: &DownloadTarget) -> String {
    hex::encode(&Sha256::digest(target.key.as_str())[..16])
}

/// Answers a read of an authorized file with the least work: nothing when the
/// caller already holds these bytes, a link to storage when it asked for one
/// and the file is worth the trip, the relayed bytes otherwise.
pub(super) async fn deliver(
    state: &AppState,
    headers: &HeaderMap,
    tenant: &TenantContext,
    mut target: DownloadTarget,
    intent: ContentIntent,
    how: DeliveryQuery,
) -> Result<Response, AppError> {
    if how.light
        && let Some(size) = state
            .content_adapter
            .metadata_repository()
            .light_copy_size(tenant, target.entry_id)
            .await?
    {
        target = DownloadTarget {
            filename: format!("{}.ogg", target.filename),
            content_type: "audio/ogg".to_owned(),
            size,
            key: target.key.light_copy(),
            provider_version_id: None,
            ..target
        };
    }
    let etag = format!("\"{}\"", version_tag(&target));
    let mut response = if delivery::names(headers, &header::IF_NONE_MATCH, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        if how.direct
            && target.size >= DIRECT_MIN_BYTES
            && let Some(url) = state
                .content
                .direct_link(
                    &target,
                    delivery::served_type(&target.content_type, intent),
                    &delivery::disposition(&target.filename, intent),
                )
                .await?
        {
            return Ok((
                StatusCode::TEMPORARY_REDIRECT,
                [
                    (header::LOCATION, header_text(url.as_str())?),
                    (header::CACHE_CONTROL, DIRECT_REDIRECT_CACHE),
                ],
            )
                .into_response());
        }
        // A part is only good with the rest of the same version.
        let same = !headers.contains_key(header::IF_RANGE)
            || delivery::names(headers, &header::IF_RANGE, &etag);
        let range = delivery::requested_range(headers)?.filter(|_| same);
        delivery::response(state.content.open_target(target, range).await?, intent)?
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, REVALIDATED);
    headers.insert(header::ETAG, header_text(&etag)?);
    Ok(response)
}

/// Answers with the stored preview picture of an authorized file.
pub(super) fn picture(
    headers: &HeaderMap,
    target: &DownloadTarget,
    content_type: String,
    bytes: Vec<u8>,
) -> Result<Response, AppError> {
    let etag = format!("\"{}-preview\"", version_tag(target));
    let mut response = if delivery::names(headers, &header::IF_NONE_MATCH, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let content = ContentDelivery {
            filename: target.filename.clone(),
            content_type,
            total_size: bytes.len() as u64,
            range: None,
            etag: None,
            body: Box::pin(futures::stream::iter([Ok(bytes.into())])),
        };
        delivery::response(content, ContentIntent::Render)?
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, REVALIDATED);
    headers.insert(header::ETAG, header_text(&etag)?);
    Ok(response)
}

fn header_text(value: &str) -> Result<HeaderValue, AppError> {
    HeaderValue::from_str(value).map_err(|_| AppError::Internal {
        category: "content_response_header",
    })
}

/// Stores an uploaded file of any supported size.
///
/// The client streams one request; Briefcase decides internally whether the
/// bytes fit a single provider request or need a multipart transfer. Uploading
/// over an existing file publishes that file's next version.
pub(crate) async fn upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<EntryDto>), AppError> {
    let headers = state.upload_tickets.redeem(headers)?;
    // Verify the credential shape before admitting a single byte of body.
    auth::require_bearer_shape(&headers)?;
    let idempotency_key = extract::required_idempotency_key(&headers)?;
    let context = extract::authenticate(&state, &headers, Action::UploadFile, "uploads").await?;
    let parts = parse_upload(
        extract::multipart(multipart)?,
        state.temporary_directory.clone(),
    )
    .await?;
    let context = match &parts.destination {
        UploadDestination::Folder(parent_id) => {
            drives::for_entry(&state, context, *parent_id).await?
        }
        UploadDestination::Path(_) | UploadDestination::DriveRoot => {
            drives::named(&state, context, parts.drive.as_deref()).await?
        }
    };
    let parent_id = destination_folder(&state, &context, &parts.destination).await?;
    let resource = parent_id.to_string();
    let request_hash = with_self_destruct(
        upload_fingerprint(
            "upload_file",
            &resource,
            parts.name.as_str(),
            &parts.content_type,
            parts.file.size(),
            parts.file.sha256(),
        ),
        parts.self_destruct.map(LifetimeMinutes::minutes),
    );
    let command = UploadCommand {
        parent_id,
        name: parts.name,
        content_type: parts.content_type,
        idempotency_key,
        request_hash,
        self_destruct: parts.self_destruct,
    };
    let staged = StagedContent {
        path: parts.file.path(),
        offset: 0,
        size: parts.file.size(),
        sha256: *parts.file.sha256(),
    };
    let entry_id =
        extract::scoped(&context, state.content.upload(&context, &command, staged)).await?;
    let entry = extract::scoped(&context, state.metadata.get_entry(&context, entry_id))
        .await
        .map_err(metadata_error)?;
    Ok((StatusCode::CREATED, Json(state.entry_dto(entry).await?)))
}

/// Gives Briefcase's website a ticket its page can send one file with, straight
/// to this service (see the `upload_ticket` module).
pub(crate) async fn upload_ticket(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<(StatusCode, Json<UploadTicketDto>), AppError> {
    let (_, token) =
        extract::authenticate_with_token(&state, &headers, Action::UploadFile, "upload_ticket")
            .await?;
    let expires_at = OffsetDateTime::now_utc() + LIFETIME;
    Ok((
        StatusCode::CREATED,
        Json(UploadTicketDto {
            ticket: state.upload_tickets.seal(&token, expires_at)?,
            url: state.mapper.uploads_url(),
            expires_at,
        }),
    ))
}

/// Moves an upload its sender stores straight in the bucket on by one step:
/// `202` with a link for every missing part, or `201` with the entry once
/// storage holds them all. The sender repeats the same call for both.
pub(crate) async fn direct_upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<DirectUploadDto>, JsonRejection>,
) -> Result<Response, AppError> {
    let idempotency_key = extract::required_idempotency_key(&headers)?;
    let body = extract::json(body)?;
    let content_type = body
        .content_type
        .unwrap_or_else(|| DEFAULT_CONTENT_TYPE.to_owned());
    if content_type.len() > 255 || content_type.parse::<mime::Mime>().is_err() {
        return Err(AppError::validation("invalid_content_type"));
    }
    let name = EntryName::new(body.name).map_err(|_| AppError::validation("invalid_name"))?;
    let sha256 = extract::sha256(&body.sha256)?;
    let part_sha256 = body
        .part_sha256
        .iter()
        .map(|value| extract::sha256(value))
        .collect::<Result<Vec<_>, _>>()?;
    let self_destruct = body
        .self_destruct_minutes
        .map(LifetimeMinutes::new)
        .transpose()
        .map_err(|_| AppError::validation("invalid_self_destruct_minutes"))?;
    let destination = match (body.parent_id, body.path) {
        (Some(_), Some(_)) => return Err(AppError::bad_request("duplicate_destination")),
        (Some(parent_id), None) => UploadDestination::Folder(extract::entry_id(parent_id)?),
        (None, Some(path)) => UploadDestination::Path(
            EntryPath::new(&path).map_err(|_| AppError::validation("invalid_path"))?,
        ),
        (None, None) => UploadDestination::DriveRoot,
    };
    let context = extract::authenticate(&state, &headers, Action::UploadFile, "uploads").await?;
    let context = match &destination {
        UploadDestination::Folder(parent_id) => {
            drives::for_entry(&state, context, *parent_id).await?
        }
        UploadDestination::Path(_) | UploadDestination::DriveRoot => {
            drives::named(&state, context, body.drive.as_deref()).await?
        }
    };
    let parent_id = destination_folder(&state, &context, &destination).await?;
    let request_hash = with_self_destruct(
        // The same as an ordinary upload's, which then goes on with this one's session when its
        // sender turns out not to reach storage.
        upload_fingerprint(
            "upload_file",
            &parent_id.to_string(),
            name.as_str(),
            &content_type,
            body.size,
            &sha256,
        ),
        self_destruct.map(LifetimeMinutes::minutes),
    );
    let command = DirectUploadCommand {
        session: InitiateMultipartCommand {
            parent_id,
            name,
            size: body.size,
            content_type,
            idempotency_key,
            request_hash,
            self_destruct,
            direct_only: true,
        },
        sha256,
        part_sha256,
        near: extract::near_storage(&headers),
    };
    match extract::scoped(&context, state.content.direct_upload(&context, &command)).await? {
        DirectUpload::Missing(links) => Ok((StatusCode::ACCEPTED, Json(links)).into_response()),
        DirectUpload::Stored(entry_id) => {
            let entry = extract::scoped(&context, state.metadata.get_entry(&context, entry_id))
                .await
                .map_err(metadata_error)?;
            Ok((StatusCode::CREATED, Json(state.entry_dto(entry).await?)).into_response())
        }
    }
}

pub(crate) async fn list_versions(
    State(state): State<AppState>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    Query(query): Query<PageQuery>,
) -> Result<Json<FileVersionPageDto>, AppError> {
    let entry_id = extract::entry_id(extract::path(path)?)?;
    let resource = entry_id.to_string();
    let context = extract::authenticate(&state, &headers, Action::ListVersions, &resource).await?;
    let context = drives::for_entry(&state, context, entry_id).await?;
    let page = extract::scoped(
        &context,
        state.metadata.list_versions(
            &context,
            &ListVersionsQuery {
                entry_id,
                page: PageRequest::new(query.cursor, query.limit.unwrap_or(100))
                    .map_err(|_| AppError::validation("invalid_pagination"))?,
            },
        ),
    )
    .await
    .map_err(metadata_error)?;
    Ok(Json(FileVersionPageDto {
        items: super::super::mapping::ResponseMapper::versions(page.items)?,
        next_cursor: page.next_cursor,
    }))
}

pub(crate) async fn restore_version(
    State(state): State<AppState>,
    headers: HeaderMap,
    path: Result<Path<(Uuid, String)>, PathRejection>,
) -> Result<Json<EntryDto>, AppError> {
    let (entry_uuid, version_text) = extract::path(path)?;
    let entry_id = extract::entry_id(entry_uuid)?;
    let version_id = extract::version_id(&version_text)?;
    let resource = version_id.to_string();
    let context =
        extract::authenticate(&state, &headers, Action::RestoreVersion, &resource).await?;
    let context = drives::for_entry(&state, context, entry_id).await?;
    let idempotency_key = extract::required_idempotency_key(&headers)?;
    let request_hash =
        extract::request_fingerprint("restore_version", &resource, &(entry_uuid, &version_text))?;
    let restored_entry_id = extract::scoped(
        &context,
        state.content.restore_version(
            &context,
            &RestoreVersionCommand {
                entry_id,
                version_id,
                idempotency_key,
                request_hash,
            },
        ),
    )
    .await?;
    let entry = extract::scoped(
        &context,
        state.metadata.get_entry(&context, restored_entry_id),
    )
    .await
    .map_err(metadata_error)?;
    Ok(Json(state.entry_dto(entry).await?))
}

pub(crate) async fn configure_storage(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<BucketConfigurationDto>, JsonRejection>,
) -> Result<Json<BucketConfigurationStatusDto>, AppError> {
    let body = extract::json(body)?;
    extract::validation(validation::bucket_configuration(&body))?;
    let context =
        extract::authenticate(&state, &headers, Action::ConfigureStorage, "storage").await?;
    let context = drives::named(&state, context, body.drive.as_deref()).await?;
    let resource = context.authorization().organization_id().as_str();
    let idempotency = extract::idempotency_key(&headers)?
        .map(|key| {
            extract::request_fingerprint("configure_storage", resource, &body)
                .map(|fingerprint| (key, fingerprint))
        })
        .transpose()?;
    let command = ConfigureStorageCommand {
        bucket_name: body.bucket_name,
        region: body.region,
        role_arn: body.role_arn,
        prefix: body.prefix,
        aws_account_id: body.aws_account_id,
        encryption: match body.encryption_mode {
            EncryptionModeDto::SseS3 => EncryptionMode::SseS3,
            EncryptionModeDto::SseKms => EncryptionMode::SseKms,
        },
        kms_key_arn: body.kms_key_arn,
        idempotency,
    };
    let result = extract::scoped(
        &context,
        state.content.configure_storage(&context, &command),
    )
    .await?;
    Ok(Json(BucketConfigurationStatusDto {
        status: if result.configured {
            BucketConfigurationStateDto::Configured
        } else {
            BucketConfigurationStateDto::Failed
        },
        tested_at: result.tested_at,
        failure_reason: result.failure_reason,
    }))
}

/// Where an upload should land, named either way the contract allows.
enum UploadDestination {
    /// Destination folder identifier.
    Folder(EntryId),
    /// Destination folder path, within the named (or the caller's) drive.
    Path(EntryPath),
    /// The top of the named (or the caller's) drive.
    DriveRoot,
}

struct UploadParts {
    destination: UploadDestination,
    drive: Option<String>,
    name: EntryName,
    content_type: String,
    file: StagedUpload,
    self_destruct: Option<LifetimeMinutes>,
}

/// Resolves the destination folder, whichever way the client addressed it.
async fn destination_folder(
    state: &AppState,
    context: &ExecutionContext,
    destination: &UploadDestination,
) -> Result<EntryId, AppError> {
    match destination {
        UploadDestination::Folder(entry_id) => Ok(*entry_id),
        UploadDestination::DriveRoot => {
            let root = extract::scoped(context, state.metadata.drive_root(context))
                .await
                .map_err(metadata_error)?;
            Ok(root.entry.id)
        }
        UploadDestination::Path(path) => {
            let parent = extract::scoped(context, state.metadata.get_entry_by_path(context, path))
                .await
                .map_err(metadata_error)?;
            if !parent.is_folder() {
                return Err(AppError::NotFound);
            }
            Ok(parent.id())
        }
    }
}

async fn parse_upload(
    mut multipart: Multipart,
    temporary_directory: std::path::PathBuf,
) -> Result<UploadParts, AppError> {
    let mut destination = None;
    let mut drive = None;
    let mut file = None;
    let mut self_destruct = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|error| extract::map_multipart_error(&error))?
    {
        let field_name = field
            .name()
            .ok_or_else(|| AppError::bad_request("unnamed_multipart_field"))?
            .to_owned();
        match field_name.as_str() {
            "parent_id" => {
                if destination.is_some() {
                    return Err(AppError::bad_request("duplicate_destination"));
                }
                let value = read_text_field(field, 64).await?;
                let value = Uuid::parse_str(value.trim())
                    .map_err(|_| AppError::bad_request("invalid_parent_id"))?;
                destination = Some(UploadDestination::Folder(extract::entry_id(value)?));
            }
            "path" => {
                if destination.is_some() {
                    return Err(AppError::bad_request("duplicate_destination"));
                }
                let value = read_text_field(field, 2_048).await?;
                let path =
                    EntryPath::new(&value).map_err(|_| AppError::validation("invalid_path"))?;
                destination = Some(UploadDestination::Path(path));
            }
            "drive" => {
                if drive.is_some() {
                    return Err(AppError::bad_request("duplicate_drive"));
                }
                let value = read_text_field(field, 80).await?;
                if value.trim().is_empty() {
                    return Err(AppError::validation("invalid_drive"));
                }
                drive = Some(value.trim().to_owned());
            }
            "file" => {
                if file.is_some() {
                    return Err(AppError::bad_request("duplicate_file"));
                }
                let name = field
                    .file_name()
                    .ok_or_else(|| AppError::bad_request("missing_filename"))?
                    .to_owned();
                let content_type = field
                    .content_type()
                    .map_or_else(|| DEFAULT_CONTENT_TYPE.to_owned(), ToString::to_string);
                if content_type.len() > 255 || content_type.parse::<mime::Mime>().is_err() {
                    return Err(AppError::validation("invalid_content_type"));
                }
                let name =
                    EntryName::new(name).map_err(|_| AppError::validation("invalid_name"))?;
                let staged = upload::stage_multipart_field(
                    field,
                    temporary_directory.clone(),
                    MAX_UPLOAD_BYTES,
                )
                .await
                .map_err(extract::map_staging_error)?;
                file = Some((name, content_type, staged));
            }
            "self_destruct_minutes" => {
                if self_destruct.is_some() {
                    return Err(AppError::bad_request("duplicate_self_destruct_minutes"));
                }
                let value = read_text_field(field, 16).await?;
                let minutes = value
                    .trim()
                    .parse::<u32>()
                    .ok()
                    .and_then(|minutes| LifetimeMinutes::new(minutes).ok())
                    .ok_or_else(|| AppError::validation("invalid_self_destruct_minutes"))?;
                self_destruct = Some(minutes);
            }
            _ => return Err(AppError::bad_request("unknown_multipart_field")),
        }
    }

    // Without a folder the file goes at the top of the drive.
    let destination = destination.unwrap_or(UploadDestination::DriveRoot);
    if drive.is_some() && matches!(destination, UploadDestination::Folder(_)) {
        return Err(AppError::validation("drive_with_parent_id"));
    }
    let (name, content_type, file) = file.ok_or_else(|| AppError::bad_request("missing_file"))?;
    Ok(UploadParts {
        destination,
        drive,
        name,
        content_type,
        file,
        self_destruct,
    })
}

async fn read_text_field(mut field: Field<'_>, maximum_bytes: usize) -> Result<String, AppError> {
    let mut value = Vec::new();
    while let Some(chunk) = field
        .chunk()
        .await
        .map_err(|error| extract::map_multipart_error(&error))?
    {
        let new_length = value
            .len()
            .checked_add(chunk.len())
            .ok_or(AppError::PayloadTooLarge)?;
        if new_length > maximum_bytes {
            return Err(AppError::PayloadTooLarge);
        }
        value.extend_from_slice(&chunk);
    }
    String::from_utf8(value).map_err(|_| AppError::bad_request("invalid_multipart_text"))
}
