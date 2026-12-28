//! Link authority and audit-log queries, always inside the selected tenant.

use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

use super::{
    PostgresRepository, TenantContext,
    metadata::common::{self, begin, load_entry, map_sql, record_change},
};
use crate::{
    application::{context::ExecutionContext, service::MutationMetadata},
    domain::lifetime::LifetimeMinutes,
    domain::{
        ids::EntryId,
        permission::{Capability, EntryVisibility},
    },
    error::AppError,
};

fn repo_error(value: crate::application::service::MetadataRepositoryError) -> AppError {
    crate::api::mapping::metadata_error(value.into())
}

fn error(value: super::metadata::common::Result<()>) -> Result<(), AppError> {
    value.map_err(repo_error)
}

#[derive(Clone, Debug)]
pub(crate) struct LinkAccess {
    pub path: crate::domain::entry::EntryPath,
    pub can_manage: bool,
    pub enabled: bool,
    pub effective: bool,
    pub inherited_from: Option<Uuid>,
    /// When this entry's own expiring link ends; `None` when permanent or off.
    pub expires_at: Option<OffsetDateTime>,
}

impl PostgresRepository {
    pub(crate) async fn link_access(
        &self,
        context: &ExecutionContext,
        id: EntryId,
    ) -> Result<LinkAccess, AppError> {
        let mut request = begin(self, context).await.map_err(repo_error)?;
        let entry = load_entry(&mut request.transaction, context, id, false, false)
            .await
            .map_err(repo_error)?
            .ok_or(AppError::NotFound)?;
        if entry.authorization(context.authorization()).visibility() != EntryVisibility::Full {
            return Err(AppError::NotFound);
        }
        // Link access is managed by whoever may manage the entry's shares:
        // its creator, the drive's owner, or the custodian of either. A
        // drive's root and its apps folders never get a link.
        let can_manage = entry.system_kind.is_none()
            && entry
                .authorization(context.authorization())
                .allows(Capability::ManagePermissions);
        let result = read_link(
            &mut request.transaction,
            id.as_uuid(),
            entry.entry.path,
            can_manage,
        )
        .await?;
        request.transaction.commit().await.map_err(db)?;
        Ok(result)
    }

