//! Commands, repository snapshots, and safe service views.

use time::OffsetDateTime;

use crate::{
    application::idempotency::IdempotencyKey,
    domain::{
        actor::{ActorRef, ApplicationId, OrganizationId, RequestAuthContext},
        entry::{EntryBoundary, EntryKind, EntryName, EntryPath, RootType, SystemEntryKind},
        filter::{FilterExpression, FilterQuery, SortOrder},
        ids::{EntryId, GrantId, VersionId},
        permission::{
            EffectiveAccess, EffectiveAuthorization, EffectiveAuthorizationInput, EntryVisibility,
            GrantApplication, GrantedAccess, PermissionGrant,
        },
        preview::Picture,
        version::{VersionNumber, VersionSource},
    },
};

use super::{MetadataServiceError, ValidationError};

/// Maximum page size for entry, permission, version, and bin listing.
pub const MAX_PAGE_SIZE: u16 = 100;
/// Default page size from the `OpenAPI` contract.
pub const DEFAULT_PAGE_SIZE: u16 = 100;
/// Contents are returned in pages of a hundred, newest first.
pub const CONTENTS_PAGE_SIZE: u16 = 100;
/// Maximum search result count.
pub const MAX_SEARCH_RESULTS: u8 = 20;

/// Idempotency material shared by every externally initiated mutation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MutationMetadata {
    /// Validated client key; optional only where `OpenAPI` has not declared it yet.
    pub idempotency_key: Option<IdempotencyKey>,
    /// SHA-256 of the operation name and canonical request representation.
    pub request_fingerprint: [u8; 32],
}

impl MutationMetadata {
    /// Constructs mutation metadata after canonical request hashing.
    #[must_use]
    pub const fn new(
        idempotency_key: Option<IdempotencyKey>,
        request_fingerprint: [u8; 32],
    ) -> Self {
        Self {
            idempotency_key,
            request_fingerprint,
        }
    }

    pub(super) fn require_key(&self) -> Result<(), ValidationError> {
        if self.idempotency_key.is_some() {
            Ok(())
        } else {
            Err(ValidationError::new(
                "idempotency_key",
                "is required for this operation",
            ))
        }
    }
}

/// Validated pagination request with an opaque repository cursor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PageRequest {
    /// Cursor returned by the preceding page.
    pub cursor: Option<String>,
    /// Maximum number of returned items.
    pub limit: u16,
}

impl PageRequest {
    /// Constructs a bounded page request.
    ///
    /// # Errors
    ///
    /// Returns [`ValidationError`] when `limit` is outside `1..=100` or a
    /// supplied cursor is empty.
    pub fn new(cursor: Option<String>, limit: u16) -> Result<Self, ValidationError> {
        if !(1..=MAX_PAGE_SIZE).contains(&limit) {
            return Err(ValidationError::new("limit", "must be between 1 and 100"));
        }
        if cursor.as_ref().is_some_and(String::is_empty) {
            return Err(ValidationError::new("cursor", "must not be empty"));
        }
        Ok(Self { cursor, limit })
    }
}

impl Default for PageRequest {
    fn default() -> Self {
        Self {
            cursor: None,
            limit: DEFAULT_PAGE_SIZE,
        }
    }
}

/// A cursor-paginated result.
#[derive(Clone, Debug, PartialEq)]
pub struct Page<T> {
    /// Items in stable repository order.
    pub items: Vec<T>,
    /// Cursor for the next page, when more items exist.
    pub next_cursor: Option<String>,
}

/// Complete active or recoverable entry metadata used by the application.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryView {
    /// Entry identifier.
    pub id: EntryId,
    /// Organization security boundary.
    pub organization_id: OrganizationId,
    /// File or folder kind.
    pub kind: EntryKind,
    /// Validated display name.
    pub name: EntryName,
    /// Materialized organization-relative path used by the permanent URL.
    pub path: EntryPath,
    /// Parent folder, or organization root.
    pub parent_id: Option<EntryId>,
    /// Inherited access boundary.
    pub boundary: EntryBoundary,
    /// Entry owner.
    pub owner: ActorRef,
    /// Whether Briefcase reconciles this entry as a reserved container.
    ///
    /// The Public, Private, and Tag containers are structure that IAM
    /// reconciliation maintains, not a member's property, so their owner
    /// column names a persistence custodian and is never published.
    pub reserved: bool,
    /// Server-verified originating OBO application.
    pub origin_application_id: Option<ApplicationId>,
    /// File media type.
    pub content_type: Option<String>,
    /// Current file size.
    pub size: Option<u64>,
    /// Current immutable content version.
    pub current_version_id: Option<VersionId>,
    /// Creation time.
    pub created_at: OffsetDateTime,
    /// Last metadata change.
    pub updated_at: OffsetDateTime,
    /// Recoverable deletion time.
    pub deleted_at: Option<OffsetDateTime>,
    /// When this self-destructing file is permanently deleted; `None` for a
    /// permanent file or any folder.
    pub self_destruct_at: Option<OffsetDateTime>,
    /// Whether the file's preview is a small picture of what is in it.
    pub picture: Option<Picture>,
}

