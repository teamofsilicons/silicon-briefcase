//! Cloneable dependencies shared by HTTP handlers.

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use crate::{
    application::{
        content::{ContentRepository, ContentService},
        delegated_upload::{DelegatedUploadRepository, DelegatedUploadService},
        ports::ObjectStore,
        service::MetadataService,
    },
    config::WebhookSettings,
    infrastructure::{accounts::AccountDirectory, staging::UploadStaging},
};
use sqlx::PgPool;

use super::{mapping::ResponseMapper, upload_ticket::UploadTickets};

pub(crate) type ContentUseCases = ContentService<dyn ContentRepository, dyn ObjectStore>;
pub(crate) type DelegatedUploadUseCases =
    DelegatedUploadService<dyn DelegatedUploadRepository, dyn ObjectStore>;

/// Whether this copy has been told to stop. It still answers, but wants no more
/// requests: `/readyz` says 503, and kept connections are given back.
#[derive(Clone, Debug, Default)]
pub(crate) struct Draining(Arc<AtomicBool>);

impl Draining {
    pub(crate) fn begin(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub(crate) fn is_on(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// Immutable process dependencies cloned into Axum route services.
#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) contacts: Option<Arc<crate::infrastructure::contacts::ContactsGateway>>,
    pub(crate) accounts: Arc<AccountDirectory>,
    pub(crate) organizations:
        Option<Arc<crate::infrastructure::organizations::OrganizationsGateway>>,
    pub(crate) metadata: MetadataService,
    pub(crate) content: Arc<ContentUseCases>,
    pub(crate) content_adapter: Arc<crate::infrastructure::postgres::PostgresContentRepository>,
    pub(crate) delegated_uploads: Arc<DelegatedUploadUseCases>,
    pub(crate) database: PgPool,
    pub(crate) draining: Draining,
    pub(crate) contract_database: Option<PgPool>,
    pub(crate) mapper: ResponseMapper,
    pub(crate) upload_tickets: UploadTickets,
    pub(crate) staging: UploadStaging,
    pub(crate) webhook_settings: WebhookSettings,
    pub(crate) gemini: Option<Arc<crate::infrastructure::gemini::GeminiEmbeddingService>>,
}

impl AppState {
    /// The response mapper naming each listed drive (by key, its owner's
    /// uuid) by its owner's current `c:`/`si:` id in permanent addresses.
    pub(crate) async fn mapper_for<I, S>(
        &self,
        drives: I,
    ) -> Result<ResponseMapper, crate::error::AppError>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut keys: Vec<String> = drives.into_iter().map(Into::into).collect();
        keys.sort_unstable();
        keys.dedup();
        let labels = self.accounts.labels(&keys).await?;
        Ok(self.mapper.with_labels(labels))
    }
}

impl AppState {
    /// Renders one entry with its drive named by its owner's current id.
    pub(crate) async fn entry_dto(
        &self,
        view: crate::application::service::AuthorizedEntryView,
    ) -> Result<super::dto::EntryDto, crate::error::AppError> {
        let drive = view.entry.organization_id.as_str().to_owned();
        self.mapper_for([drive]).await?.entry(view)
    }
}
