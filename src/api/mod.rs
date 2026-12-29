//! HTTP transport and process lifecycle.

use std::{future::IntoFuture as _, sync::Arc, time::Duration};

use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::{HeaderName, HeaderValue, Method, header},
    middleware as axum_middleware,
    routing::{delete, get, post, put},
};
use tower::limit::ConcurrencyLimitLayer;
use tower_http::{
    catch_panic::CatchPanicLayer,
    cors::{AllowOrigin, Any, CorsLayer},
    sensitive_headers::{SetSensitiveRequestHeadersLayer, SetSensitiveResponseHeadersLayer},
    set_header::SetResponseHeaderLayer,
};

use crate::{
    application::{
        content::{ContentRepository, ContentService},
        delegated_upload::{DelegatedUploadRepository, DelegatedUploadService},
        ports::ObjectStore,
        service::{MetadataRepository, MetadataService},
    },
    config::{ServerSettings, Settings, WebhookSettings, endpoints::ACCOUNTS_BACKEND_URL_VARIABLE},
    infrastructure::{
        accounts::{AccountDirectory, AccountsGateway},
        gemini::GeminiEmbeddingService,
        postgres::{self, PostgresContentRepository, PostgresRepository, accounts::AccountStore},
        s3::{S3ObjectStore, staging_storage_target},
        staging::UploadStaging,
    },
    shutdown::Stopping,
};

mod auth;
pub mod cursor;
mod delivery;
mod drives;
pub mod dto;
mod extract;
mod handlers;
pub(crate) mod mapping;
mod middleware;
mod state;
pub mod upload;
mod upload_ticket;
pub mod validation;
pub mod versioning;

use handlers::{
    accounts, archive_listing, content, delegated, delegated_upload, drives as drive_handlers,
    entries, invitations, locations, notifications, obo, permissions, reports, sharing, system,
    usage,
};
use state::{AppState, ContentUseCases, DelegatedUploadUseCases};

/// Builds the dependency graph, binds the configured listener, and serves the
/// complete HTTP contract until graceful shutdown.
///
/// # Errors
///
/// Returns an error when a required adapter cannot initialize, the listener
/// cannot bind, or the server exits unexpectedly.
pub async fn serve(settings: Settings) -> anyhow::Result<()> {
    let database = postgres::connect(&settings.database, "briefcase-api").await?;
    postgres::verify_tenant_isolated_role(&database).await?;
    let object_store: Arc<dyn ObjectStore> =
        Arc::new(S3ObjectStore::from_settings(&settings.s3).await);
    let gemini = GeminiEmbeddingService::from_settings(&settings.gemini)?.map(Arc::new);
    let repository = PostgresRepository::new(database.clone());
    let metadata_repository: Arc<dyn MetadataRepository> = Arc::new(repository.clone());
    let concrete_content = Arc::new(PostgresContentRepository::new(
        repository,
        settings.s3.clone(),
    ));
    let content_repository: Arc<dyn ContentRepository> = concrete_content.clone();
    let delegated_repository: Arc<dyn DelegatedUploadRepository> = concrete_content.clone();
    let lease_seconds = settings
        .server
        .upload_timeout
        .checked_add(settings.s3.operation_timeout)
        .and_then(|duration| duration.checked_add(Duration::from_secs(120)))
        .and_then(|duration| i64::try_from(duration.as_secs()).ok())
        .ok_or_else(|| anyhow::anyhow!("delegated upload lease exceeds supported duration"))?;
    let delegated_uploads: Arc<DelegatedUploadUseCases> = Arc::new(DelegatedUploadService::new(
        delegated_repository,
        Arc::clone(&object_store),
        lease_seconds,
        settings.s3.operation_timeout,
    ));
    let content: Arc<ContentUseCases> = Arc::new(ContentService::new(
        content_repository,
        Arc::clone(&object_store),
    ));
    let gateway = AccountsGateway::new(&settings.accounts)
        .map_err(|error| {
            anyhow::anyhow!(
                "Silicon Accounts at {} ({ACCOUNTS_BACKEND_URL_VARIABLE}): {error}",
                settings.accounts.backend_url
            )
        })?
        .sharing_lookups(database.clone());
    let accounts = AccountDirectory::new(
        Arc::new(gateway),
        AccountStore::new(database.clone()),
        &settings.accounts,
    );
    if settings.accounts.proof_issuers.is_empty() {
        tracing::warn!(
            event = "proof_issuers_unset",
            "BRIEFCASE_PROOF_ISSUERS is empty: no app may act for an account through /api/v1/obo/*"
        );
    }
    let stopping = Stopping::default();
    let state = AppState {
        contacts: Some(Arc::new(
            crate::infrastructure::contacts::ContactsGateway::new(settings.apps.contacts.as_str())
                .map_err(|_| anyhow::anyhow!("the Silicon Contacts client could not be built"))?,
        )),
        accounts: Arc::new(accounts),
        organizations: Some(Arc::new(
            crate::infrastructure::organizations::OrganizationsGateway::new(
                settings.apps.organizations.as_str(),
            )
            .map_err(|_| anyhow::anyhow!("the Silicon Organizations client could not be built"))?,
        )),
        metadata: MetadataService::new(metadata_repository),
        content,
        content_adapter: concrete_content,
        delegated_uploads,
        database: database.clone(),
        stopping: stopping.clone(),
        mapper: mapping::ResponseMapper::new(
            &settings.server.public_base_url,
            settings.server.public_site_base_url.clone(),
        ),
        upload_tickets: upload_ticket::UploadTickets::new(&settings.accounts.app_secret)
            .map_err(|error| anyhow::anyhow!("upload ticket key: {error}"))?,
        staging: UploadStaging::new(
            object_store,
            database.clone(),
            staging_storage_target(&settings.s3),
            settings.s3.temporary_directory.clone(),
            settings.s3.temporary_max_mib.get(),
            stopping.clone(),
        ),
        webhook_settings: settings.webhook.clone(),
        gemini,
    };
    let application = router(state, &settings.server, &settings.webhook);
    let listener = tokio::net::TcpListener::bind(settings.server.bind_addr).await?;
    tracing::info!(address = %listener.local_addr()?, "Briefcase API listening");

    serve_until_shutdown(
        listener,
        application,
        database,
        &stopping,
        &settings.server,
        crate::shutdown::signal(),
    )
    .await
}