    #[allow(clippy::too_many_lines)]
    pub(crate) async fn set_link_access(
        &self,
        context: &ExecutionContext,
        id: EntryId,
        enabled: bool,
        lifetime: Option<LifetimeMinutes>,
        metadata: &MutationMetadata,
    ) -> Result<LinkAccess, AppError> {
        if lifetime.is_some() && !enabled {
            return Err(AppError::validation("expiring_link_requires_enabled"));
        }
        let mut request = begin(self, context).await.map_err(repo_error)?;
        let entry = load_entry(&mut request.transaction, context, id, false, true)
            .await
            .map_err(repo_error)?
            .ok_or(AppError::NotFound)?;
        let auth = entry.authorization(context.authorization());
        if auth.visibility() != EntryVisibility::Full {
            return Err(AppError::NotFound);
        }
        if entry.system_kind.is_some() {
            return Err(AppError::unprocessable(
                "protected_folder",
                "Link access is for files and folders inside a drive; the top of a drive and its apps folders cannot get a link.",
            ));
        }
        if !auth.allows(Capability::ManagePermissions) {
            return Err(AppError::Forbidden);
        }
        let claim = common::claim_idempotency(
            &mut request.transaction,
            &request.context,
            "set_link_access",
            metadata,
            Some(id.as_uuid()),
        )
        .await
        .map_err(repo_error)?;
        if !matches!(claim, common::IdempotencyClaim::Replay(_)) {
            let (live, previous_expires_at): (bool, Option<OffsetDateTime>) = sqlx::query_as(
                "SELECT link_public AND (link_expires_at IS NULL OR link_expires_at > clock_timestamp()), \
                        CASE WHEN link_expires_at > clock_timestamp() THEN link_expires_at END \
                   FROM briefcase.entries WHERE org_id=briefcase.current_org_id() AND entry_id=$1 FOR UPDATE",
            )
            .bind(id.as_uuid())
            .fetch_one(&mut *request.transaction)
            .await
            .map_err(db)?;
            // An expiring link is its own share: it never shortens a permanent
            // link that is already on.
            if lifetime.is_some() && live && previous_expires_at.is_none() {
                return Err(AppError::conflict("link_already_permanent"));
            }
            // An expiring link that ended moments ago may not be swept yet. Record
            // its expiry before this change overwrites the setting, exactly as
            // the sweep would have.
            sqlx::query(
                "INSERT INTO briefcase.audit_events \
                        (org_id, audit_id, entry_id, actor_type, actor_id, action, request_id, metadata, occurred_at) \
                 SELECT org_id, briefcase.new_uuid_v7(), entry_id, owner_type, owner_id, \
                        'entry.expiring_link_expired.v1', 'worker:share-expiry', \
                        jsonb_build_object('expires_at', link_expires_at, 'automatic', true), link_expires_at \
                   FROM briefcase.entries \
                  WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
                    AND link_expires_at <= clock_timestamp()",
            )
            .bind(id.as_uuid())
            .execute(&mut *request.transaction)
            .await
            .map_err(db)?;
            let expires_at: Option<OffsetDateTime> = sqlx::query_scalar(
                "UPDATE briefcase.entries SET link_public=$2, \
                        link_expires_at = CASE WHEN $3::integer IS NULL THEN NULL \
                                               ELSE clock_timestamp() + make_interval(mins => $3) END \
                  WHERE org_id=briefcase.current_org_id() AND entry_id=$1 RETURNING link_expires_at",
            )
            .bind(id.as_uuid())
            .bind(enabled)
            .bind(lifetime.map(LifetimeMinutes::as_i32))
            .fetch_one(&mut *request.transaction)
            .await
            .map_err(db)?;
            let action = match (enabled, expires_at, previous_expires_at) {
                (true, Some(_), None) => "entry.expiring_link_enabled.v1",
                (true, Some(_), Some(_)) => "entry.expiring_link_changed.v1",
                (true, None, Some(_)) => "entry.expiring_link_made_permanent.v1",
                (false, _, Some(_)) => "entry.expiring_link_revoked.v1",
                _ => "entry.link_access_changed.v1",
            };
            error(
                record_change(
                    &mut request.transaction,
                    &request.context,
                    Some(id.as_uuid()),
                    action,
                    "entry",
                    &id.to_string(),
                    json!({"enabled":enabled,"expires_at":expires_at.map(common::rfc3339),"previous_expires_at":previous_expires_at.map(common::rfc3339)}),
                )
                .await,
            )?;
            error(
                common::complete_idempotency(
                    &mut request.transaction,
                    &request.context,
                    "set_link_access",
                    metadata,
                    Some(id.as_uuid()),
                )
                .await,
            )?;
        }
        let result = read_link(
            &mut request.transaction,
            id.as_uuid(),
            entry.entry.path,
            true,
        )
        .await?;
        request.transaction.commit().await.map_err(db)?;
        Ok(result)
    }

