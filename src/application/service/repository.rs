//! Repository and version-restoration ports consumed by metadata services.

use async_trait::async_trait;
use thiserror::Error;

use crate::{
    application::context::ExecutionContext,
    domain::{
        entry::EntryPath,
        ids::{EntryId, GrantId},
        notification::NotificationInbox,
        permission::{Capability, PermissionGrant},
        quota::{ActorStorageUsage, OrganizationUsage},
    },
};

use super::model::{
    ActivityEvent, AuthorizableEntry, CreateFolderMutation, EntryPreview, FileVersionView,
    GrantPermissionCommand, ListBinQuery, ListEntriesQuery, ListPermissionsQuery,
    ListVersionsQuery, MutationMetadata, Page, RevokePermissionCommand, SearchCandidate,
    SearchQuery, UpdateEntryCommand,
};

/// Persistence failures classified without exposing SQL or tenant details.
#[derive(Debug, Error)]
pub enum MetadataRepositoryError {
    /// Target is absent in the drive the request acts in.
    #[error("metadata resource not found")]
    NotFound,
    /// Uniqueness, state, or optimistic authorization changed concurrently.
    #[error("metadata state conflict")]
    Conflict,
    /// Supplied pagination cursor is not one this repository issued.
    #[error("pagination cursor is invalid")]
    InvalidCursor,
    /// Repository cannot serve the operation before its deadline.
    #[error("metadata repository unavailable")]
    Unavailable,
    /// Unexpected adapter failure retained as a source for internal logs.
    #[error("internal metadata repository failure")]
    Internal(#[source] anyhow::Error),
}

/// One authorized folder read, including cursor refills and its audit records.
#[async_trait]
pub trait FolderRead: Send {
    /// Load the parent before applying traversal policy.
    async fn parent(
        &mut self,
        id: EntryId,
    ) -> Result<Option<AuthorizableEntry>, MetadataRepositoryError>;
    /// Read the next candidates in this drive.
    async fn page(
        &mut self,
        query: &ListEntriesQuery,
    ) -> Result<Page<AuthorizableEntry>, MetadataRepositoryError>;
    /// Commit with just the entries the caller actually sees.
    async fn finish(self: Box<Self>, seen: &[EntryId]) -> Result<(), MetadataRepositoryError>;
}

/// Metadata persistence required by contracted application use cases.
///
/// Mutation implementations must execute the state change, audit record,
/// idempotency result, and outbox events atomically. They must lock and
/// re-evaluate `required_capability` with the supplied current verified context so a
/// permission change between the service read and write cannot authorize a
/// stale mutation.
#[async_trait]
pub trait MetadataRepository: Send + Sync {
    /// Loads an active entry and all domain authorization facts.
    async fn find_active_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<AuthorizableEntry>, MetadataRepositoryError>;

    /// Loads the root folder of the drive the request acts in, creating the
    /// drive on its owner's first request.
    async fn find_drive_root(
        &self,
        context: &ExecutionContext,
    ) -> Result<Option<AuthorizableEntry>, MetadataRepositoryError>;

    /// Loads an active entry addressed by its drive-relative path.
    ///
    /// Path resolution is a lookup, not an authorization decision: the caller
    /// still evaluates domain policy and answers not-found for a hidden entry.
    async fn find_active_entry_by_path(
        &self,
        context: &ExecutionContext,
        path: &EntryPath,
    ) -> Result<Option<AuthorizableEntry>, MetadataRepositoryError>;

    /// Loads every active entry addressed by an identifier or a path.
    ///
    /// Resolving a batch in one transaction keeps a permission inspection of
    /// many targets to a single consistent snapshot.
    async fn find_active_entries(
        &self,
        context: &ExecutionContext,
        entry_ids: &[EntryId],
        paths: &[EntryPath],
    ) -> Result<Vec<AuthorizableEntry>, MetadataRepositoryError>;

    /// Start a listing under one tenant and transaction.
    async fn folder_read<'a>(
        &'a self,
        context: &'a ExecutionContext,
    ) -> Result<Box<dyn FolderRead + 'a>, MetadataRepositoryError>;

    /// Lists tenant-local active child candidates in stable cursor order.
    async fn list_active_children(
        &self,
        context: &ExecutionContext,
        query: &ListEntriesQuery,
    ) -> Result<Page<AuthorizableEntry>, MetadataRepositoryError>;

    /// Atomically creates a folder after rechecking parent/root authority.
    async fn create_folder(
        &self,
        context: &ExecutionContext,
        mutation: &CreateFolderMutation,
        metadata: &MutationMetadata,
        required_parent_capability: Option<Capability>,
    ) -> Result<AuthorizableEntry, MetadataRepositoryError>;