/// How long before the deadline uploads that are still arriving are answered
/// that they must be sent again. Until then the others finish undisturbed.
const UPLOADS_END_BEFORE: Duration = Duration::from_secs(4);

/// Serves until `stop`, then step by step: say so and go on serving, so that
/// whoever sends requests here has time to stop; take no new connection and
/// finish what is running; send back uploads that are still arriving; close the
/// database. All of it within the deadline.
async fn serve_until_shutdown(
    listener: tokio::net::TcpListener,
    application: Router,
    database: sqlx::PgPool,
    stopping: &Stopping,
    settings: &ServerSettings,
    stop: impl Future<Output = ()>,
) -> anyhow::Result<()> {
    let (close, closed) = tokio::sync::oneshot::channel::<()>();
    let server = axum::serve(listener, application)
        .with_graceful_shutdown(async move {
            let _ = closed.await;
        })
        .into_future();
    tokio::pin!(server);

    let timeout = settings.shutdown_timeout;
    let mut deadline = None;
    let outcome = tokio::select! {
        result = &mut server => result,
        () = stop => {
            let until = tokio::time::Instant::now() + timeout;
            deadline = Some(until);
            stopping.begin();
            let finished = async {
                let notice = tokio::time::timeout(settings.shutdown_notice, &mut server);
                if let Ok(result) = notice.await {
                    return result;
                }
                let _ = close.send(());
                let arriving = timeout.saturating_sub(settings.shutdown_notice + UPLOADS_END_BEFORE);
                if let Ok(result) = tokio::time::timeout(arriving, &mut server).await {
                    return result;
                }
                stopping.end_uploads();
                (&mut server).await
            };
            if let Ok(result) = tokio::time::timeout_at(until, finished).await {
                result
            } else {
                tracing::warn!(?timeout, "HTTP graceful-shutdown deadline exceeded");
                Ok(())
            }
        }
    };

    // Connections of requests cut off above come back within moments.
    let close_by = deadline.unwrap_or_else(tokio::time::Instant::now) + Duration::from_secs(1);
    if tokio::time::timeout_at(close_by, database.close())
        .await
        .is_err()
    {
        tracing::warn!(?timeout, "database pool close deadline exceeded");
    }
    outcome?;
    Ok(())
}

