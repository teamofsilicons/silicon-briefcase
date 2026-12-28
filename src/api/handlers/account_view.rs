//! What an account sees in its own Briefcase, for the account itself or the
//! custodian of a Silicon: its notifications, what was shared with it, and who
//! it shares with. These only read. A custodian looking never marks the
//! Silicon's inbox read, never leaves a trace that the Silicon looked, and
//! gains no access to a file that was shared with the Silicon alone.

use axum::{
    Json,
    extract::{Path, Query, State, rejection::QueryRejection},
    http::HeaderMap,
    response::Response,
};
use serde::Deserialize;
use serde_json::json;

use super::{
    super::{
        auth::Action,
        drives,
        dto::{NotificationInboxDto, PageQuery},
        extract,
        mapping::metadata_error,
        state::AppState,
        validation,
    },
    accounts::private_json,
    drives::{
        account_json, decode_cursor, encode_cursor, managed_account, shared_with, sharers_json,
    },
    people,
};
use crate::{
    application::{context::ExecutionContext, service::MetadataServiceError},
    domain::{
        account::AccountUuid,
        actor::{ActorId, ActorRef, AuthenticationMode, DriveAccess, RequestAuthContext},
    },
    error::AppError,
    infrastructure::postgres::accounts::AccountRecord,
};

const fn internal() -> AppError {
    AppError::Internal {
        category: "account_view",
    }
}

/// `account` reading in the drive of `owner`, with no more than its own rights.
fn viewed_by(
    caller: &ExecutionContext,
    account: &AccountRecord,
    owner: &AccountRecord,
) -> Result<ExecutionContext, AppError> {
    let actor = |record: &AccountRecord| {
        ActorId::new(record.uuid.as_str())
            .map(|id| ActorRef::new(record.kind, id))
            .map_err(|_| internal())
    };
    let access = if account.uuid == owner.uuid {
        DriveAccess::Owner
    } else {
        DriveAccess::Visitor
    };
    let authorization = RequestAuthContext::for_drive(
        actor(owner)?,
        actor(account)?,
        access,
        AuthenticationMode::Bearer,
    )
    .map_err(|_| internal())?;
    Ok(ExecutionContext::new(authorization, caller.request_id()))
}

/// The account's twenty newest notifications and unread count, left unread.
pub(crate) async fn notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account): Path<String>,
) -> Result<Json<NotificationInboxDto>, AppError> {
    let caller =
        extract::authenticate(&state, &headers, Action::ListNotifications, "notifications").await?;
    let (_, record) = managed_account(&state, &caller, &account, false).await?;
    let context = viewed_by(&caller, &record, &record)?;
    let inbox = extract::scoped(&context, state.metadata.notification_inbox(&context))
        .await
        .map_err(metadata_error)?;
    let drives = std::iter::once(record.uuid.clone()).chain(
        inbox
            .items
            .iter()
            .filter_map(|item| item.subject.as_ref()?.drive.clone()),
    );
    Ok(Json(
        state.mapper_for(drives).await?.inbox(&record.uuid, inbox)?,
    ))
}

/// The accounts it shared with or received shares from. Its address book stays
/// with Silicon Contacts, which answers only the account itself.
pub(crate) async fn recipients(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account): Path<String>,
) -> Result<Response, AppError> {
    let caller = extract::authenticate(&state, &headers, Action::ReadAccount, "recipients").await?;
    let (owner, _) = managed_account(&state, &caller, &account, false).await?;
    let items = people::invite_history(&state, owner.as_str()).await?;
    Ok(private_json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub(crate) struct Page {
    cursor: Option<String>,
    limit: Option<u16>,
}

/// What other accounts shared with the account by name, newest first.
/// `can_open` says whether the caller may open the entry too.
pub(crate) async fn shared(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(account): Path<String>,
    page: Result<Query<Page>, QueryRejection>,
) -> Result<Response, AppError> {
    let page = extract::query(page)?;
    extract::validation(validation::page(&PageQuery {
        cursor: page.cursor.clone(),
        limit: page.limit,
    }))?;
    let before = page.cursor.as_deref().map(decode_cursor).transpose()?;
    let limit = page.limit.unwrap_or(100);
    let caller = extract::authenticate(&state, &headers, Action::ListShared, "shared").await?;
    let (_, record) = managed_account(&state, &caller, &account, false).await?;
    let rows = shared_with(&state, &record, before, limit).await?;
    let has_more = rows.len() > usize::from(limit);
    let mapper = state
        .mapper_for(rows.iter().map(|row| row.drive.clone()))
        .await?;
    let mut items = Vec::new();
    let mut last = None;
    for row in rows.into_iter().take(usize::from(limit)) {
        last = Some(row.cursor());
        let drive = AccountUuid::new(row.drive.clone()).map_err(|_| internal())?;
        let owner = state.accounts.record(&drive).await?;
        let entry_id = extract::entry_id(row.entry_id)?;
        let context = viewed_by(&caller, &record, &owner)?;
        let item =
            match extract::scoped(&context, state.metadata.peek_entry(&context, entry_id)).await {
                Ok(item) => item,
                // The share ended or the entry moved to the bin since the lookup.
                Err(MetadataServiceError::NotFound) => continue,
                Err(error) => return Err(metadata_error(error)),
            };
        let can_open = match drives::enter(&state, caller.clone(), &row.drive).await {
            Ok(own) => {
                match extract::scoped(&own, state.metadata.peek_entry(&own, entry_id)).await {
                    Ok(_) => true,
                    Err(MetadataServiceError::NotFound) => false,
                    Err(error) => return Err(metadata_error(error)),
                }
            }
            Err(AppError::NotFound) => false,
            Err(error) => return Err(error),
        };
        items.push(json!({
            "owner": account_json(&owner),
            "shared_at": row.shared_at,
            "shared_by": sharers_json(&state, row.sharers).await?,
            "entry": mapper.entry_item(&row.drive, item)?,
            "can_open": can_open,
        }));
    }
    let next_cursor = match last {
        Some(cursor) if has_more => Some(encode_cursor(&cursor)?),
        _ => None,
    };
    Ok(private_json(
        json!({ "items": items, "next_cursor": next_cursor }),
    ))
}
