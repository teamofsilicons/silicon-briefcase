//! Concrete tenant-safe implementation of metadata application ports.

pub(super) mod common;
pub(super) mod filter;
pub(in crate::infrastructure::postgres) mod notifications;
pub(in crate::infrastructure::postgres) mod review;

use std::collections::HashMap;

use filter as filter_sql;

use async_trait::async_trait;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Postgres, QueryBuilder, Transaction};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    application::{
        context::ExecutionContext,
        service::{
            ActivityEvent, AuthorizableEntry, CreateFolderMutation, ENTRY_ACTIVITY_HISTORY_SIZE,
            EntryPreview, FileVersionView, FolderRead, GrantPermissionCommand, ListBinQuery,
            ListEntriesQuery, ListPermissionsQuery, ListVersionsQuery, MetadataRepository,
            MetadataRepositoryError, MutationMetadata, Page, RevokePermissionCommand,
            SearchCandidate, SearchQuery, UpdateEntryCommand,
        },
    },
    domain::{
        actor::{ActorRef, ApplicationId},
        entry::{EntryKind, EntryPath},
        filter::{FilterQuery, SortOrder},
        ids::{EntryId, GrantId, VersionId},
        notification::{NotificationInbox, NotificationKind},
        permission::{AccessRight, Capability, GrantedAccess, PermissionGrant},
        quota::{ActorStorageUsage, OrganizationUsage},
        version::{VersionNumber, VersionSource},
    },
};

use super::{EntryRow, PermissionGrantRow, PostgresRepository, drives, models::entry_columns};
use common::{
    IdempotencyClaim, OwnedAncestorPrincipal, Result, actor_kind, actor_ref, begin,
    boundary_columns, build_authorizable, build_authorizables, claim_idempotency,
    complete_idempotency, current_member, decode_access, encode_access, internal, load_entry,
    map_sql, permission_grant, push_owned_ancestor_access, record_change, resolve_tag_id,
    retention_deadline, rfc3339,
};