fn router(state: AppState, server: &ServerSettings, webhook_settings: &WebhookSettings) -> Router {
    let ordinary = ordinary_routes().layer(DefaultBodyLimit::max(server.max_json_body_bytes.get()));
    let ordinary = with_deadline(ordinary, server.request_timeout);

    let upload_control =
        upload_control_routes().layer(DefaultBodyLimit::max(server.max_json_body_bytes.get()));
    let upload_control = with_deadline(upload_control, server.upload_timeout);

    // Listing an archive reads (up to bounded amounts of) its bytes before
    // answering, so it has the upload deadline rather than the JSON one.
    let archive_listing = with_deadline(
        Router::new().route(
            "/api/v1/entries/{entry_id}/archive",
            get(archive_listing::list),
        ),
        server.upload_timeout,
    );

    let restore = with_deadline(
        Router::new()
            .route(
                "/api/v1/entries/{entry_id}/versions/{version_id}/restore",
                post(content::restore_version),
            )
            .layer(DefaultBodyLimit::max(server.max_json_body_bytes.get())),
        server.restore_timeout,
    )
    .layer(ConcurrencyLimitLayer::new(
        server.max_concurrent_restores.get(),
    ));

    // One upload route accepts a file of any supported size and decides
    // internally how to store it, so the body limit is the staging ceiling
    // rather than an HTTP one.
    let uploads = with_deadline(
        Router::new()
            .route(
                "/api/v1/uploads",
                post(content::upload).layer(website_page(&server.public_site_base_url)),
            )
            .route(obo::CREATE_FILE_PATH, post(obo::create_file))
            .merge(
                Router::new()
                    .route(
                        delegated_upload::TRANSFER_PATH,
                        put(delegated_upload::transfer),
                    )
                    .layer(any_page()),
            )
            .layer(DefaultBodyLimit::disable()),
        server.upload_timeout,
    )
    .layer(axum_middleware::from_fn_with_state(
        state.stopping.clone(),
        middleware::read_on_after_a_refusal,
    ));
    let webhook = with_deadline(
        Router::new()
            .route("/webhook/", post(accounts::webhook))
            .layer(DefaultBodyLimit::max(webhook_settings.max_body_bytes.get())),
        server.request_timeout,
    );

    let routes = ordinary
        .merge(upload_control)
        .merge(archive_listing)
        .merge(restore)
        .merge(uploads)
        .merge(webhook)
        .fallback(not_found)
        .layer(ConcurrencyLimitLayer::new(
            server.max_concurrent_requests.get(),
        ))
        .layer(SetSensitiveResponseHeadersLayer::new([header::SET_COOKIE]))
        .layer(SetSensitiveRequestHeadersLayer::new(
            sensitive_request_headers(),
        ))
        .layer(axum_middleware::from_fn(middleware::contract))
        .layer(CatchPanicLayer::custom(middleware::handle_panic))
        // Answers belong to one account; a CDN in front must be told so, errors included.
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ))
        .layer(axum_middleware::from_fn(middleware::request_scope))
        .layer(axum_middleware::from_fn_with_state(
            state.stopping.clone(),
            middleware::give_back_connection,
        ))
        .with_state(state);

    // The prefix must be resolved before Axum selects a route and its body limit.
    Router::new()
        .fallback_service(routes)
        .layer(axum_middleware::from_fn(middleware::version_prefix))
}

fn sharing_routes() -> Router<AppState> {
    Router::new()
        .route(
            invitations::OBO_INVITE_PATH,
            post(invitations::delegated_invite),
        )
        .route(
            invitations::OBO_LINK_PATH,
            post(invitations::delegated_link),
        )
        .route(
            "/api/v1/entries/{entry_id}/invitations",
            get(invitations::list).post(invitations::invite),
        )
        .route(
            "/api/v1/entries/{entry_id}/invitations/{grant_id}",
            delete(invitations::revoke).patch(invitations::change),
        )
        .route(
            "/api/v1/entries/{entry_id}/link-access",
            get(sharing::link_access).put(sharing::set_link_access),
        )
        .route("/api/v1/entries/{entry_id}/logs", get(sharing::logs))
        .route(
            "/api/v1/public/{owner}/{*path}",
            // What anyone with the link may read, no account's credentials ever change, so any
            // page may read it; the sibling apps' pages (one site) may show it in place too.
            get(locations::public).layer((
                SetResponseHeaderLayer::overriding(
                    header::ACCESS_CONTROL_ALLOW_ORIGIN,
                    HeaderValue::from_static("*"),
                ),
                SetResponseHeaderLayer::overriding(
                    delivery::CROSS_ORIGIN_RESOURCE_POLICY,
                    HeaderValue::from_static("same-site"),
                ),
            )),
        )
}