    /// Atomically renames or moves an entry and rejects tree cycles.
    async fn update_entry(
        &self,
        context: &ExecutionContext,
        command: &UpdateEntryCommand,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<AuthorizableEntry, MetadataRepositoryError>;

    /// Atomically marks a complete subtree recoverable for 45 days.
    ///
    /// A keyed retry may recognize an already recoverable root only after
    /// current root/subtree authorization and an exact completed claim match.
    /// An old successful key must not delete a subsequently restored entry.
    async fn soft_delete_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<(), MetadataRepositoryError>;

    /// Lists explicit, non-revoked grants for an entry.
    async fn list_permission_grants(
        &self,
        context: &ExecutionContext,
        query: &ListPermissionsQuery,
    ) -> Result<Page<PermissionGrant>, MetadataRepositoryError>;

    /// Atomically creates an explicit grant after membership revalidation.
    async fn grant_permission(
        &self,
        context: &ExecutionContext,
        command: &GrantPermissionCommand,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<PermissionGrant, MetadataRepositoryError>;

    /// Atomically revokes a direct grant while preserving independent access.
    async fn revoke_permission(
        &self,
        context: &ExecutionContext,
        command: RevokePermissionCommand,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<(), MetadataRepositoryError>;

    /// Finds already permission-filtered candidates; service policy rechecks them.
    async fn search(
        &self,
        context: &ExecutionContext,
        query: &SearchQuery,
    ) -> Result<Vec<SearchCandidate>, MetadataRepositoryError>;

    /// Searches with an optional semantic embedding. Implementations that do
    /// not support embeddings retain the lexical search behavior.
    async fn search_with_embedding(
        &self,
        context: &ExecutionContext,
        query: &SearchQuery,
        embedding: Option<&[f32]>,
    ) -> Result<Vec<SearchCandidate>, MetadataRepositoryError> {
        let _ = embedding;
        self.search(context, query).await
    }

    /// Loads a generated preview for the current version of a visible file.
    async fn load_entry_preview(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<EntryPreview>, MetadataRepositoryError>;

    /// Reads per-owner storage tallies for one drive.
    async fn load_actor_storage_usage(
        &self,
        context: &ExecutionContext,
    ) -> Result<Vec<ActorStorageUsage>, MetadataRepositoryError>;

    /// Lists retained versions of a current file.
    async fn list_file_versions(
        &self,
        context: &ExecutionContext,
        query: &ListVersionsQuery,
    ) -> Result<Page<FileVersionView>, MetadataRepositoryError>;

    /// Lists recoverable subtree roots eligible for the actor's bin.
    async fn list_bin_entries(
        &self,
        context: &ExecutionContext,
        query: &ListBinQuery,
    ) -> Result<Page<AuthorizableEntry>, MetadataRepositoryError>;

    /// Loads one recoverable subtree root with current authorization facts.
    async fn find_bin_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<AuthorizableEntry>, MetadataRepositoryError>;

    /// Atomically restores a retained deletion-batch root with fallback naming.
    /// Replays require the same authority, request and resource binding, plus
    /// current capability checked under the mutation lock; they add no effects.
    async fn restore_bin_entry(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
        metadata: &MutationMetadata,
        required_capability: Capability,
    ) -> Result<AuthorizableEntry, MetadataRepositoryError>;

    /// Materializes the calling application's folder for the represented actor.
    async fn ensure_application_folder(
        &self,
        context: &ExecutionContext,
    ) -> Result<AuthorizableEntry, MetadataRepositoryError>;

    /// Lists the retained action history of one entry, newest first.
    async fn list_entry_activity(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Vec<ActivityEvent>, MetadataRepositoryError>;

    /// Loads the caller's newest notifications and unread badge count.
    async fn load_notification_inbox(
        &self,
        context: &ExecutionContext,
    ) -> Result<NotificationInbox, MetadataRepositoryError>;

    /// Reads what the drive consumes and the limits it consumes against.
    async fn load_organization_usage(
        &self,
        context: &ExecutionContext,
    ) -> Result<OrganizationUsage, MetadataRepositoryError>;

    /// Marks the caller's complete inbox read and returns it afterwards.
    async fn mark_notifications_read(
        &self,
        context: &ExecutionContext,
        metadata: &MutationMetadata,
    ) -> Result<NotificationInbox, MetadataRepositoryError>;

    /// Records successful metadata reads for the required audit history.
    async fn record_metadata_access(
        &self,
        context: &ExecutionContext,
        entry_ids: &[EntryId],
    ) -> Result<(), MetadataRepositoryError>;

    /// Confirms that a share recipient is a participant of the drive (the
    /// request names it, and the transaction recorded it).
    async fn is_current_member(
        &self,
        context: &ExecutionContext,
        principal: &crate::domain::actor::ActorRef,
    ) -> Result<bool, MetadataRepositoryError>;

    /// Confirms a grant is direct, current, and belongs to the target entry.
    async fn grant_exists(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
        grant_id: GrantId,
    ) -> Result<bool, MetadataRepositoryError>;
}
