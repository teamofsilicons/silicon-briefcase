//! Persisted previews and per-owner storage tallies.

use crate::{application::context::ExecutionContext, domain::ids::EntryId};

use crate::domain::quota::ActorStorageUsage;

use super::{EntryPreview, MetadataService, MetadataServiceError, validate_context};

impl MetadataService {
    /// Loads the generated preview for a current file version.
    ///
    /// # Errors
    ///
    /// Returns [`MetadataServiceError`] when the request context is invalid or
    /// repository access fails.
    pub async fn entry_preview(
        &self,
        context: &ExecutionContext,
        entry_id: EntryId,
    ) -> Result<Option<EntryPreview>, MetadataServiceError> {
        validate_context(context)?;
        self.repository
            .load_entry_preview(context, entry_id)
            .await
            .map_err(Into::into)
    }

    /// Loads per-owner storage tallies for one drive.
    ///
    /// # Errors
    ///
    /// Returns [`MetadataServiceError`] when the request context is invalid or
    /// repository access fails.
    pub async fn actor_storage_usage(
        &self,
        context: &ExecutionContext,
    ) -> Result<Vec<ActorStorageUsage>, MetadataServiceError> {
        validate_context(context)?;
        self.repository
            .load_actor_storage_usage(context)
            .await
            .map_err(Into::into)
    }
}