/// Loads the request drive's root folder with the caller's authorization.
async fn load_drive_root(
    transaction: &mut Transaction<'_, Postgres>,
    context: &ExecutionContext,
) -> Result<Option<AuthorizableEntry>> {
    let row = sqlx::query_as::<_, EntryRow>(concat!(
        "SELECT ",
        entry_columns!(),
        " FROM briefcase.entries AS entry \
          WHERE org_id = briefcase.current_org_id() \
            AND system_kind = 'drive_root' AND deleted_at IS NULL \
          FOR SHARE",
    ))
    .fetch_optional(&mut **transaction)
    .await
    .map_err(map_sql)?;
    match row {
        Some(row) => Ok(Some(build_authorizable(transaction, context, row).await?)),
        None => Ok(None),
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
struct UuidCursor {
    id: Uuid,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
struct NumberCursor {
    number: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
struct BinCursor {
    deleted_at: OffsetDateTime,
    id: Uuid,
}

/// Cursor for a chronological listing, which orders by last change.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
struct ChangeCursor {
    changed_at: OffsetDateTime,
    id: Uuid,
}

#[derive(sqlx::FromRow)]
struct FilteredEntryRow {
    #[sqlx(flatten)]
    entry: EntryRow,
    database_filter_matches: Vec<bool>,
}

#[derive(sqlx::FromRow)]
struct SubtreeRow {
    entry_id: Uuid,
    depth: i32,
}

/// Appends whether the caller may see `entry`: the drive's owner, its creator,
/// someone it or a folder above it is shared with, or the owner of a folder
/// above it.
fn push_visible(builder: &mut QueryBuilder<Postgres>, context: &ExecutionContext) {
    let authorization = context.authorization();
    let actor = authorization.actor();
    let creators = authorization.creator_ids();
    builder.push_bind(authorization.has_owner_rights());
    builder.push(" OR entry.owner_id = ANY(");
    builder.push_bind(creators.clone());
    builder.push(
        ") OR EXISTS ( \
             SELECT 1 FROM briefcase.entry_closure AS path \
               JOIN briefcase.effective_permission_grants AS access_grant \
                 ON access_grant.org_id = path.org_id \
                AND access_grant.entry_id = path.ancestor_id \
              WHERE path.org_id = entry.org_id \
                AND path.descendant_id = entry.entry_id \
                AND access_grant.principal_type = ",
    );
    builder.push_bind(actor_kind(actor.kind()));
    builder.push(" AND access_grant.principal_id = ");
    builder.push_bind(actor.id().as_str().to_owned());
    builder.push(
        " AND access_grant.revoked_at IS NULL \
                AND (path.depth = 0 OR access_grant.inherits_to_descendants) \
         ) OR ",
    );
    push_owned_ancestor_access(builder, OwnedAncestorPrincipal::Creators(&creators));
}

/// Appends the search's own conditions on `entry`, so a file that meets them
/// is never lost to closer matches that do not.
fn push_search_filter(
    builder: &mut QueryBuilder<Postgres>,
    context: &ExecutionContext,
    query: &SearchQuery,
) {
    let Some(expression) = &query.filter else {
        return;
    };
    let authorization = context.authorization();
    let creators = authorization.creator_ids();
    let caller = filter_sql::FilterCaller {
        kind: actor_kind(authorization.actor().kind()),
        id: authorization.actor().id().as_str(),
        creators: &creators,
        owner_rights: authorization.has_owner_rights(),
    };
    builder.push(" AND ");
    filter_sql::push_expression(builder, expression, caller);
}

/// A search without words: the entries that meet its conditions, last changed
/// first. The folders Briefcase itself keeps are not answers.
fn latest_entries(context: &ExecutionContext, query: &SearchQuery) -> QueryBuilder<Postgres> {
    let mut builder = QueryBuilder::new(
        "SELECT entry.entry_id, 0::real AS score, false AS filename_match, \
                0::bigint AS content_hits, NULL::text AS snippet \
           FROM briefcase.entries AS entry \
          WHERE entry.org_id = briefcase.current_org_id() AND entry.deleted_at IS NULL \
            AND entry.system_kind IS NULL AND (",
    );
    push_visible(&mut builder, context);
    builder.push(")");
    push_search_filter(&mut builder, context, query);
    builder.push(" ORDER BY entry.updated_at DESC, entry.entry_id DESC LIMIT ");
    builder.push_bind(i64::from(query.limit));
    builder
}

/// Files compared exactly with a search's meaning, of those nearest by sign.
const SEMANTIC_SHORTLIST: i64 = 200;

/// The entries that hold the search's words or come near their meaning, best first.
#[allow(clippy::too_many_lines)]
fn matching_entries(
    context: &ExecutionContext,
    query: &SearchQuery,
    embedding: Option<&[f32]>,
) -> QueryBuilder<Postgres> {
    let mut builder = QueryBuilder::<Postgres>::new(
        "WITH search_query AS ( \
             SELECT websearch_to_tsquery( \
                        'simple'::regconfig, briefcase.searchable_text(",
    );
    builder.push_bind(query.query.clone());
    builder.push(
        ")) AS value, \
                 ARRAY( \
                     SELECT term.lexeme \
                       FROM unnest(to_tsvector( \
                                'simple'::regconfig, briefcase.searchable_text(",
    );
    builder.push_bind(query.query.clone());
    builder.push(
        "))) AS term \
                 ) AS lexemes \
         ), semantic_query AS (SELECT value AS embedding, briefcase.sign_bits(value) AS signs FROM (SELECT ",
    );
    builder.push_bind(embedding.map(<[f32]>::to_vec));
    // Every file the caller may see is only compared by the signs of its embedding; the exact
    // score, the word counts and the snippet are worked out for the few that could be answers.
    builder.push(
        "::real[] AS value) AS given), \
         candidates AS MATERIALIZED ( \
         SELECT document.entry_id, \
                document.filename_search @@ search_query.value \
                    OR document.content_search @@ search_query.value AS has_words, \
                CASE WHEN length(document.embedding_signs) = length(semantic_query.signs) \
                     THEN bit_count(document.embedding_signs # semantic_query.signs) END AS distance \
           FROM briefcase.search_documents AS document \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = document.org_id AND entry.entry_id = document.entry_id \
           CROSS JOIN search_query \
           CROSS JOIN semantic_query \
          WHERE document.org_id = briefcase.current_org_id() AND entry.deleted_at IS NULL \
            AND (document.filename_search @@ search_query.value \
                 OR document.content_search @@ search_query.value \
                 OR length(document.embedding_signs) = length(semantic_query.signs)) \
            AND (",
    );
    push_visible(&mut builder, context);
    builder.push(")");
    push_search_filter(&mut builder, context, query);
    builder.push(
        "), shortlist AS ( \
             SELECT entry_id FROM candidates WHERE has_words \
              UNION (SELECT entry_id FROM candidates WHERE distance IS NOT NULL \
                      ORDER BY distance, entry_id LIMIT ",
    );
    builder.push_bind(SEMANTIC_SHORTLIST);
    builder.push(
        ")) \
         SELECT document.entry_id, \
                (2.0 * ts_rank(document.filename_search, search_query.value) \
                     + ts_rank(document.content_search, search_query.value) \
                     + COALESCE((SELECT SUM(pair.stored * pair.wanted) \
                                   FROM unnest(document.embedding, semantic_query.embedding) \
                                     AS pair(stored, wanted)), 0.0))::real AS score, \
                document.filename_search @@ search_query.value AS filename_match, \
                content.hits AS content_hits, \
                CASE WHEN document.content_search @@ search_query.value \
                     THEN ts_headline('simple'::regconfig, COALESCE(document.extracted_content, ''), \
                                      search_query.value, 'MaxFragments=2,MaxWords=24,MinWords=8') \
                     ELSE NULL END AS snippet \
           FROM shortlist \
           JOIN briefcase.search_documents AS document \
             ON document.org_id = briefcase.current_org_id() AND document.entry_id = shortlist.entry_id \
           CROSS JOIN search_query \
           CROSS JOIN semantic_query \
           CROSS JOIN LATERAL ( \
                SELECT COALESCE( \
                           SUM(COALESCE(array_length(word.positions, 1), 0)), \
                           0 \
                       )::bigint AS hits \
                  FROM unnest(document.content_search) AS word \
                 WHERE word.lexeme = ANY(search_query.lexemes) \
             ) AS content \
          ORDER BY filename_match DESC, content_hits DESC, score DESC, document.entry_id LIMIT ",
    );
    builder.push_bind(i64::from(query.limit));
    builder
}

async fn search_inner(
    repository: &PostgresRepository,
    context: &ExecutionContext,
    query: &SearchQuery,
    embedding: Option<&[f32]>,
) -> Result<Vec<SearchCandidate>> {
    #[derive(sqlx::FromRow)]
    struct SearchHit {
        entry_id: Uuid,
        score: f32,
        filename_match: bool,
        content_hits: i64,
        snippet: Option<String>,
    }

    let mut request = begin(repository, context).await?;
    let mut builder = if query.query.is_empty() {
        latest_entries(context, query)
    } else {
        matching_entries(context, query, embedding)
    };
    let rows = builder
        .build_query_as::<SearchHit>()
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
    let entries = sqlx::query_as::<_, EntryRow>(concat!(
        "SELECT ",
        entry_columns!(),
        " FROM briefcase.entries AS entry \
          WHERE org_id = briefcase.current_org_id() AND entry_id = ANY($1) AND deleted_at IS NULL",
    ))
    .bind(rows.iter().map(|row| row.entry_id).collect::<Vec<_>>())
    .fetch_all(&mut *request.transaction)
    .await
    .map_err(map_sql)?;
    let mut entries: HashMap<Uuid, AuthorizableEntry> =
        build_authorizables(&mut request.transaction, context, entries)
            .await?
            .into_iter()
            .map(|entry| (entry.entry.id.as_uuid(), entry))
            .collect();
    let mut results = Vec::with_capacity(rows.len());
    for row in rows {
        // Deleted since the search a moment ago.
        let Some(entry) = entries.remove(&row.entry_id) else {
            continue;
        };
        results.push(SearchCandidate {
            entry,
            score: f64::from(row.score),
            filename_match: row.filename_match,
            content_hits: u32::try_from(row.content_hits).map_err(internal_data)?,
            snippets: row.snippet.into_iter().collect(),
        });
    }
    request.transaction.commit().await.map_err(map_sql)?;
    Ok(results)
}

struct Listing<'a> {
    request: common::RequestTransaction<'a>,
    context: &'a ExecutionContext,
}

#[async_trait]
impl FolderRead for Listing<'_> {
    async fn parent(&mut self, id: EntryId) -> Result<Option<AuthorizableEntry>> {
        load_entry(
            &mut self.request.transaction,
            self.context,
            id,
            false,
            false,
        )
        .await
    }

    async fn finish(mut self: Box<Self>, seen: &[EntryId]) -> Result<()> {
        if !seen.is_empty() {
            record_reads(&mut self.request, seen).await?;
        }
        self.request.transaction.commit().await.map_err(map_sql)
    }

    async fn page(&mut self, query: &ListEntriesQuery) -> Result<Page<AuthorizableEntry>> {
        let request = &mut self.request;
        let context = self.context;
        let filter = query.filter.as_ref();
        let scan = filter.map_or(SortOrder::Newest, FilterQuery::scan_order);
        let cursor = decode_optional::<ChangeCursor>(query.page.cursor.as_deref())?;
        let page_size = query.page.limit;
        let actor = context.authorization().actor();
        let creators = context.authorization().creator_ids();
        let caller = filter_sql::FilterCaller {
            kind: actor_kind(actor.kind()),
            id: actor.id().as_str(),
            creators: &creators,
            owner_rights: context.authorization().has_owner_rights(),
        };
        let mut builder = QueryBuilder::<Postgres>::new(concat!("SELECT ", entry_columns!()));
        let policy_expression = filter
            .and_then(|filter| filter.expression.as_ref())
            .filter(|expression| expression.requires_policy_evaluation());
        builder.push(", ");
        if let Some(expression) = policy_expression {
            filter_sql::push_database_predicate_matches(&mut builder, expression, caller);
        } else {
            builder.push("ARRAY[]::boolean[]");
        }
        builder.push(" AS database_filter_matches");
        builder.push(
            " FROM briefcase.entries AS entry \
              WHERE entry.org_id = briefcase.current_org_id() \
                AND entry.deleted_at IS NULL",
        );
        // Without a filter the listing browses one level: the top of the
        // drive, or a folder. With one, an unspecified parent widens the scan
        // to the whole drive so a `location:` predicate can reach anywhere the
        // caller may look.
        if let Some(parent_id) = query.parent_id {
            builder.push(" AND entry.parent_id = ");
            builder.push_bind(parent_id.as_uuid());
        } else if filter.is_none() {
            builder.push(
                " AND entry.parent_id = ( \
                     SELECT root.entry_id FROM briefcase.entries AS root \
                      WHERE root.org_id = briefcase.current_org_id() \
                        AND root.system_kind = 'drive_root' AND root.deleted_at IS NULL)",
            );
        } else {
            builder.push(" AND entry.system_kind IS DISTINCT FROM 'drive_root'");
        }
        if let Some(cursor) = cursor {
            builder.push(" AND (entry.updated_at, entry.entry_id) ");
            builder.push(match scan {
                SortOrder::Newest => "< (",
                SortOrder::Oldest => "> (",
            });
            builder.push_bind(cursor.changed_at);
            builder.push(", ");
            builder.push_bind(cursor.id);
            builder.push(")");
        }
        if let Some(expression) = filter
            .and_then(|filter| filter.expression.as_ref())
            .filter(|expression| !expression.requires_policy_evaluation())
        {
            builder.push(" AND ");
            filter_sql::push_expression(&mut builder, expression, caller);
        }
        builder.push(match scan {
            SortOrder::Newest => " ORDER BY entry.updated_at DESC, entry.entry_id DESC LIMIT ",
            SortOrder::Oldest => " ORDER BY entry.updated_at ASC, entry.entry_id ASC LIMIT ",
        });
        builder.push_bind(i64::from(page_size) + 1);

        let rows = builder
            .build_query_as::<FilteredEntryRow>()
            .fetch_all(&mut *request.transaction)
            .await
            .map_err(map_sql)?;
        let has_more = rows.len() > usize::from(page_size);
        let (rows, matches): (Vec<_>, Vec<_>) = rows
            .into_iter()
            .take(usize::from(page_size))
            .map(|row| (row.entry, row.database_filter_matches))
            .unzip();
        let mut items = build_authorizables(&mut request.transaction, context, rows).await?;
        for (entry, matches) in items.iter_mut().zip(matches) {
            entry.database_filter_matches = matches;
        }
        let next_cursor = if has_more {
            items
                .last()
                .map(|entry| {
                    encode_cursor(&ChangeCursor {
                        changed_at: entry.entry.updated_at,
                        id: entry.entry.id.as_uuid(),
                    })
                })
                .transpose()?
        } else {
            None
        };

        Ok(Page { items, next_cursor })
    }
}

async fn record_reads(
    request: &mut common::RequestTransaction<'_>,
    entry_ids: &[EntryId],
) -> Result<()> {
    let ids: Vec<Uuid> = entry_ids.iter().map(|id| id.as_uuid()).collect();
    let audit_ids: Vec<Uuid> = ids.iter().map(|_| Uuid::now_v7()).collect();
    sqlx::query(
            "INSERT INTO briefcase.audit_events ( \
                    org_id, audit_id, entry_id, actor_type, actor_id, origin_app_id, \
                    action, request_id, metadata) \
             SELECT $1, seen.audit_id, seen.entry_id, $2, $3, $4, 'entry.metadata_read.v1', $5, '{}' \
               FROM unnest($6::uuid[], $7::uuid[]) AS seen(audit_id, entry_id)",
        )
        .bind(request.context.org_id())
        .bind(request.context.actor_type())
        .bind(request.context.actor_id())
        .bind(request.context.origin_app_id())
        .bind(request.context.request_id())
        .bind(&audit_ids)
        .bind(&ids)
        .execute(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
    Ok(())
}

#[allow(clippy::too_many_lines)]
#[async_trait]
impl MetadataRepository for PostgresRepository {
    async fn find_active_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<AuthorizableEntry>> {
        let mut request = begin(self, context).await?;
        let entry = load_entry(&mut request.transaction, context, entry_id, false, false).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(entry)
    }

    async fn find_drive_root(
        &self,
        context: &ExecutionContext,
    ) -> Result<Option<AuthorizableEntry>> {
        let mut request = begin(self, context).await?;
        let entry = load_drive_root(&mut request.transaction, context).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(entry)
    }

    async fn find_active_entry_by_path(
        &self,
        context: &ExecutionContext,
        path: &EntryPath,
    ) -> Result<Option<AuthorizableEntry>> {
        let mut request = begin(self, context).await?;
        let row = sqlx::query_as::<_, EntryRow>(concat!(
            "SELECT ",
            entry_columns!(),
            " FROM briefcase.entries AS entry \
              WHERE org_id = briefcase.current_org_id() \
                AND path = briefcase.resolve_identifier_path($1) AND deleted_at IS NULL",
        ))
        .bind(path.as_str())
        .fetch_optional(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let entry = match row {
            Some(row) => Some(build_authorizable(&mut request.transaction, context, row).await?),
            None => None,
        };
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(entry)
    }

    async fn find_active_entries(
        &self,
        context: &ExecutionContext,
        entry_ids: &[EntryId],
        paths: &[EntryPath],
    ) -> Result<Vec<AuthorizableEntry>> {
        if entry_ids.is_empty() && paths.is_empty() {
            return Ok(Vec::new());
        }
        let identifiers: Vec<Uuid> = entry_ids.iter().map(|id| id.as_uuid()).collect();
        let paths: Vec<&str> = paths.iter().map(EntryPath::as_str).collect();
        let mut request = begin(self, context).await?;
        let rows = sqlx::query_as::<_, EntryRow>(concat!(
            "SELECT ",
            entry_columns!(),
            " FROM briefcase.entries AS entry \
              WHERE org_id = briefcase.current_org_id() \
                AND deleted_at IS NULL \
                AND (entry_id = ANY($1) OR path = ANY(ARRAY(SELECT briefcase.resolve_identifier_path(value) FROM unnest($2::text[]) value))) \
              ORDER BY path COLLATE \"C\"",
        ))
        .bind(&identifiers)
        .bind(&paths)
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let entries = build_authorizables(&mut request.transaction, context, rows).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(entries)
    }

    async fn folder_read<'a>(
        &'a self,
        context: &'a ExecutionContext,
    ) -> Result<Box<dyn FolderRead + 'a>> {
        Ok(Box::new(Listing {
            request: begin(self, context).await?,
            context,
        }))
    }

    async fn list_active_children(
        &self,
        context: &ExecutionContext,
        query: &ListEntriesQuery,
    ) -> Result<Page<AuthorizableEntry>> {
        let mut read = self.folder_read(context).await?;
        let page = read.page(query).await?;
        read.finish(&[]).await?;
        Ok(page)
    }

    async fn create_folder(
        &self,
        context: &ExecutionContext,
        mutation: &CreateFolderMutation,
        metadata: &MutationMetadata,
        required_parent_capability: Option<Capability>,
    ) -> Result<AuthorizableEntry> {
        const OPERATION: &str = "create_folder";
        let parent_id = mutation
            .command
            .parent_id
            .ok_or(MetadataRepositoryError::Conflict)?;
        let mut request = begin(self, context).await?;
        review::lock_recipients(&mut request.transaction, context).await?;
        let entry_id = match claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(mutation.entry_id.as_uuid()),
        )
        .await?
        {
            IdempotencyClaim::Replay(Some(resource_id)) => {
                let id = EntryId::from_uuid(resource_id).map_err(internal_data)?;
                let entry = load_entry(&mut request.transaction, context, id, false, false)
                    .await?
                    .ok_or(MetadataRepositoryError::Conflict)?;
                request.transaction.commit().await.map_err(map_sql)?;
                return Ok(entry);
            }
            IdempotencyClaim::Replay(None) | IdempotencyClaim::Acquired(None) => {
                return Err(MetadataRepositoryError::Conflict);
            }
            IdempotencyClaim::Acquired(Some(resource_id)) => {
                EntryId::from_uuid(resource_id).map_err(internal_data)?
            }
        };

        let actor = context.authorization().actor();
        if &mutation.owner != actor {
            return Err(MetadataRepositoryError::Conflict);
        }
        let parent = load_entry(&mut request.transaction, context, parent_id, false, true)
            .await?
            .ok_or(MetadataRepositoryError::NotFound)?;
        if parent.entry.kind != EntryKind::Folder || parent.entry.boundary != mutation.boundary {
            return Err(MetadataRepositoryError::Conflict);
        }
        let capability = required_parent_capability.ok_or(MetadataRepositoryError::Conflict)?;
        require_capability(&parent, context, capability)?;

        let (root_type, tag_name) = boundary_columns(&mutation.boundary);
        let tag_id = resolve_tag_id(&mut request.transaction, tag_name).await?;
        sqlx::query(
            "INSERT INTO briefcase.entries ( \
                    org_id, entry_id, parent_id, entry_type, name, root_type, tag_id, \
                    owner_type, owner_id, origin_app_id, created_by_type, created_by_id, \
                    updated_by_type, updated_by_id \
             ) VALUES (briefcase.current_org_id(), $1, $2, 'folder', $3, $4, $5, \
                       $6, $7, $8, $6, $7, $6, $7)",
        )
        .bind(entry_id.as_uuid())
        .bind(parent_id.as_uuid())
        .bind(mutation.command.name.as_str())
        .bind(root_type)
        .bind(tag_id.as_deref())
        .bind(actor_kind(actor.kind()))
        .bind(actor.id().as_str())
        .bind(
            mutation
                .origin_application_id
                .as_ref()
                .map(crate::domain::actor::ApplicationId::as_str),
        )
        .execute(&mut *request.transaction)
        .await
        .map_err(map_sql)?;

        let mut delivered = Vec::new();
        for invitee in &mutation.command.invitees {
            if !current_member(&mut request.transaction, &invitee.principal).await? {
                return Err(MetadataRepositoryError::Conflict);
            }
            let grant_id = Uuid::now_v7();
            let offer = GrantPermissionCommand {
                entry_id,
                principal: invitee.principal.clone(),
                access: invitee.access,
                inherits_to_descendants: invitee.inherits_to_descendants,
                lifetime: None,
            };
            if review::stage(&mut request, context, &offer, grant_id)
                .await?
                .is_some()
            {
                continue;
            }
            delivered.push(invitee);
            sqlx::query(
                "INSERT INTO briefcase.permission_grants ( \
                        org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                        inherits_to_descendants, granted_by_type, granted_by_id \
                 ) VALUES (briefcase.current_org_id(), $1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(entry_id.as_uuid())
            .bind(grant_id)
            .bind(actor_kind(invitee.principal.kind()))
            .bind(invitee.principal.id().as_str())
            .bind(encode_access(invitee.access))
            .bind(invitee.inherits_to_descendants)
            .bind(actor_kind(actor.kind()))
            .bind(actor.id().as_str())
            .execute(&mut *request.transaction)
            .await
            .map_err(map_sql)?;
            record_change(
                &mut request.transaction, &request.context, Some(entry_id.as_uuid()),
                "permission.granted.v1",
                json!({"grant_id": grant_id, "principal": invitee.principal,
                    "access": access_rights(invitee.access), "inherit": invitee.inherits_to_descendants}),
            ).await?;
        }
        record_change(
            &mut request.transaction,
            &request.context,
            Some(entry_id.as_uuid()),
            "entry.folder_created.v1",
            json!({"parent_id": mutation.command.parent_id.map(|id| id.to_string())}),
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(entry_id.as_uuid()),
        )
        .await?;
        let created = load_entry(&mut request.transaction, context, entry_id, false, false)
            .await?
            .ok_or_else(|| internal("created folder disappeared"))?;
        // Invitees learn about the folder from their inbox, in the same
        // transaction that gave them access to it.
        let subject = notifications::snapshot(&created.entry);
        for invitee in delivered {
            notifications::insert(
                &mut request.transaction,
                &notifications::NewNotification {
                    recipient: &invitee.principal,
                    kind: NotificationKind::AccessGranted,
                    actor: Some(actor),
                    subject: Some(&subject),
                    access: Some(invitee.access),
                    access_request_id: None,
                    decision: None,
                },
            )
            .await?;
        }
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(created)
    }

    async fn update_entry(
        &self,
        context: &ExecutionContext,
        command: &UpdateEntryCommand,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<AuthorizableEntry> {
        const OPERATION: &str = "update_entry";
        let mut request = begin(self, context).await?;
        let current = load_entry(
            &mut request.transaction,
            context,
            command.entry_id,
            false,
            true,
        )
        .await?
        .ok_or(MetadataRepositoryError::NotFound)?;
        require_capability(&current, context, required_capability)?;
        if current.system_kind.is_some() {
            return Err(MetadataRepositoryError::Conflict);
        }
        // Recompute under the source row lock: a concurrent move can turn a
        // previously same-parent rename into a real move requiring destination
        // and subtree authority. Keep the original command/idempotency binding.
        let destination_parent_id = command
            .parent_id
            .filter(|parent_id| Some(*parent_id) != current.entry.parent_id);
        if let Some(parent_id) = destination_parent_id {
            let parent = load_entry(&mut request.transaction, context, parent_id, false, true)
                .await?
                .ok_or(MetadataRepositoryError::NotFound)?;
            if parent.entry.kind != EntryKind::Folder
                || parent.entry.boundary != current.entry.boundary
            {
                return Err(MetadataRepositoryError::Conflict);
            }
            require_capability(&parent, context, Capability::CreateChild)?;
        }
        if destination_parent_id.is_some() && current.entry.kind == EntryKind::Folder {
            lock_and_require_subtree_capability(
                &mut request.transaction,
                context,
                command.entry_id,
                Capability::UpdateMetadata,
            )
            .await?;
        }
        if let IdempotencyClaim::Replay(_) = claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(command.entry_id.as_uuid()),
        )
        .await?
        {
            request.transaction.commit().await.map_err(map_sql)?;
            return Ok(current);
        }
        let actor = context.authorization().actor();
        sqlx::query(
            "UPDATE briefcase.entries \
                SET name = COALESCE($2, name), parent_id = COALESCE($3, parent_id), \
                    updated_by_type = $4, updated_by_id = $5 \
              WHERE org_id = briefcase.current_org_id() AND entry_id = $1 AND deleted_at IS NULL",
        )
        .bind(command.entry_id.as_uuid())
        .bind(
            command
                .name
                .as_ref()
                .map(crate::domain::entry::EntryName::as_str),
        )
        .bind(command.parent_id.map(EntryId::as_uuid))
        .bind(actor_kind(actor.kind()))
        .bind(actor.id().as_str())
        .execute(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        record_change(
            &mut request.transaction,
            &request.context,
            Some(command.entry_id.as_uuid()),
            "entry.metadata_updated.v1",
            json!({
                "renamed": command.name.is_some(),
                "moved": destination_parent_id.is_some(),
                "old_parent_id": current.entry.parent_id.map(EntryId::as_uuid),
                "new_parent_id": destination_parent_id.map(EntryId::as_uuid),
                "previous_path": current.entry.path.as_str(),
            }),
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(command.entry_id.as_uuid()),
        )
        .await?;
        let updated = load_entry(
            &mut request.transaction,
            context,
            command.entry_id,
            false,
            false,
        )
        .await?
        .ok_or_else(|| internal("updated entry disappeared"))?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(updated)
    }

    async fn soft_delete_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<()> {
        const OPERATION: &str = "soft_delete_entry";
        let mut request = begin(self, context).await?;
        let entry = load_entry(
            &mut request.transaction,
            context,
            entry_id,
            metadata.idempotency_key.is_some(),
            true,
        )
        .await?
        .ok_or(MetadataRepositoryError::NotFound)?;
        require_capability(&entry, context, required_capability)?;
        if entry.system_kind.is_some() {
            return Err(MetadataRepositoryError::Conflict);
        }
        lock_and_require_subtree_capability(
            &mut request.transaction,
            context,
            entry_id,
            Capability::Delete,
        )
        .await?;
        if entry.entry.deleted_at.is_some() {
            // The service uses find_bin_entry for this fallback; enforce the
            // same retained deletion-batch-root boundary under the row lock
            // so direct repository calls cannot replay hidden child entries.
            let recoverable_root = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS ( \
                     SELECT 1 FROM briefcase.entries AS entry \
                      WHERE entry.org_id = briefcase.current_org_id() AND entry.entry_id = $1 \
                        AND entry.deleted_at IS NOT NULL AND entry.purge_after > clock_timestamp() \
                        AND NOT EXISTS ( \
                            SELECT 1 FROM briefcase.entries AS parent \
                             WHERE parent.org_id = entry.org_id AND parent.entry_id = entry.parent_id \
                               AND parent.deletion_batch_id = entry.deletion_batch_id \
                        ) \
                 )",
            )
            .bind(entry_id.as_uuid())
            .fetch_one(&mut *request.transaction)
            .await
            .map_err(map_sql)?;
            // A deleted self-destructing file skips the bin, so it is never a
            // recoverable root; only an exact replay of its own delete succeeds.
            if !recoverable_root && entry.entry.self_destruct_at.is_none() {
                return Err(MetadataRepositoryError::NotFound);
            }
            if let IdempotencyClaim::Replay(Some(replayed_id)) = claim_idempotency(
                &mut request.transaction,
                &request.context,
                OPERATION,
                metadata,
                Some(entry_id.as_uuid()),
            )
            .await?
                && replayed_id == entry_id.as_uuid()
            {
                request.transaction.commit().await.map_err(map_sql)?;
                return Ok(());
            }
            return Err(MetadataRepositoryError::NotFound);
        }
        match claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(entry_id.as_uuid()),
        )
        .await?
        {
            IdempotencyClaim::Acquired(Some(claimed_id)) if claimed_id == entry_id.as_uuid() => {}
            // A successful earlier delete may have been restored. Reusing
            // that logical operation cannot delete the active entry again.
            _ => return Err(MetadataRepositoryError::Conflict),
        }
        let batch_id = Uuid::now_v7();
        // Self-destructing files never go to the bin, even when deleted by
        // hand or inside a deleted folder. They form their own batch, purged
        // at once, so restoring the folder cannot bring them back and the
        // folder's 45 days never hold their storage.
        let permanent_batch_id = Uuid::now_v7();
        let deleted_at = OffsetDateTime::now_utc();
        let purge_after = retention_deadline();
        let actor = context.authorization().actor();
        let permanently_deleted = sqlx::query_scalar::<_, i64>(
            "WITH deleted AS ( \
                 UPDATE briefcase.entries AS entry \
                    SET deletion_batch_id = CASE WHEN entry.self_destruct_at IS NULL THEN $2 ELSE $7 END, \
                        deleted_at = $3, \
                        purge_after = CASE WHEN entry.self_destruct_at IS NULL THEN $4 ELSE $3 END, \
                        updated_by_type = $5, updated_by_id = $6 \
                  WHERE entry.org_id = briefcase.current_org_id() \
                    AND entry.deleted_at IS NULL \
                    AND EXISTS ( \
                        SELECT 1 FROM briefcase.entry_closure AS subtree \
                         WHERE subtree.org_id = entry.org_id \
                           AND subtree.ancestor_id = $1 \
                           AND subtree.descendant_id = entry.entry_id \
                    ) \
                 RETURNING entry.self_destruct_at \
             ) SELECT count(*) FILTER (WHERE self_destruct_at IS NOT NULL) FROM deleted",
        )
        .bind(entry_id.as_uuid())
        .bind(batch_id)
        .bind(deleted_at)
        .bind(purge_after)
        .bind(actor_kind(actor.kind()))
        .bind(actor.id().as_str())
        .bind(permanent_batch_id)
        .fetch_one(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let permanent = entry.entry.self_destruct_at.is_some();
        record_change(
            &mut request.transaction,
            &request.context,
            Some(entry_id.as_uuid()),
            if permanent {
                "entry.self_destruct_deleted.v1"
            } else {
                "entry.subtree_deleted.v1"
            },
            if permanent {
                json!({"deletion_batch_id": permanent_batch_id, "permanent": true})
            } else {
                json!({"deletion_batch_id": batch_id, "purge_after": purge_after,
                       "self_destructing_files_deleted_permanently": permanently_deleted})
            },
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(entry_id.as_uuid()),
        )
        .await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(())
    }

    async fn list_permission_grants(
        &self,
        context: &ExecutionContext,
        query: &ListPermissionsQuery,
    ) -> Result<Page<PermissionGrant>> {
        let cursor = decode_optional::<UuidCursor>(query.page.cursor.as_deref())?;
        let after = cursor.map_or(Uuid::nil(), |value| value.id);
        let mut request = begin(self, context).await?;
        let rows = sqlx::query_as::<_, PermissionGrantRow>(
            "SELECT org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                    inherits_to_descendants, granted_by_type, granted_by_id, revoked_at, \
                    revoked_by_type, revoked_by_id, created_at, expires_at \
               FROM briefcase.permission_grants \
              WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
                AND revoked_at IS NULL AND grant_id > $2 \
                AND (expires_at IS NULL OR expires_at > clock_timestamp()) \
              ORDER BY grant_id LIMIT $3",
        )
        .bind(query.entry_id.as_uuid())
        .bind(after)
        .bind(i64::from(query.page.limit) + 1)
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let has_more = rows.len() > usize::from(query.page.limit);
        let mut items = rows
            .into_iter()
            .take(usize::from(query.page.limit))
            .map(|row| permission_grant(&row, context))
            .collect::<Result<Vec<_>>>()?;
        let next_cursor = if has_more {
            items
                .last()
                .map(|grant| {
                    encode_cursor(&UuidCursor {
                        id: grant.id().as_uuid(),
                    })
                })
                .transpose()?
        } else {
            None
        };
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(Page {
            items: std::mem::take(&mut items),
            next_cursor,
        })
    }

    async fn grant_permission(
        &self,
        context: &ExecutionContext,
        command: &GrantPermissionCommand,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<PermissionGrant> {
        const OPERATION: &str = "grant_permission";
        let mut request = begin(self, context).await?;
        review::lock_recipients(&mut request.transaction, context).await?;
        let entry = load_entry(
            &mut request.transaction,
            context,
            command.entry_id,
            false,
            true,
        )
        .await?
        .ok_or(MetadataRepositoryError::NotFound)?;
        require_capability(&entry, context, required_capability)?;
        if entry.system_kind.is_some()
            || !current_member(&mut request.transaction, &command.principal).await?
        {
            return Err(MetadataRepositoryError::Conflict);
        }
        let proposed_grant_id = GrantId::new();
        let grant_id = match claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(proposed_grant_id.as_uuid()),
        )
        .await?
        {
            IdempotencyClaim::Replay(Some(id)) => {
                let grant =
                    if let Some(row) = find_grant(&mut request.transaction, id, false).await? {
                        permission_grant(&row, context)?
                    } else {
                        let row = review::find(&mut request.transaction, id)
                            .await?
                            .ok_or(MetadataRepositoryError::Conflict)?;
                        permission_grant(&row, context)?.awaiting_review()
                    };
                request.transaction.commit().await.map_err(map_sql)?;
                return Ok(grant);
            }
            IdempotencyClaim::Acquired(Some(id)) => {
                GrantId::from_uuid(id).map_err(internal_data)?
            }
            IdempotencyClaim::Replay(None) | IdempotencyClaim::Acquired(None) => {
                return Err(MetadataRepositoryError::Conflict);
            }
        };
        if let Some(row) = review::stage(&mut request, context, command, grant_id.as_uuid()).await?
        {
            complete_idempotency(
                &mut request.transaction,
                &request.context,
                OPERATION,
                metadata,
                Some(row.grant_id),
            )
            .await?;
            let offer = permission_grant(&row, context)?.awaiting_review();
            request.transaction.commit().await.map_err(map_sql)?;
            return Ok(offer);
        }
        let actor = context.authorization().actor();
        let row = if let Some(lifetime) = command.lifetime {
            // An expiring share never amends a permanent grant: it is its own row,
            // so its expiry removes only the access it conveyed.
            sqlx::query_as::<_, PermissionGrantRow>(
                "INSERT INTO briefcase.permission_grants ( \
                        org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                        inherits_to_descendants, granted_by_type, granted_by_id, expires_at \
                 ) VALUES (briefcase.current_org_id(), $1, $2, $3, $4, $5, $6, $7, $8, \
                           clock_timestamp() + make_interval(mins => $9)) \
                 RETURNING org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                           inherits_to_descendants, granted_by_type, granted_by_id, revoked_at, \
                           revoked_by_type, revoked_by_id, created_at, expires_at",
            )
            .bind(command.entry_id.as_uuid())
            .bind(grant_id.as_uuid())
            .bind(actor_kind(command.principal.kind()))
            .bind(command.principal.id().as_str())
            .bind(encode_access(command.access))
            .bind(command.inherits_to_descendants)
            .bind(actor_kind(actor.kind()))
            .bind(actor.id().as_str())
            .bind(lifetime.as_i32())
            .fetch_one(&mut *request.transaction)
            .await
            .map_err(map_sql)?
        } else {
            sqlx::query_as::<_, PermissionGrantRow>(
                // Granting a principal who already holds a grant amends it rather
                // than colliding with it: the contract has no operation that edits
                // a grant, so the alternative would be revoking access and issuing
                // it again, which briefly removes the access being widened and
                // tells the recipient their access was revoked.
                "INSERT INTO briefcase.permission_grants ( \
                        org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                        inherits_to_descendants, granted_by_type, granted_by_id \
                 ) VALUES (briefcase.current_org_id(), $1, $2, $3, $4, $5, $6, $7, $8) \
                 ON CONFLICT (org_id, entry_id, principal_type, principal_id) \
                      WHERE revoked_at IS NULL AND expires_at IS NULL \
                 DO UPDATE SET access_mask = EXCLUDED.access_mask, \
                               inherits_to_descendants = EXCLUDED.inherits_to_descendants, \
                               granted_by_type = EXCLUDED.granted_by_type, \
                               granted_by_id = EXCLUDED.granted_by_id \
                 RETURNING org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                           inherits_to_descendants, granted_by_type, granted_by_id, revoked_at, \
                           revoked_by_type, revoked_by_id, created_at, expires_at",
            )
            .bind(command.entry_id.as_uuid())
            .bind(grant_id.as_uuid())
            .bind(actor_kind(command.principal.kind()))
            .bind(command.principal.id().as_str())
            .bind(encode_access(command.access))
            .bind(command.inherits_to_descendants)
            .bind(actor_kind(actor.kind()))
            .bind(actor.id().as_str())
            .fetch_one(&mut *request.transaction)
            .await
            .map_err(map_sql)?
        };
        if command.lifetime.is_none() {
            // A newer permanent grant supersedes outstanding proposed amendments.
            sqlx::query(
                "DELETE FROM briefcase.share_reviews WHERE org_id=briefcase.current_org_id()
                         AND entry_id=$1 AND principal_id=$2 AND expires_at IS NULL",
            )
            .bind(command.entry_id.as_uuid())
            .bind(command.principal.id().as_str())
            .execute(&mut *request.transaction)
            .await
            .map_err(map_sql)?;
        }
        record_change(
            &mut request.transaction,
            &request.context,
            Some(command.entry_id.as_uuid()),
            if row.expires_at.is_some() {
                "permission.expiring_share_granted.v1"
            } else {
                "permission.granted.v1"
            },
            json!({"grant_id": row.grant_id, "principal":command.principal, "access": access_rights(command.access),"inherit":command.inherits_to_descendants,"expires_at":row.expires_at.map(rfc3339)}),
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(row.grant_id),
        )
        .await?;
        notifications::insert(
            &mut request.transaction,
            &notifications::NewNotification {
                recipient: &command.principal,
                kind: NotificationKind::AccessGranted,
                actor: Some(actor),
                subject: Some(&notifications::snapshot(&entry.entry)),
                access: Some(command.access),
                access_request_id: None,
                decision: None,
            },
        )
        .await?;
        let grant = permission_grant(&row, context)?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(grant)
    }

    async fn revoke_permission(
        &self,
        context: &ExecutionContext,
        command: RevokePermissionCommand,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<()> {
        const OPERATION: &str = "revoke_permission";
        let mut request = begin(self, context).await?;
        let entry = load_entry(
            &mut request.transaction,
            context,
            command.entry_id,
            false,
            true,
        )
        .await?
        .ok_or(MetadataRepositoryError::NotFound)?;
        require_capability(&entry, context, required_capability)?;
        if entry.system_kind.is_some() {
            return Err(MetadataRepositoryError::Conflict);
        }
        let withdrawn = sqlx::query("DELETE FROM briefcase.share_reviews WHERE org_id=briefcase.current_org_id() AND entry_id=$1 AND grant_id=$2")
            .bind(command.entry_id.as_uuid()).bind(command.grant_id.as_uuid())
            .execute(&mut *request.transaction).await.map_err(map_sql)?.rows_affected();
        if withdrawn != 0 {
            request.transaction.commit().await.map_err(map_sql)?;
            return Ok(());
        }
        let row = sqlx::query_as::<_, PermissionGrantRow>(
            "SELECT org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                    inherits_to_descendants, granted_by_type, granted_by_id, revoked_at, \
                    revoked_by_type, revoked_by_id, created_at, expires_at \
               FROM briefcase.permission_grants \
              WHERE org_id = briefcase.current_org_id() AND entry_id = $1 AND grant_id = $2 \
              FOR UPDATE",
        )
        .bind(command.entry_id.as_uuid())
        .bind(command.grant_id.as_uuid())
        .fetch_optional(&mut *request.transaction)
        .await
        .map_err(map_sql)?
        .ok_or(MetadataRepositoryError::NotFound)?;
        if let IdempotencyClaim::Replay(_) = claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(command.grant_id.as_uuid()),
        )
        .await?
        {
            request.transaction.commit().await.map_err(map_sql)?;
            return Ok(());
        }
        if row.revoked_at.is_some() {
            return Err(MetadataRepositoryError::Conflict);
        }
        // An expired expiring share is already gone; there is nothing to revoke.
        if row
            .expires_at
            .is_some_and(|expires_at| expires_at <= OffsetDateTime::now_utc())
        {
            return Err(MetadataRepositoryError::NotFound);
        }
        let actor = context.authorization().actor();
        sqlx::query(
            "UPDATE briefcase.permission_grants \
                SET revoked_at = clock_timestamp(), revoked_by_type = $3, revoked_by_id = $4 \
              WHERE org_id = briefcase.current_org_id() AND entry_id = $1 AND grant_id = $2 \
                AND revoked_at IS NULL",
        )
        .bind(command.entry_id.as_uuid())
        .bind(command.grant_id.as_uuid())
        .bind(actor_kind(actor.kind()))
        .bind(actor.id().as_str())
        .execute(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        if row.expires_at.is_none() {
            sqlx::query(
                "DELETE FROM briefcase.share_reviews WHERE org_id=briefcase.current_org_id()
                         AND entry_id=$1 AND principal_id=$2 AND expires_at IS NULL",
            )
            .bind(command.entry_id.as_uuid())
            .bind(&row.principal_id)
            .execute(&mut *request.transaction)
            .await
            .map_err(map_sql)?;
        }
        record_change(
            &mut request.transaction,
            &request.context,
            Some(command.entry_id.as_uuid()),
            if row.expires_at.is_some() {
                "permission.expiring_share_revoked.v1"
            } else {
                "permission.revoked.v1"
            },
            json!({"grant_id": command.grant_id}),
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(command.grant_id.as_uuid()),
        )
        .await?;
        // An expiring share ends without a notification, whether it expires or is
        // ended early; the entry's log records it either way.
        if row.expires_at.is_some() {
            request.transaction.commit().await.map_err(map_sql)?;
            return Ok(());
        }
        let principal = actor_ref(&row.principal_type, &row.principal_id)?;
        notifications::insert(
            &mut request.transaction,
            &notifications::NewNotification {
                recipient: &principal,
                kind: NotificationKind::AccessRevoked,
                actor: Some(actor),
                subject: Some(&notifications::snapshot(&entry.entry)),
                access: Some(decode_access(row.access_mask)?),
                access_request_id: None,
                decision: None,
            },
        )
        .await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(())
    }

    async fn search(
        &self,
        context: &ExecutionContext,
        query: &SearchQuery,
    ) -> Result<Vec<SearchCandidate>> {
        search_inner(self, context, query, None).await
    }

    async fn search_with_embedding(
        &self,
        context: &ExecutionContext,
        query: &SearchQuery,
        embedding: Option<&[f32]>,
    ) -> Result<Vec<SearchCandidate>> {
        search_inner(self, context, query, embedding).await
    }

    async fn list_file_versions(
        &self,
        context: &ExecutionContext,
        query: &ListVersionsQuery,
    ) -> Result<Page<FileVersionView>> {
        #[derive(sqlx::FromRow)]
        struct VersionRow {
            content_sha256: Option<String>,
            version_id: Uuid,
            version_number: i64,
            source: String,
            restored_from_version_id: Option<Uuid>,
            size_bytes: i64,
            created_by_type: String,
            created_by_id: String,
            created_at: OffsetDateTime,
        }

        let cursor = decode_optional::<NumberCursor>(query.page.cursor.as_deref())?;
        let before = cursor.map_or(i64::MAX, |value| value.number);
        let mut request = begin(self, context).await?;
        let rows = sqlx::query_as::<_, VersionRow>(
            "SELECT content_sha256, version_id, version_number, source, restored_from_version_id, size_bytes, \
                    created_by_type, created_by_id, created_at \
               FROM briefcase.entry_versions \
              WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
                AND version_number < $2 \
              ORDER BY version_number DESC LIMIT $3",
        )
        .bind(query.entry_id.as_uuid())
        .bind(before)
        .bind(i64::from(query.page.limit) + 1)
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let has_more = rows.len() > usize::from(query.page.limit);
        let mut items = Vec::with_capacity(usize::from(query.page.limit));
        for row in rows.into_iter().take(usize::from(query.page.limit)) {
            let source = match row.source.as_str() {
                "upload" if row.version_number == 1 => VersionSource::InitialUpload,
                "upload" => VersionSource::Upload,
                "restore" => VersionSource::Restore {
                    source_version_id: VersionId::from_uuid(
                        row.restored_from_version_id
                            .ok_or_else(|| internal("restore version has no source"))?,
                    )
                    .map_err(internal_data)?,
                },
                _ => return Err(internal("invalid persisted version source")),
            };
            items.push(FileVersionView {
                sha256: row.content_sha256,
                id: VersionId::from_uuid(row.version_id).map_err(internal_data)?,
                number: VersionNumber::new(
                    u64::try_from(row.version_number).map_err(internal_data)?,
                )
                .map_err(internal_data)?,
                size: u64::try_from(row.size_bytes).map_err(internal_data)?,
                created_by: actor_ref(&row.created_by_type, &row.created_by_id)?,
                source,
                created_at: row.created_at,
            });
        }
        let next_cursor = if has_more {
            items
                .last()
                .map(|version| {
                    i64::try_from(version.number.get())
                        .map_err(internal_data)
                        .and_then(|number| encode_cursor(&NumberCursor { number }))
                })
                .transpose()?
        } else {
            None
        };
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(Page { items, next_cursor })
    }

    async fn list_bin_entries(
        &self,
        context: &ExecutionContext,
        query: &ListBinQuery,
    ) -> Result<Page<AuthorizableEntry>> {
        let cursor = decode_optional::<BinCursor>(query.page.cursor.as_deref())?;
        let mut request = begin(self, context).await?;
        let authorization = context.authorization();
        let actor = authorization.actor();
        let origin = authorization
            .originating_application()
            .map_or("", |application| application.as_str());
        let rows = sqlx::query_as::<_, EntryRow>(concat!(
            "SELECT ",
            entry_columns!(),
            " FROM briefcase.entries AS entry \
              WHERE entry.org_id = briefcase.current_org_id() \
                AND entry.deleted_at IS NOT NULL AND entry.purge_after > clock_timestamp() \
                AND NOT EXISTS ( \
                    SELECT 1 FROM briefcase.entries AS parent \
                     WHERE parent.org_id = entry.org_id AND parent.entry_id = entry.parent_id \
                       AND parent.deletion_batch_id = entry.deletion_batch_id \
                ) \
                AND ($1 = '' OR entry.origin_app_id = $1) \
                AND ( \
                    $2 OR entry.owner_id = ANY($8) \
                    OR EXISTS ( \
                        SELECT 1 FROM briefcase.entry_closure AS path \
                        JOIN briefcase.effective_permission_grants AS access_grant \
                          ON access_grant.org_id = path.org_id AND access_grant.entry_id = path.ancestor_id \
                       WHERE path.org_id = entry.org_id AND path.descendant_id = entry.entry_id \
                         AND access_grant.principal_type = $3 AND access_grant.principal_id = $4 \
                         AND (access_grant.access_mask & ~briefcase.access_bit('read')) <> 0 \
                         AND access_grant.revoked_at IS NULL \
                         AND (path.depth = 0 OR access_grant.inherits_to_descendants) \
                    ) \
                ) \
                AND ($5::timestamptz IS NULL OR (entry.deleted_at, entry.entry_id) < ($5, $6)) \
              ORDER BY entry.deleted_at DESC, entry.entry_id DESC LIMIT $7",
        ))
        .bind(origin)
        .bind(authorization.has_owner_rights())
        .bind(actor_kind(actor.kind()))
        .bind(actor.id().as_str())
        .bind(cursor.map(|value| value.deleted_at))
        .bind(cursor.map_or(Uuid::max(), |value| value.id))
        .bind(i64::from(query.page.limit) + 1)
        .bind(authorization.creator_ids())
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let has_more = rows.len() > usize::from(query.page.limit);
        let rows = rows
            .into_iter()
            .take(usize::from(query.page.limit))
            .collect();
        let items = build_authorizables(&mut request.transaction, context, rows).await?;
        let next_cursor = if has_more {
            items
                .last()
                .map(|entry| {
                    encode_cursor(&BinCursor {
                        deleted_at: entry
                            .entry
                            .deleted_at
                            .ok_or_else(|| internal("bin result is not deleted"))?,
                        id: entry.entry.id.as_uuid(),
                    })
                })
                .transpose()?
        } else {
            None
        };
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(Page { items, next_cursor })
    }

    async fn find_bin_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<AuthorizableEntry>> {
        let mut request = begin(self, context).await?;
        let is_root = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS ( \
                 SELECT 1 FROM briefcase.entries AS entry \
                  WHERE entry.org_id = briefcase.current_org_id() AND entry.entry_id = $1 \
                    AND entry.deleted_at IS NOT NULL AND entry.purge_after > clock_timestamp() \
                    AND NOT EXISTS ( \
                        SELECT 1 FROM briefcase.entries AS parent \
                         WHERE parent.org_id = entry.org_id AND parent.entry_id = entry.parent_id \
                           AND parent.deletion_batch_id = entry.deletion_batch_id \
                    ) \
             )",
        )
        .bind(entry_id.as_uuid())
        .fetch_one(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        let entry = if is_root {
            load_entry(&mut request.transaction, context, entry_id, true, false).await?
        } else {
            None
        };
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(entry)
    }

    async fn restore_bin_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<AuthorizableEntry> {
        const OPERATION: &str = "restore_bin_entry";
        let mut request = begin(self, context).await?;
        let entry = load_entry(&mut request.transaction, context, entry_id, true, true)
            .await?
            .ok_or(MetadataRepositoryError::NotFound)?;
        // Replays return current metadata, so current authority is required
        // even when the original restore has already made this root active.
        require_capability(&entry, context, required_capability)?;
        if entry.system_kind.is_some() {
            return Err(MetadataRepositoryError::Conflict);
        }
        if entry.entry.deleted_at.is_none() {
            if let IdempotencyClaim::Replay(Some(replayed_id)) = claim_idempotency(
                &mut request.transaction,
                &request.context,
                OPERATION,
                metadata,
                Some(entry_id.as_uuid()),
            )
            .await?
                && replayed_id == entry_id.as_uuid()
            {
                request.transaction.commit().await.map_err(map_sql)?;
                return Ok(entry);
            }
            return Err(MetadataRepositoryError::Conflict);
        }
        let batch_id = sqlx::query_scalar::<_, Uuid>(
            "SELECT entry.deletion_batch_id FROM briefcase.entries AS entry \
              WHERE entry.org_id = briefcase.current_org_id() AND entry.entry_id = $1 \
                AND entry.deleted_at IS NOT NULL AND entry.purge_after > clock_timestamp() \
                AND NOT EXISTS ( \
                    SELECT 1 FROM briefcase.entries AS parent \
                     WHERE parent.org_id = entry.org_id AND parent.entry_id = entry.parent_id \
                       AND parent.deletion_batch_id = entry.deletion_batch_id \
                ) \
              FOR UPDATE OF entry",
        )
        .bind(entry_id.as_uuid())
        .fetch_optional(&mut *request.transaction)
        .await
        .map_err(map_sql)?
        .ok_or(MetadataRepositoryError::NotFound)?;
        lock_and_require_subtree_capability(
            &mut request.transaction,
            context,
            entry_id,
            Capability::UpdateMetadata,
        )
        .await?;
        match claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(entry_id.as_uuid()),
        )
        .await?
        {
            IdempotencyClaim::Acquired(Some(claimed_id)) if claimed_id == entry_id.as_uuid() => {}
            _ => return Err(MetadataRepositoryError::Conflict),
        }
        let subtree = sqlx::query_as::<_, SubtreeRow>(
            "SELECT child.entry_id, path.depth \
               FROM briefcase.entry_closure AS path \
               JOIN briefcase.entries AS child \
                 ON child.org_id = path.org_id AND child.entry_id = path.descendant_id \
              WHERE path.org_id = briefcase.current_org_id() AND path.ancestor_id = $1 \
                AND child.deletion_batch_id = $2 \
              ORDER BY path.depth, child.entry_id \
              FOR UPDATE OF child",
        )
        .bind(entry_id.as_uuid())
        .bind(batch_id)
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        if subtree.first().is_none_or(|row| row.depth != 0) {
            return Err(MetadataRepositoryError::Conflict);
        }
        let destination = resolve_restore_parent(&mut request.transaction, context, &entry).await?;
        let restored_name = available_restore_name(
            &mut request.transaction,
            destination,
            &entry.entry.name,
            entry_id,
        )
        .await?;
        let actor = context.authorization().actor();
        for child in subtree {
            if child.depth == 0 {
                sqlx::query(
                    "UPDATE briefcase.entries SET parent_id = $2, name = $3, deletion_batch_id = NULL, \
                            deleted_at = NULL, purge_after = NULL, updated_by_type = $4, updated_by_id = $5 \
                      WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
                        AND deletion_batch_id = $6",
                )
                .bind(child.entry_id)
                .bind(destination.map(EntryId::as_uuid))
                .bind(restored_name.as_str())
                .bind(actor_kind(actor.kind()))
                .bind(actor.id().as_str())
                .bind(batch_id)
                .execute(&mut *request.transaction)
                .await
                .map_err(map_sql)?;
            } else {
                sqlx::query(
                    "UPDATE briefcase.entries SET deletion_batch_id = NULL, deleted_at = NULL, \
                            purge_after = NULL, updated_by_type = $2, updated_by_id = $3 \
                      WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
                        AND deletion_batch_id = $4",
                )
                .bind(child.entry_id)
                .bind(actor_kind(actor.kind()))
                .bind(actor.id().as_str())
                .bind(batch_id)
                .execute(&mut *request.transaction)
                .await
                .map_err(map_sql)?;
            }
        }
        record_change(
            &mut request.transaction,
            &request.context,
            Some(entry_id.as_uuid()),
            "entry.subtree_restored.v1",
            json!({"deletion_batch_id": batch_id, "parent_id": destination}),
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            Some(entry_id.as_uuid()),
        )
        .await?;
        let restored = load_entry(&mut request.transaction, context, entry_id, false, false)
            .await?
            .ok_or_else(|| internal("restored entry disappeared"))?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(restored)
    }

    async fn ensure_application_folder(
        &self,
        context: &ExecutionContext,
    ) -> Result<AuthorizableEntry> {
        let application_id = context
            .authorization()
            .originating_application()
            .ok_or_else(|| internal("application folder requires an OBO request"))?
            .as_str()
            .to_owned();
        let mut request = begin(self, context).await?;
        let entry_id = drives::ensure_application_folder(
            &mut request.transaction,
            context.authorization(),
            &application_id,
        )
        .await?;
        let entry_id = EntryId::from_uuid(entry_id).map_err(internal_data)?;
        let entry = load_entry(&mut request.transaction, context, entry_id, false, false)
            .await?
            .ok_or_else(|| internal("application folder disappeared"))?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(entry)
    }

    async fn list_entry_activity(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Vec<ActivityEvent>> {
        #[derive(sqlx::FromRow)]
        struct ActivityRow {
            actor_type: String,
            actor_id: String,
            origin_app_id: Option<String>,
            action: String,
            occurred_at: OffsetDateTime,
        }

        let mut request = begin(self, context).await?;
        let rows = sqlx::query_as::<_, ActivityRow>(
            "SELECT actor_type, actor_id, origin_app_id, action, occurred_at \
               FROM briefcase.audit_events \
              WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
              ORDER BY occurred_at DESC, audit_id DESC \
              LIMIT $2",
        )
        .bind(entry_id.as_uuid())
        .bind(i64::from(ENTRY_ACTIVITY_HISTORY_SIZE))
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        request.transaction.commit().await.map_err(map_sql)?;

        rows.into_iter()
            .map(|row| {
                Ok(ActivityEvent {
                    action: row.action,
                    actor: actor_ref(&row.actor_type, &row.actor_id)?,
                    application_id: row
                        .origin_app_id
                        .filter(|value| !value.is_empty())
                        .map(ApplicationId::new)
                        .transpose()
                        .map_err(internal_data)?,
                    occurred_at: row.occurred_at,
                })
            })
            .collect()
    }

    async fn load_notification_inbox(
        &self,
        context: &ExecutionContext,
    ) -> Result<NotificationInbox> {
        let mut request = begin(self, context).await?;
        let inbox = notifications::load_inbox(&mut request.transaction, context).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(inbox)
    }

    async fn load_organization_usage(
        &self,
        context: &ExecutionContext,
    ) -> Result<OrganizationUsage> {
        let mut request = begin(self, context).await?;
        let usage = super::quota::read_usage(&mut request.transaction)
            .await
            .map_err(|_| MetadataRepositoryError::Unavailable)?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(usage)
    }

    async fn load_entry_preview(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<EntryPreview>> {
        let mut request = begin(self, context).await?;
        let preview = sqlx::query_as::<_, (String, Vec<u8>)>(
            "SELECT preview.content_type, preview.image_bytes \
               FROM briefcase.entry_previews AS preview \
               JOIN briefcase.entries AS entry \
                 ON entry.org_id = preview.org_id AND entry.entry_id = preview.entry_id \
              WHERE preview.org_id = briefcase.current_org_id() \
                AND preview.entry_id = $1 \
                AND preview.version_id = entry.current_version_id \
                AND preview.status = 'ready' \
                AND entry.entry_type = 'file' AND entry.deleted_at IS NULL",
        )
        .bind(entry_id.as_uuid())
        .fetch_optional(&mut *request.transaction)
        .await
        .map_err(map_sql)?
        .map(|(content_type, bytes)| EntryPreview {
            content_type,
            bytes,
        });
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(preview)
    }

    async fn load_actor_storage_usage(
        &self,
        context: &ExecutionContext,
    ) -> Result<Vec<ActorStorageUsage>> {
        #[derive(sqlx::FromRow)]
        struct UsageRow {
            actor_type: String,
            actor_id: String,
            stored_bytes: i64,
        }
        let mut request = begin(self, context).await?;
        let rows = sqlx::query_as::<_, UsageRow>(
            "SELECT actor_type, actor_id, stored_bytes \
               FROM briefcase.actor_storage_usage \
              WHERE org_id = briefcase.current_org_id() \
              ORDER BY actor_type, actor_id",
        )
        .fetch_all(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        request.transaction.commit().await.map_err(map_sql)?;
        rows.into_iter()
            .map(|row| {
                Ok(ActorStorageUsage {
                    actor: actor_ref(&row.actor_type, &row.actor_id)?,
                    used_bytes: u64::try_from(row.stored_bytes).map_err(internal_data)?,
                })
            })
            .collect()
    }

    async fn mark_notifications_read(
        &self,
        context: &ExecutionContext,
        metadata: &MutationMetadata,
    ) -> Result<NotificationInbox> {
        const OPERATION: &str = "mark_notifications_read";
        let mut request = begin(self, context).await?;
        // Marking the inbox read is idempotent by nature, but claiming the key
        // keeps a retried request from writing a second audit record.
        if let IdempotencyClaim::Replay(_) = claim_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            None,
        )
        .await?
        {
            let inbox = notifications::load_inbox(&mut request.transaction, context).await?;
            request.transaction.commit().await.map_err(map_sql)?;
            return Ok(inbox);
        }
        notifications::mark_all_read(&mut request.transaction, context).await?;
        record_change(
            &mut request.transaction,
            &request.context,
            None,
            "notifications.inbox_read.v1",
            json!({}),
        )
        .await?;
        complete_idempotency(
            &mut request.transaction,
            &request.context,
            OPERATION,
            metadata,
            None,
        )
        .await?;
        let inbox = notifications::load_inbox(&mut request.transaction, context).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(inbox)
    }

    async fn record_metadata_access(
        &self,
        context: &ExecutionContext,
        entry_ids: &[EntryId],
    ) -> Result<()> {
        let mut request = begin(self, context).await?;
        record_reads(&mut request, entry_ids).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(())
    }

    async fn is_current_member(
        &self,
        context: &ExecutionContext,
        principal: &ActorRef,
    ) -> Result<bool> {
        let mut request = begin(self, context).await?;
        let exists = current_member(&mut request.transaction, principal).await?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(exists)
    }

    async fn grant_exists(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
        grant_id: GrantId,
    ) -> Result<bool> {
        let mut request = begin(self, context).await?;
        let exists = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS ( \
                 SELECT 1 FROM briefcase.permission_grants \
                  WHERE org_id = briefcase.current_org_id() AND entry_id = $1 \
                    AND grant_id = $2 AND revoked_at IS NULL \
                    AND (expires_at IS NULL OR expires_at > clock_timestamp()) \
                 UNION ALL SELECT 1 FROM briefcase.share_reviews
                 WHERE org_id=briefcase.current_org_id() AND entry_id=$1 AND grant_id=$2
             )",
        )
        .bind(entry_id.as_uuid())
        .bind(grant_id.as_uuid())
        .fetch_one(&mut *request.transaction)
        .await
        .map_err(map_sql)?;
        request.transaction.commit().await.map_err(map_sql)?;
        Ok(exists)
    }
}

async fn find_grant(
    transaction: &mut Transaction<'_, Postgres>,
    grant_id: Uuid,
    lock: bool,
) -> Result<Option<PermissionGrantRow>> {
    if lock {
        sqlx::query_as::<_, PermissionGrantRow>(
            "SELECT org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                    inherits_to_descendants, granted_by_type, granted_by_id, revoked_at, \
                    revoked_by_type, revoked_by_id, created_at, expires_at \
               FROM briefcase.permission_grants \
              WHERE org_id = briefcase.current_org_id() AND grant_id = $1 FOR UPDATE",
        )
        .bind(grant_id)
        .fetch_optional(&mut **transaction)
        .await
        .map_err(map_sql)
    } else {
        sqlx::query_as::<_, PermissionGrantRow>(
            "SELECT org_id, entry_id, grant_id, principal_type, principal_id, access_mask, \
                    inherits_to_descendants, granted_by_type, granted_by_id, revoked_at, \
                    revoked_by_type, revoked_by_id, created_at, expires_at \
               FROM briefcase.permission_grants \
              WHERE org_id = briefcase.current_org_id() AND grant_id = $1",
        )
        .bind(grant_id)
        .fetch_optional(&mut **transaction)
        .await
        .map_err(map_sql)
    }
}

/// Renders an access set as the right names used in audit and event payloads.
fn access_rights(access: GrantedAccess) -> Vec<&'static str> {
    access
        .rights()
        .map(|right| match right {
            AccessRight::Read => "read",
            AccessRight::Write => "write",
            AccessRight::Update => "update",
            AccessRight::Delete => "delete",
        })
        .collect()
}

fn require_capability(
    entry: &AuthorizableEntry,
    context: &ExecutionContext,
    capability: Capability,
) -> Result<()> {
    if entry
        .authorization(context.authorization())
        .allows(capability)
    {
        Ok(())
    } else {
        Err(MetadataRepositoryError::Conflict)
    }
}

async fn lock_and_require_subtree_capability(
    transaction: &mut Transaction<'_, Postgres>,
    context: &ExecutionContext,
    root_id: EntryId,
    capability: Capability,
) -> Result<()> {
    let locked = sqlx::query_scalar::<_, Uuid>(
        "SELECT entry.entry_id \
           FROM briefcase.entry_closure AS path \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = path.org_id AND entry.entry_id = path.descendant_id \
          WHERE path.org_id = briefcase.current_org_id() AND path.ancestor_id = $1 \
          ORDER BY path.depth, entry.entry_id FOR UPDATE OF entry",
    )
    .bind(root_id.as_uuid())
    .fetch_all(&mut **transaction)
    .await
    .map_err(map_sql)?;
    if locked.is_empty() {
        return Err(MetadataRepositoryError::NotFound);
    }

    if !matches!(capability, Capability::Delete | Capability::UpdateMetadata) {
        return Err(internal("unsupported recursive capability"));
    }
    let authorization = context.authorization();
    let actor = authorization.actor();
    let origin = if capability == Capability::Delete {
        authorization
            .originating_application()
            .map(crate::domain::actor::ApplicationId::as_str)
    } else {
        None
    };
    let allowed = sqlx::query_scalar::<_, bool>(
        "SELECT COALESCE(bool_and( \
                    entry.system_kind IS NULL \
                    AND ($5::text IS NULL OR entry.origin_app_id = $5) \
                    AND ( \
                        $2 OR entry.owner_id = ANY($6) \
                        OR EXISTS ( \
                            SELECT 1 FROM briefcase.entry_closure AS grant_path \
                            JOIN briefcase.effective_permission_grants AS access_grant \
                              ON access_grant.org_id = grant_path.org_id \
                             AND access_grant.entry_id = grant_path.ancestor_id \
                           WHERE grant_path.org_id = entry.org_id \
                             AND grant_path.descendant_id = entry.entry_id \
                             AND access_grant.principal_type = $3 AND access_grant.principal_id = $4 \
                             AND (access_grant.access_mask & ~briefcase.access_bit('read')) <> 0 \
                         AND access_grant.revoked_at IS NULL \
                             AND (grant_path.depth = 0 OR access_grant.inherits_to_descendants) \
                        ) \
                    ) \
                ), false) \
           FROM briefcase.entry_closure AS subtree \
           JOIN briefcase.entries AS entry \
             ON entry.org_id = subtree.org_id AND entry.entry_id = subtree.descendant_id \
          WHERE subtree.org_id = briefcase.current_org_id() AND subtree.ancestor_id = $1",
    )
    .bind(root_id.as_uuid())
    .bind(authorization.has_owner_rights())
    .bind(actor_kind(actor.kind()))
    .bind(actor.id().as_str())
    .bind(origin)
    .bind(authorization.creator_ids())
    .fetch_one(&mut **transaction)
    .await
    .map_err(map_sql)?;
    if allowed {
        Ok(())
    } else {
        Err(MetadataRepositoryError::Conflict)
    }
}

async fn resolve_restore_parent(
    transaction: &mut Transaction<'_, Postgres>,
    context: &ExecutionContext,
    entry: &AuthorizableEntry,
) -> Result<Option<EntryId>> {
    if let Some(parent_id) = entry.entry.parent_id
        && let Some(parent) = load_entry(transaction, context, parent_id, false, true).await?
        && parent.entry.kind == EntryKind::Folder
        && parent.entry.boundary == entry.entry.boundary
        && parent
            .authorization(context.authorization())
            .allows(Capability::CreateChild)
    {
        return Ok(Some(parent_id));
    }
    if entry.entry.parent_id.is_none() {
        return Ok(None);
    }

    // The original folder is gone or closed to the caller: the entry comes
    // back at the top of the drive, which only the drive's owner (or the
    // custodian of the Silicon that owns it) may add to.
    let root = load_drive_root(transaction, context)
        .await?
        .ok_or(MetadataRepositoryError::Conflict)?;
    if root.entry.boundary != entry.entry.boundary {
        return Err(MetadataRepositoryError::Conflict);
    }
    require_capability(&root, context, Capability::CreateChild)?;
    Ok(Some(root.entry.id))
}

async fn available_restore_name(
    transaction: &mut Transaction<'_, Postgres>,
    parent_id: Option<EntryId>,
    original: &crate::domain::entry::EntryName,
    entry_id: EntryId,
) -> Result<crate::domain::entry::EntryName> {
    let occupied = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS ( \
             SELECT 1 FROM briefcase.entries \
              WHERE org_id = briefcase.current_org_id() \
                AND parent_id IS NOT DISTINCT FROM $1 AND name = $2 \
                AND deleted_at IS NULL AND entry_id <> $3 \
         )",
    )
    .bind(parent_id.map(EntryId::as_uuid))
    .bind(original.as_str())
    .bind(entry_id.as_uuid())
    .fetch_one(&mut **transaction)
    .await
    .map_err(map_sql)?;
    if !occupied {
        return Ok(original.clone());
    }
    let identifier = entry_id.to_string();
    let suffix = format!(" (restored {})", &identifier[..8]);
    let maximum_prefix_bytes = 255_usize.saturating_sub(suffix.len());
    let mut prefix = original.as_str();
    while prefix.len() > maximum_prefix_bytes {
        let Some((index, _)) = prefix.char_indices().next_back() else {
            break;
        };
        prefix = &prefix[..index];
    }
    crate::domain::entry::EntryName::new(format!("{prefix}{suffix}")).map_err(internal_data)
}

fn encode_cursor<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_vec(value)
        .map(|bytes| URL_SAFE_NO_PAD.encode(bytes))
        .map_err(internal_data)
}

fn decode_optional<T>(value: Option<&str>) -> Result<Option<T>>
where
    T: for<'de> Deserialize<'de>,
{
    value
        .map(|value| {
            URL_SAFE_NO_PAD
                .decode(value)
                .map_err(|_| MetadataRepositoryError::InvalidCursor)
                .and_then(|bytes| {
                    serde_json::from_slice(&bytes)
                        .map_err(|_| MetadataRepositoryError::InvalidCursor)
                })
        })
        .transpose()
}

fn internal_data(error: impl std::error::Error + Send + Sync + 'static) -> MetadataRepositoryError {
    MetadataRepositoryError::Internal(anyhow::Error::new(error))
}