/// Whether a resolved grant is direct or inherited from an ancestor.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResolvedGrantScope {
    /// Created on the target entry.
    Direct,
    /// Created on a proven ancestor.
    Inherited,
}

/// An explicit grant resolved by the repository for policy evaluation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResolvedPermissionGrant {
    /// Grant domain entity.
    pub grant: PermissionGrant,
    /// Relationship to the target entry.
    pub scope: ResolvedGrantScope,
}

/// Entry metadata plus every trusted input needed by domain authorization.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizableEntry {
    /// Entry metadata.
    pub entry: EntryView,
    /// Reserved reconciled-system classification.
    pub system_kind: Option<SystemEntryKind>,
    /// Relevant direct and inheritable ancestor grants.
    pub grants: Vec<ResolvedPermissionGrant>,
    /// Whether the caller owns a folder this entry sits inside.
    pub owns_ancestor: bool,
    /// Whether a visible descendant requires this folder for navigation.
    pub required_for_traversal: bool,
    /// Truth values for the listing filter's database-backed predicates.
    ///
    /// This is populated only for a filter that also contains permission
    /// predicates. The service combines these values with domain authorization
    /// to evaluate the original boolean expression exactly.
    pub(crate) database_filter_matches: Vec<bool>,
}

impl AuthorizableEntry {
    /// Evaluates shared domain policy against this repository snapshot.
    #[must_use]
    pub fn authorization(&self, context: &RequestAuthContext) -> EffectiveAuthorization {
        if let Some(app) = context.confined_application() {
            let mut segments = self.entry.path.segments();
            if segments.next() != Some("apps") || segments.next() != Some(app.as_str()) {
                return EffectiveAuthorization::hidden();
            }
        }
        let grants: Vec<_> = self
            .grants
            .iter()
            .map(|resolved| match resolved.scope {
                ResolvedGrantScope::Direct => GrantApplication::Direct(&resolved.grant),
                ResolvedGrantScope::Inherited => GrantApplication::Inherited(&resolved.grant),
            })
            .collect();
        crate::domain::permission::evaluate_authorization(&EffectiveAuthorizationInput {
            context,
            entry_organization_id: &self.entry.organization_id,
            entry_id: self.entry.id,
            entry_kind: self.entry.kind,
            system_kind: self.system_kind,
            owner: &self.entry.owner,
            origin_application_id: self.entry.origin_application_id.as_ref(),
            grants: &grants,
            owns_ancestor: self.owns_ancestor,
            required_for_traversal: self.required_for_traversal,
        })
    }
}

/// Full entry metadata paired with stable v1 effective access.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizedEntryView {
    /// Complete entry metadata.
    pub entry: EntryView,
    /// API-facing effective access labels.
    pub effective_access: Vec<EffectiveAccess>,
}

/// Minimal metadata safe for traversing to a visible descendant.
///
/// A folder shared only through its contents is real to the caller: they can
/// open it and see the entries they were given. Nothing else about it is
/// disclosed — not its owner, not its timestamps, not its other children.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TraversalEntryView {
    /// Folder identifier.
    pub id: EntryId,
    /// Parent folder.
    pub parent_id: Option<EntryId>,
    /// Folder display name.
    pub name: EntryName,
    /// Organization-relative path used by the permanent URL.
    pub path: EntryPath,
    /// Inherited API boundary discriminator.
    pub root_type: RootType,
}

/// A normal visible entry or a structurally redacted traversal ancestor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EntryListItem {
    /// Caller has normal read visibility.
    Full(Box<AuthorizedEntryView>),
    /// Caller may open the folder but sees only what was shared inside it.
    Traversal(TraversalEntryView),
}

impl EntryListItem {
    /// Returns the entry identifier, whichever visibility applies.
    #[must_use]
    pub const fn id(&self) -> EntryId {
        match self {
            Self::Full(view) => view.entry.id,
            Self::Traversal(view) => view.id,
        }
    }