    pub(crate) async fn logs(
        &self,
        context: &ExecutionContext,
        id: EntryId,
        cursor: Option<Uuid>,
        limit: u16,
    ) -> Result<LogPage, AppError> {
        let mut request = begin(self, context).await.map_err(repo_error)?;
        let entry = load_entry(&mut request.transaction, context, id, false, false)
            .await
            .map_err(repo_error)?
            .ok_or(AppError::NotFound)?;
        if !entry
            .authorization(context.authorization())
            .allows(Capability::Read)
        {
            return Err(AppError::NotFound);
        }
        let before: Option<OffsetDateTime> = if let Some(cursor) = cursor {
            Some(sqlx::query_scalar("SELECT occurred_at FROM briefcase.audit_events WHERE org_id=briefcase.current_org_id() AND entry_id=$1 AND audit_id=$2")
                .bind(id.as_uuid()).bind(cursor).fetch_optional(&mut *request.transaction).await.map_err(db)?.ok_or_else(|| AppError::bad_request("invalid_cursor"))?)
        } else {
            None
        };
        let mut rows = sqlx::query_as::<_, LogEvent>("SELECT audit_id AS id,actor_type,actor_id,origin_app_id AS app_id,action,metadata,occurred_at FROM briefcase.audit_events WHERE org_id=briefcase.current_org_id() AND entry_id=$1 AND occurred_at >= clock_timestamp()-interval '365 days' AND ($2::timestamptz IS NULL OR (occurred_at,audit_id)<($2,$3)) ORDER BY occurred_at DESC,audit_id DESC LIMIT $4")
            .bind(id.as_uuid()).bind(before).bind(cursor).bind(i64::from(limit)+1).fetch_all(&mut *request.transaction).await.map_err(db)?;
        let more = rows.len() > usize::from(limit);
        rows.truncate(usize::from(limit));
        let next_cursor = if more {
            rows.last().map(|row| row.id)
        } else {
            None
        };
        let mut items = Vec::with_capacity(rows.len());
        for row in rows {
            if row.action.starts_with("child.")
                && !entry
                    .authorization(context.authorization())
                    .allows(Capability::ManagePermissions)
            {
                let child = row
                    .metadata
                    .get("entry_id")
                    .and_then(Value::as_str)
                    .and_then(|s| s.parse::<Uuid>().ok())
                    .and_then(|id| EntryId::from_uuid(id).ok());
                let Some(child) = child else {
                    continue;
                };
                let visible = load_entry(&mut request.transaction, context, child, false, false)
                    .await
                    .map_err(repo_error)?;
                if !visible.is_some_and(|e| {
                    e.authorization(context.authorization())
                        .allows(Capability::Read)
                }) {
                    continue;
                }
            }
            items.push(row);
        }
        request.transaction.commit().await.map_err(db)?;
        Ok(LogPage { items, next_cursor })
    }

    pub(crate) async fn public_entry(
        &self,
        tenant: &TenantContext,
        path: &str,
    ) -> Result<PublicEntry, AppError> {
        let mut tx = self.begin(tenant).await.map_err(db)?;
        let entry = public_entry(&mut tx, path).await?;
        tx.commit().await.map_err(db)?;
        Ok(entry)
    }

    /// The small copy of a file's current version, once a photo has one. The caller has
    /// established that the file is public.
    pub(crate) async fn public_thumbnail(
        &self,
        tenant: &TenantContext,
        entry_id: EntryId,
    ) -> Result<Option<(String, Vec<u8>)>, AppError> {
        let mut tx = self.begin(tenant).await.map_err(db)?;
        let small = sqlx::query_as("SELECT p.content_type,p.image_bytes FROM briefcase.entry_previews p JOIN briefcase.entries e ON e.org_id=p.org_id AND e.entry_id=p.entry_id AND e.current_version_id=p.version_id WHERE p.org_id=briefcase.current_org_id() AND p.entry_id=$1 AND p.status='ready' AND p.content_type<>'image/svg+xml'")
            .bind(entry_id.as_uuid()).fetch_optional(&mut *tx).await.map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(small)
    }

    /// The size of the light copy of a sound file's current version, once it has one. The
    /// caller has established that the file may be read.
    pub(crate) async fn light_copy_size(
        &self,
        tenant: &TenantContext,
        entry_id: EntryId,
    ) -> Result<Option<u64>, AppError> {
        let mut tx = self.begin(tenant).await.map_err(db)?;
        let size: Option<i64> = sqlx::query_scalar("SELECT p.audio_bytes FROM briefcase.entry_previews p JOIN briefcase.entries e ON e.org_id=p.org_id AND e.entry_id=p.entry_id AND e.current_version_id=p.version_id WHERE p.org_id=briefcase.current_org_id() AND p.entry_id=$1 AND p.audio_bytes IS NOT NULL")
            .bind(entry_id.as_uuid()).fetch_optional(&mut *tx).await.map_err(db)?;
        tx.commit().await.map_err(db)?;
        Ok(size.and_then(|size| u64::try_from(size).ok()))
    }

    pub(crate) async fn public_children(
        &self,
        tenant: &TenantContext,
        path: &str,
        cursor: Option<Uuid>,
    ) -> Result<PublicPage, AppError> {
        let mut tx = self.begin(tenant).await.map_err(db)?;
        let root = public_entry(&mut tx, path).await?;
        if root.entry_type != "folder" {
            return Err(AppError::NotFound);
        }
        let mut items = sqlx::query_as::<_, PublicEntry>("SELECT entry_id AS id,name,path,entry_type,content_type,size_bytes AS size FROM briefcase.entries WHERE org_id=briefcase.current_org_id() AND parent_id=$1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR entry_id<$2) ORDER BY entry_id DESC LIMIT 101")
            .bind(root.id).bind(cursor).fetch_all(&mut *tx).await.map_err(db)?;
        let more = items.len() > 100;
        items.truncate(100);
        let next_cursor = if more {
            items.last().map(|e| e.id)
        } else {
            None
        };
        tx.commit().await.map_err(db)?;
        Ok(PublicPage { items, next_cursor })
    }
}