/// Permanent addresses: an entry by its drive owner's id and path, and the
/// addresses from before personal drives.
fn location_routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/paths/{owner}", get(locations::resolve_root))
        .route("/api/v1/paths/{owner}/{*path}", get(locations::resolve))
        .route("/org/{org_id}/{*path}", get(locations::resolve_legacy))
}

/// The drives a caller opens, what was shared with it, and who may share
/// with a Silicon.
fn drive_routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/recipients", get(handlers::people::recipients))
        .route("/api/v1/recipients/resolve", get(handlers::people::resolve))
        .route(
            "/api/v1/contacts",
            get(handlers::people::list_contacts).post(handlers::people::save_contact),
        )
        .route(
            "/api/v1/contacts/connection",
            put(handlers::people::connection),
        )
        .route("/api/v1/contacts/photos/{id}", get(handlers::people::photo))
        .route("/api/v1/drives", get(drive_handlers::list))
        .route(
            "/api/v1/accounts/{account}/incoming-shares",
            get(drive_handlers::incoming_shares).put(drive_handlers::set_incoming_shares),
        )
        .route(
            "/api/v1/accounts/{account}/notifications",
            get(handlers::account_view::notifications),
        )
        .route(
            "/api/v1/accounts/{account}/shared",
            get(handlers::account_view::shared),
        )
        .route(
            "/api/v1/accounts/{account}/recipients",
            get(handlers::account_view::recipients),
        )
        .route(
            "/api/v1/accounts/{account}/share-review",
            get(handlers::share_review::list),
        )
        .route(
            "/api/v1/accounts/{account}/share-review/{id}",
            post(handlers::share_review::decide),
        )
        .route(
            "/api/v1/accounts/{account}/share-review/senders/{sender}",
            put(handlers::share_review::add_sender).delete(handlers::share_review::remove_sender),
        )
        .route("/api/v1/shared", get(drive_handlers::shared))
        .route(
            "/api/v1/silicons/{silicon}/allowed-accounts",
            get(drive_handlers::allowances),
        )
        .route(
            "/api/v1/silicons/{silicon}/allowed-accounts/{account}",
            put(drive_handlers::allow).delete(drive_handlers::disallow),
        )
}

fn organization_routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/organizations", get(handlers::organizations::list))
        .route(
            "/api/v1/organizations/{org}",
            get(handlers::organizations::show),
        )
        .route(
            "/api/v1/organizations/{org}/actions",
            post(handlers::organizations::action),
        )
}