    /// Returns whether the entry is a folder.
    #[must_use]
    pub const fn is_folder(&self) -> bool {
        match self {
            Self::Full(view) => matches!(view.entry.kind, EntryKind::Folder),
            Self::Traversal(_) => true,
        }
    }
}

impl AuthorizableEntry {
    pub(super) fn into_list_item(
        self,
        authorization: EffectiveAuthorization,
    ) -> Option<EntryListItem> {
        match authorization.visibility() {
            EntryVisibility::Traversal if self.entry.kind == EntryKind::Folder => {
                Some(EntryListItem::Traversal(TraversalEntryView {
                    id: self.entry.id,
                    parent_id: self.entry.parent_id,
                    name: self.entry.name,
                    path: self.entry.path,
                    root_type: self.entry.boundary.root_type(),
                }))
            }
            EntryVisibility::Hidden | EntryVisibility::Traversal => None,
            EntryVisibility::Full => Some(EntryListItem::Full(
                AuthorizedEntryView {
                    entry: self.entry,
                    effective_access: authorization.capabilities().effective_access(),
                }
                .into(),
            )),
        }
    }

    pub(super) fn into_full_view(
        self,
        authorization: EffectiveAuthorization,
    ) -> Result<AuthorizedEntryView, MetadataServiceError> {
        if authorization.visibility() != EntryVisibility::Full {
            return Err(MetadataServiceError::NotFound);
        }
        Ok(AuthorizedEntryView {
            entry: self.entry,
            effective_access: authorization.capabilities().effective_access(),
        })
    }
}

/// Query for the contents of a folder, or for a filtered view of a drive.
///
/// Without a filter the query browses one level: the top of the drive, or
/// the direct children of `parent_id`. With a filter and no `parent_id` it
/// scans everything in the drive the caller may reach, which is what a
/// `location:` predicate needs in order to select a subtree.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ListEntriesQuery {
    /// Parent folder; omission means the top of the drive or the whole drive.
    pub parent_id: Option<EntryId>,
    /// Parsed filter expression, ordering, and chronological cap.
    pub filter: Option<FilterQuery>,
    /// Cursor pagination.
    pub page: PageRequest,
}

/// Initial grant attached atomically to a newly created folder.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InitialPermission {
    /// The account receiving the share.
    pub principal: ActorRef,
    /// Rights conveyed to the invitee.
    pub access: GrantedAccess,
    /// Whether access flows to descendants.
    pub inherits_to_descendants: bool,
}

/// Validated folder-creation command.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateFolderCommand {
    /// Folder name.
    pub name: EntryName,
    /// Parent folder; omission creates the folder at the top of the drive.
    pub parent_id: Option<EntryId>,
    /// Grants created in the same transaction.
    pub invitees: Vec<InitialPermission>,
}

impl CreateFolderCommand {
    /// Validates the invitees.
    ///
    /// # Errors
    ///
    /// Returns [`ValidationError`] when an invitee would receive delete.
    pub fn new(
        name: EntryName,
        parent_id: Option<EntryId>,
        invitees: Vec<InitialPermission>,
    ) -> Result<Self, ValidationError> {
        if invitees.iter().any(|invite| {
            invite
                .access
                .contains(crate::domain::permission::AccessRight::Delete)
        }) {
            return Err(ValidationError::new("invitees", "delete cannot be shared"));
        }
        Ok(Self {
            name,
            parent_id,
            invitees,
        })
    }
}

/// Repository-ready folder creation with policy-derived fields.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateFolderMutation {
    /// Server-generated entry identifier.
    pub entry_id: EntryId,
    /// Validated command.
    pub command: CreateFolderCommand,
    /// Boundary inherited from the parent.
    pub boundary: EntryBoundary,
    /// Represented owner.
    pub owner: ActorRef,
    /// Verified OBO application origin.
    pub origin_application_id: Option<ApplicationId>,
}

/// Rename and/or move an existing entry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateEntryCommand {
    /// Target entry.
    pub entry_id: EntryId,
    /// New name, when renaming.
    pub name: Option<EntryName>,
    /// New parent, when moving. The v1 contract cannot move to organization root.
    pub parent_id: Option<EntryId>,
}