pub(super) async fn public_entry(
    tx: &mut Transaction<'_, Postgres>,
    path: &str,
) -> Result<PublicEntry, AppError> {
    sqlx::query_as::<_, PublicEntry>("SELECT e.entry_id AS id,e.name,e.path,e.entry_type,e.content_type,e.size_bytes AS size FROM briefcase.entries e JOIN briefcase.organizations o ON o.org_id=e.org_id WHERE e.org_id=briefcase.current_org_id() AND o.lifecycle_status='active' AND e.path=briefcase.resolve_identifier_path($1) AND e.deleted_at IS NULL AND EXISTS(SELECT 1 FROM briefcase.entry_closure c JOIN briefcase.entries a ON a.org_id=c.org_id AND a.entry_id=c.ancestor_id WHERE c.org_id=e.org_id AND c.descendant_id=e.entry_id AND a.link_public AND (a.link_expires_at IS NULL OR a.link_expires_at > clock_timestamp()) AND a.deleted_at IS NULL) AND NOT EXISTS(SELECT 1 FROM briefcase.entry_closure c JOIN briefcase.entries a ON a.org_id=c.org_id AND a.entry_id=c.ancestor_id WHERE c.org_id=e.org_id AND c.descendant_id=e.entry_id AND a.deleted_at IS NOT NULL)")
        .bind(path).fetch_optional(&mut **tx).await.map_err(db)?.ok_or(AppError::NotFound)
}

async fn read_link(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    path: crate::domain::entry::EntryPath,
    can_manage: bool,
) -> Result<LinkAccess, AppError> {
    let (enabled, expires_at): (bool, Option<OffsetDateTime>) = sqlx::query_as("SELECT link_public AND (link_expires_at IS NULL OR link_expires_at > clock_timestamp()), CASE WHEN link_expires_at > clock_timestamp() THEN link_expires_at END FROM briefcase.entries WHERE org_id=briefcase.current_org_id() AND entry_id=$1")
        .bind(id).fetch_one(&mut **tx).await.map_err(db)?;
    let inherited_from: Option<Uuid> = sqlx::query_scalar("SELECT a.entry_id FROM briefcase.entry_closure c JOIN briefcase.entries a ON a.org_id=c.org_id AND a.entry_id=c.ancestor_id WHERE c.org_id=briefcase.current_org_id() AND c.descendant_id=$1 AND c.depth>0 AND a.link_public AND (a.link_expires_at IS NULL OR a.link_expires_at > clock_timestamp()) AND a.deleted_at IS NULL ORDER BY c.depth LIMIT 1")
        .bind(id).fetch_optional(&mut **tx).await.map_err(db)?;
    Ok(LinkAccess {
        path,
        can_manage,
        enabled,
        effective: enabled || inherited_from.is_some(),
        inherited_from,
        expires_at,
    })
}

pub(super) fn db(error: sqlx::Error) -> AppError {
    repo_error(map_sql(error))
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub(crate) struct PublicEntry {
    pub id: Uuid,
    pub name: String,
    pub path: String,
    pub entry_type: String,
    pub content_type: Option<String>,
    pub size: Option<i64>,
}
#[derive(Serialize)]
pub(crate) struct PublicPage {
    pub items: Vec<PublicEntry>,
    pub next_cursor: Option<Uuid>,
}
#[derive(Serialize, sqlx::FromRow)]
pub(crate) struct LogEvent {
    pub id: Uuid,
    pub actor_type: String,
    pub actor_id: String,
    pub app_id: Option<String>,
    pub action: String,
    pub metadata: Value,
    #[serde(with = "time::serde::rfc3339")]
    pub occurred_at: OffsetDateTime,
}
#[derive(Serialize)]
pub(crate) struct LogPage {
    pub items: Vec<LogEvent>,
    pub next_cursor: Option<Uuid>,
}
