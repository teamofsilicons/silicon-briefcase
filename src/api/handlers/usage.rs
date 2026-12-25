//! Storage consumption and limit reporting.

use axum::{
    Json,
    extract::{Query, State, rejection::QueryRejection},
    http::HeaderMap,
};

use crate::error::AppError;

use super::super::{
    auth::Action,
    drives,
    dto::{DriveQuery, OrganizationUsageDto, StorageUsageDto},
    extract,
    mapping::metadata_error,
    state::AppState,
    validation,
};
use crate::domain::{actor::ActorKind, quota::StorageUsage};

/// Returns a drive's consumption and limits, in bytes: the caller's own, or
/// (with `drive`) that of a Silicon it looks after.
pub(crate) async fn organization_usage(
    State(state): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<DriveQuery>, QueryRejection>,
) -> Result<Json<OrganizationUsageDto>, AppError> {
    let query = extract::query(query)?;
    extract::validation(validation::drive(query.drive.as_deref()))?;
    let context = extract::authenticate(&state, &headers, Action::ReadUsage, "usage").await?;
    let context = drives::named(&state, context, query.drive.as_deref()).await?;
    let usage = extract::scoped(&context, state.metadata.organization_usage(&context))
        .await
        .map_err(metadata_error)?;
    Ok(Json(super::super::mapping::ResponseMapper::usage(&usage)))
}

/// Returns retained bytes for the signed-in Carbon and every Silicon drive it
/// can manage. Limits and remaining capacity are intentionally omitted.
pub(crate) async fn storage_usage(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<StorageUsageDto>, AppError> {
    let context =
        extract::authenticate(&state, &headers, Action::ReadUsage, "usage/storage").await?;
    let own = drives::own(&state, context.clone()).await?;
    let mut contexts = vec![own];
    if context.authorization().actor().kind() == ActorKind::Carbon {
        state.accounts.learn_unknown_custodians().await;
        if let Some(account) = context.authorization().account() {
            for silicon in state.accounts.custodial_silicons(&account.uuid).await? {
                if let Ok(entered) = drives::enter(&state, context.clone(), &silicon.uuid).await {
                    contexts.push(entered);
                }
            }
        }
    }
    let mut usage = StorageUsage::default();
    for entered in contexts {
        let drive_actor = entered.authorization().actor().clone();
        if drive_actor.kind() == ActorKind::Silicon
            && !usage
                .silicons
                .iter()
                .any(|existing| existing.actor == drive_actor)
        {
            usage
                .silicons
                .push(crate::domain::quota::ActorStorageUsage {
                    actor: drive_actor,
                    used_bytes: 0,
                });
        }
        for item in extract::scoped(&entered, state.metadata.actor_storage_usage(&entered))
            .await
            .map_err(metadata_error)?
        {
            usage.used_bytes = usage.used_bytes.saturating_add(item.used_bytes);
            match item.actor.kind() {
                ActorKind::Carbon => {
                    usage.carbon_used_bytes =
                        usage.carbon_used_bytes.saturating_add(item.used_bytes);
                }
                ActorKind::Silicon => {
                    if let Some(existing) = usage
                        .silicons
                        .iter_mut()
                        .find(|existing| existing.actor == item.actor)
                    {
                        existing.used_bytes = existing.used_bytes.saturating_add(item.used_bytes);
                    } else {
                        usage.silicons.push(item);
                    }
                }
            }
        }
    }
    usage
        .silicons
        .sort_by(|left, right| left.actor.id().as_str().cmp(right.actor.id().as_str()));
    Ok(Json(super::super::mapping::ResponseMapper::storage_usage(
        usage,
    )))
}