impl UpdateEntryCommand {
    /// Rejects an empty patch.
    ///
    /// # Errors
    ///
    /// Returns [`ValidationError`] when neither a new name nor parent is
    /// supplied.
    pub fn new(
        entry_id: EntryId,
        name: Option<EntryName>,
        parent_id: Option<EntryId>,
    ) -> Result<Self, ValidationError> {
        if name.is_none() && parent_id.is_none() {
            return Err(ValidationError::new(
                "entry_patch",
                "must include name or parent_id",
            ));
        }
        Ok(Self {
            entry_id,
            name,
            parent_id,
        })
    }
}

/// Command to create an explicit grant.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GrantPermissionCommand {
    /// Target entry.
    pub entry_id: EntryId,
    /// The account receiving the share.
    pub principal: ActorRef,
    /// Rights conveyed by the grant.
    pub access: GrantedAccess,
    /// Whether access flows to descendants.
    pub inherits_to_descendants: bool,
    /// Makes this an expiring share that ends after the lifetime. An expiring share is
    /// its own read-only grant beside any permanent one.
    pub lifetime: Option<crate::domain::lifetime::LifetimeMinutes>,
}

/// Command to revoke one explicit grant.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RevokePermissionCommand {
    /// Target entry.
    pub entry_id: EntryId,
    /// Grant to revoke.
    pub grant_id: GrantId,
}

/// Maximum number of targets one permission inspection may name.
pub const MAX_INSPECTED_TARGETS: usize = 100;

/// A batch request for the caller's effective access on named targets.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct InspectPermissionsQuery {
    /// Targets addressed by identifier.
    pub entry_ids: Vec<EntryId>,
    /// Targets addressed by organization-relative path.
    pub paths: Vec<EntryPath>,
}

impl InspectPermissionsQuery {
    /// Validates that the batch names at least one and at most 100 targets.
    ///
    /// # Errors
    ///
    /// Returns [`ValidationError`] for an empty or oversized batch.
    pub fn new(entry_ids: Vec<EntryId>, paths: Vec<EntryPath>) -> Result<Self, ValidationError> {
        let total = entry_ids.len().saturating_add(paths.len());
        if total == 0 {
            return Err(ValidationError::new(
                "targets",
                "must name at least one entry or path",
            ));
        }
        if total > MAX_INSPECTED_TARGETS {
            return Err(ValidationError::new(
                "targets",
                "must name at most 100 entries and paths",
            ));
        }
        Ok(Self { entry_ids, paths })
    }
}

/// Permission page query.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ListPermissionsQuery {
    /// Target entry.
    pub entry_id: EntryId,
    /// Cursor pagination.
    pub page: PageRequest,
}

/// Validated permission-filtered search query.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SearchQuery {
    /// Words to look for. Empty lists what changed last instead.
    pub query: String,
    /// Conditions every result must meet. Never a permission condition,
    /// which only policy can answer.
    pub filter: Option<FilterExpression>,
    /// Maximum result count from 1 through 20.
    pub limit: u8,
}

impl SearchQuery {
    /// Trims and validates a search query.
    ///
    /// # Errors
    ///
    /// Returns [`ValidationError`] for an empty query or a limit outside
    /// `1..=20`.
    pub fn new(query: impl Into<String>, limit: u8) -> Result<Self, ValidationError> {
        let query = query.into().trim().to_owned();
        if query.is_empty() {
            return Err(ValidationError::new("q", "must not be empty"));
        }
        if !(1..=MAX_SEARCH_RESULTS).contains(&limit) {
            return Err(ValidationError::new("limit", "must be between 1 and 20"));
        }
        Ok(Self {
            query,
            filter: None,
            limit,
        })
    }

    /// Searches among the entries that meet `filter`. Without words it lists
    /// them, last changed first.
    ///
    /// # Errors
    ///
    /// Returns [`ValidationError`] for a limit outside `1..=20`, or a filter
    /// that caps, reorders or asks about the caller's rights.
    pub fn filtered(
        query: &str,
        filter: Option<FilterQuery>,
        limit: u8,
    ) -> Result<Self, ValidationError> {
        if !(1..=MAX_SEARCH_RESULTS).contains(&limit) {
            return Err(ValidationError::new("limit", "must be between 1 and 20"));
        }
        let filter = filter.unwrap_or_default();
        if filter.take.is_some()
            || filter.sort != SortOrder::Newest
            || filter
                .expression
                .as_ref()
                .is_some_and(FilterExpression::requires_policy_evaluation)
        {
            return Err(ValidationError::new(
                "filter",
                "must not use last:, first:, sort: or permission:",
            ));
        }
        Ok(Self {
            query: query.trim().to_owned(),
            filter: filter.expression,
            limit,
        })
    }
}