fn ordinary_routes() -> Router<AppState> {
    Router::new()
        .merge(sharing_routes())
        .merge(drive_routes())
        .merge(location_routes())
        .route(
            delegated_upload::RESERVE_PATH,
            post(delegated_upload::reserve),
        )
        .route(
            delegated_upload::COMMIT_PATH,
            post(delegated_upload::commit),
        )
        .route(
            delegated_upload::STATUS_PATH,
            post(delegated_upload::status),
        )
        .route(
            delegated_upload::CANCEL_PATH,
            post(delegated_upload::cancel),
        )
        .route(
            delegated::CREATE_FOLDER_PATH,
            post(delegated::create_folder),
        )
        .route(delegated::LIST_ENTRIES_PATH, post(delegated::list_entries))
        .route(delegated::READ_FILE_PATH, post(delegated::read_file))
        .route(delegated::TRASH_ENTRY_PATH, post(delegated::trash_entry))
        .route("/health", get(system::health))
        .route("/healthz", get(system::healthz))
        .route("/readyz", get(system::ready))
        .route("/api/version", get(system::version))
        .route("/api/v1/version", get(system::version))
        .route("/api/v1/accounts", get(accounts::discovery))
        .route("/api/v1/me", get(accounts::me))
        .merge(organization_routes())
        .route(
            "/api/v1/entries",
            get(entries::list_entries).post(entries::create_folder),
        )
        .route(
            "/api/v1/entries/{entry_id}",
            get(entries::get_entry)
                .patch(entries::update_entry)
                .delete(entries::delete_entry),
        )
        .route(
            "/api/v1/entries/{entry_id}/permissions",
            get(permissions::list_permissions).post(permissions::grant_permission),
        )
        .route(
            "/api/v1/entries/{entry_id}/permissions/{grant_id}",
            delete(permissions::revoke_permission),
        )
        .route(
            "/api/v1/permissions/effective",
            post(permissions::inspect_permissions),
        )
        .route("/api/v1/search", get(entries::search))
        .route("/api/v1/entries/{entry_id}/preview", get(entries::preview))
        .route("/api/v1/reports", post(reports::submit))
        .route(
            "/api/v1/notifications",
            get(notifications::list_notifications),
        )
        .route(
            "/api/v1/notifications/read",
            post(notifications::read_notifications),
        )
        .route(
            "/api/v1/entries/{entry_id}/content",
            get(content::read_content),
        )
        .route(
            "/api/v1/entries/{entry_id}/download",
            get(content::download_content),
        )
        .route(
            "/api/v1/entries/{entry_id}/activity",
            get(entries::entry_activity),
        )
        .route(
            "/api/v1/entries/{entry_id}/versions",
            get(content::list_versions),
        )
        .route(
            "/api/v1/entries/{entry_id}/self-destruct",
            delete(entries::make_permanent),
        )
        .route("/api/v1/usage", get(usage::organization_usage))
        .route("/api/v1/usage/storage", get(usage::storage_usage))
        .route("/api/v1/bin", get(entries::list_bin))
        .route(
            "/api/v1/bin/{entry_id}/restore",
            post(entries::restore_bin_entry),
        )
}

fn upload_control_routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/storage/configuration",
            put(content::configure_storage),
        )
        .route("/api/v1/uploads/direct", post(content::direct_upload))
        .route("/api/v1/uploads/tickets", post(content::upload_ticket))
        .merge(
            Router::new()
                .route(delegated_upload::PARTS_PATH, post(delegated_upload::parts))
                .layer(any_page()),
        )
}

/// Lets a sibling app's page send bytes here itself. Its capability is the only
/// authority: no cookie or account credential is read on these routes.
fn any_page() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::POST, Method::PUT])
        .allow_headers([
            header::CONTENT_TYPE,
            HeaderName::from_static(delegated_upload::CAPABILITY_HEADER),
        ])
        .max_age(Duration::from_hours(24))
}

/// Lets the pages of Briefcase's own website, and no other origin, send a file
/// here with an upload ticket. No cookie or access token is asked for or allowed.
fn website_page(website: &url::Url) -> CorsLayer {
    let website = website.origin().ascii_serialization();
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _| {
            origin.as_bytes() == website.as_bytes()
        }))
        .allow_methods([Method::POST])
        .allow_headers([
            header::CONTENT_TYPE,
            HeaderName::from_static("idempotency-key"),
            HeaderName::from_static(upload_ticket::TICKET_HEADER),
        ])
        .max_age(Duration::from_hours(24))
}

fn with_deadline(routes: Router<AppState>, timeout: Duration) -> Router<AppState> {
    routes.layer(axum_middleware::from_fn(move |request, next| async move {
        middleware::enforce_timeout(timeout, request, next).await
    }))
}

fn sensitive_request_headers() -> [HeaderName; 6] {
    [
        header::AUTHORIZATION,
        header::COOKIE,
        HeaderName::from_static("x-accounts-signature"),
        HeaderName::from_static("idempotency-key"),
        HeaderName::from_static("x-briefcase-upload-capability"),
        HeaderName::from_static(upload_ticket::TICKET_HEADER),
    ]
}

async fn not_found() -> crate::error::AppError {
    crate::error::AppError::NotFound
}

#[cfg(test)]
mod accounts_tests;
#[cfg(test)]
mod archive_tests;
#[cfg(test)]
mod delegation_tests;
#[cfg(test)]
mod direct_tests;
#[cfg(test)]
mod drive_access_tests;
#[cfg(test)]
mod drives_tests;
#[cfg(test)]
mod locations_tests;
#[cfg(test)]
pub(crate) mod memory_store;
#[cfg(test)]
mod organizations_tests;
#[cfg(test)]
mod render_tests;
#[cfg(test)]
pub(crate) mod tests;

#[cfg(test)]
mod people_tests;
#[cfg(test)]
mod shutdown_tests;
