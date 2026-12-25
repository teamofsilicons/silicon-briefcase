//! Read-only public-link access and authenticated sharing/log controls.

use super::super::{
    auth::Action,
    drives,
    dto::{LinkAccessDto, PageQuery},
    extract,
    state::AppState,
};
use super::content::DeliveryQuery;
use crate::{
    application::content::{ContentDelivery, ContentIntent},
    domain::{account::is_tenant_key, entry::EntryPath},
    error::AppError,
    infrastructure::postgres::{TenantContext, sharing::LogPage},
};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LinkUpdate {
    pub enabled: bool,
    /// With `enabled: true`, makes the link an expiring link that ends after 1 to
    /// 43,200 minutes; setting it again on a live expiring link restarts the
    /// clock. Omitted, the link is permanent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_in_minutes: Option<crate::domain::lifetime::LifetimeMinutes>,
}

pub(crate) async fn link_access(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<LinkAccessDto>, AppError> {
    let context =
        extract::authenticate(&state, &headers, Action::ReadEntry, &id.to_string()).await?;
    let context = drives::for_entry(&state, context, extract::entry_id(id)?).await?;
    let access = state
        .content_adapter
        .metadata_repository()
        .link_access(&context, extract::entry_id(id)?)
        .await?;
    let drive = context.authorization().organization_id().as_str();
    Ok(Json(
        state
            .mapper_for([drive])
            .await?
            .link_access(drive, &access)?,
    ))
}

pub(crate) async fn set_link_access(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<LinkUpdate>,
) -> Result<Json<LinkAccessDto>, AppError> {
    let context =
        extract::authenticate(&state, &headers, Action::GrantPermission, &id.to_string()).await?;
    let context = drives::for_entry(&state, context, extract::entry_id(id)?).await?;
    let metadata = extract::mutation(&headers, "set_link_access", &id.to_string(), &body, true)?;
    let access = state
        .content_adapter
        .metadata_repository()
        .set_link_access(
            &context,
            extract::entry_id(id)?,
            body.enabled,
            body.expires_in_minutes,
            &metadata,
        )
        .await?;
    let drive = context.authorization().organization_id().as_str();
    Ok(Json(
        state
            .mapper_for([drive])
            .await?
            .link_access(drive, &access)?,
    ))
}

pub(crate) async fn logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<PageQuery>,
) -> Result<Json<LogPage>, AppError> {
    let context =
        extract::authenticate(&state, &headers, Action::ListActivity, &id.to_string()).await?;
    let context = drives::for_entry(&state, context, extract::entry_id(id)?).await?;
    let cursor = query
        .cursor
        .map(|v| {
            v.parse()
                .map_err(|_| AppError::bad_request("invalid_cursor"))
        })
        .transpose()?;
    let limit = query.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) {
        return Err(AppError::validation("invalid_limit"));
    }
    Ok(Json(
        state
            .content_adapter
            .metadata_repository()
            .logs(&context, extract::entry_id(id)?, cursor, limit)
            .await?,
    ))
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct PublicQuery {
    /// metadata, contents, inline, preview, or attachment.
    pub view: Option<String>,
    pub cursor: Option<Uuid>,
    /// With `view=attachment`, the name to save the file under: the end of its own name (an app
    /// that stores `20261224-k3f9a2-plan.pdf` offers `plan.pdf`). Any other name is ignored, so
    /// a link never passes a file off as something else.
    pub filename: Option<String>,
    /// With `view=inline` or `attachment`, follow a redirect to storage for files of 1 MiB and more.
    #[serde(default)]
    pub direct: bool,
    /// With `view=inline` or `attachment`, take the light copy of a sound file, when it has one.
    #[serde(default)]
    pub light: bool,
}

/// Serves what anyone with the link may read at `path` in the drive `org`.
pub(crate) async fn read_public(
    state: &AppState,
    headers: &HeaderMap,
    org: &str,
    path: &str,
    query: PublicQuery,
) -> Result<Response, AppError> {
    if !is_tenant_key(org) {
        return Err(AppError::NotFound);
    }
    let path = EntryPath::new(path).map_err(|_| AppError::NotFound)?;
    let tenant = TenantContext::for_service(org, "public-link");
    let repo = state.content_adapter.metadata_repository();
    let mut response = match query.view.as_deref().unwrap_or("metadata") {
        "metadata" => Ok(Json(repo.public_entry(&tenant, path.as_str()).await?).into_response()),
        "contents" => Ok(Json(
            repo.public_children(&tenant, path.as_str(), query.cursor)
                .await?,
        )
        .into_response()),
        "inline" | "preview" | "attachment" => {
            let intent = if query.view.as_deref() == Some("attachment") {
                ContentIntent::Download
            } else {
                ContentIntent::Render
            };
            let entry = repo.public_entry(&tenant, path.as_str()).await?;
            if entry.entry_type == "folder" && matches!(intent, ContentIntent::Download) {
                return super::archive::serve_public(state, tenant, path.into_inner(), headers)
                    .await;
            }
            let mut target = state
                .content_adapter
                .public_download(&tenant, path.as_str())
                .await?;
            if query.view.as_deref() == Some("preview") {
                if let Some((content_type, bytes)) =
                    repo.public_thumbnail(&tenant, target.entry_id).await?
                {
                    return super::content::picture(headers, &target, content_type, bytes);
                }
                // A photo stands in for its small copy; a video must not load as its own poster.
                if !target.content_type.starts_with("image/") {
                    return Err(AppError::NotFound);
                }
            }
            if let Some(name) = query.filename
                && !name.is_empty()
                && target.filename.ends_with(&name)
            {
                target.filename = name;
            }
            let how = DeliveryQuery {
                direct: query.direct,
                light: query.light,
            };
            return super::content::deliver(state, headers, &tenant, target, intent, how).await;
        }
        _ => Err(AppError::bad_request("invalid_view")),
    }?;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

pub(super) async fn open_public(
    state: &AppState,
    tenant: &TenantContext,
    path: &str,
    range: Option<crate::application::ports::RangeRequest>,
) -> Result<ContentDelivery, AppError> {
    let target = state.content_adapter.public_download(tenant, path).await?;
    state.content.open_target(target, range).await
}