/// Repository search candidate with authorization facts.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchCandidate {
    /// Candidate entry and policy inputs.
    pub entry: AuthorizableEntry,
    /// Repository ranking score.
    pub score: f64,
    /// Whether the filename matched.
    pub filename_match: bool,
    /// Count of extracted-content hits.
    pub content_hits: u32,
    /// Redacted content snippets.
    pub snippets: Vec<String>,
}

/// Safe visible search result.
#[derive(Clone, Debug, PartialEq)]
pub struct SearchResultView {
    /// Authorized entry metadata.
    pub entry: AuthorizedEntryView,
    /// Stable ranking score.
    pub score: f64,
    /// Whether the filename matched.
    pub filename_match: bool,
    /// Extracted-content hit count.
    pub content_hits: u32,
    /// Optional snippets safe for the authorized actor.
    pub snippets: Vec<String>,
}

/// Persisted preview bytes for a current file version.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryPreview {
    /// Preview media type.
    pub content_type: String,
    /// Preview image bytes.
    pub bytes: Vec<u8>,
}

/// Immutable file-version metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileVersionView {
    /// Lowercase SHA-256 of the complete file content.
    pub sha256: Option<String>,
    /// Version identifier.
    pub id: VersionId,
    /// Monotonic one-based number.
    pub number: VersionNumber,
    /// Exact byte size.
    pub size: u64,
    /// Creating actor.
    pub created_by: ActorRef,
    /// Creation provenance.
    pub source: VersionSource,
    /// Creation time.
    pub created_at: OffsetDateTime,
}

/// Query for retained versions.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ListVersionsQuery {
    /// Current file entry.
    pub entry_id: EntryId,
    /// Cursor pagination across the complete version history.
    pub page: PageRequest,
}

/// Number of history entries retained and returned for one entry.
pub const ENTRY_ACTIVITY_HISTORY_SIZE: u16 = 100;

/// One recorded action in an entry's history.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ActivityEvent {
    /// Stable, versioned action name.
    pub action: String,
    /// Actor who performed the action.
    pub actor: ActorRef,
    /// Application that acted on the actor's behalf.
    pub application_id: Option<ApplicationId>,
    /// When the action happened.
    pub occurred_at: OffsetDateTime,
}

/// Query for recoverable entries.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ListBinQuery {
    /// Cursor pagination.
    pub page: PageRequest,
}

/// Command to restore a recoverable entry subtree.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RestoreBinEntryCommand {
    /// Recoverable subtree root.
    pub entry_id: EntryId,
}

#[cfg(test)]
mod tests {
    use std::error::Error;

    use crate::domain::{entry::EntryName, filter::FilterQuery, ids::EntryId};

    use super::{CreateFolderCommand, PageRequest, SearchQuery};

    #[test]
    fn page_request_enforces_contract_bounds() {
        assert!(PageRequest::new(None, 0).is_err());
        assert!(PageRequest::new(None, 101).is_err());
        assert!(PageRequest::new(Some(String::new()), 50).is_err());
        assert!(PageRequest::new(Some("cursor".to_owned()), 100).is_ok());
    }

    #[test]
    fn a_folder_goes_at_the_top_of_the_drive_or_in_a_parent() -> Result<(), Box<dyn Error>> {
        let name = EntryName::new("Documents")?;
        assert!(CreateFolderCommand::new(name.clone(), None, Vec::new()).is_ok());
        assert!(CreateFolderCommand::new(name, Some(EntryId::new()), Vec::new()).is_ok());
        Ok(())
    }

    #[test]
    fn search_query_is_trimmed_and_bounded() -> Result<(), Box<dyn Error>> {
        let query = SearchQuery::new("  quarterly report  ", 20)?;
        assert_eq!(query.query, "quarterly report");
        assert!(SearchQuery::new(" ", 1).is_err());
        assert!(SearchQuery::new("valid", 21).is_err());
        let filtered =
            |filter: &str| SearchQuery::filtered(" ", FilterQuery::parse(filter).ok(), 20);
        assert!(filtered("is:image after:01-12-2026").is_ok_and(|query| query.filter.is_some()));
        for refused in ["last:5", "is:image sort:oldest", "permission:update"] {
            assert!(FilterQuery::parse(refused).is_ok(), "{refused}");
            assert!(filtered(refused).is_err(), "{refused}");
        }
        Ok(())
    }
}
