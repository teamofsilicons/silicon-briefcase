//! PostgreSQL connection management and tenant-scoped repository primitives.

pub mod accounts;
mod content;
mod drives;
pub use drives::SharedEntry;
mod group_sharing;
mod invitations;
pub mod link_identities;
mod metadata;
mod models;
mod quota;
pub mod rekey_accounts;
mod reports;
mod repository;
pub use reports::ReportReceipt;
mod self_destruct;
pub(crate) mod share_review;
pub(crate) mod sharing;

use std::str::FromStr as _;

use anyhow::{Context as _, bail};
use secrecy::ExposeSecret as _;
use sqlx::{
    PgPool, Postgres, Transaction,
    postgres::{PgConnectOptions, PgPoolOptions},
};

use crate::{
    application::context::ExecutionContext, config::DatabaseSettings, domain::actor::ActorKind,
};

pub use content::PostgresContentRepository;
pub use models::{
    AuditEventRow, EntryRow, EntryVersionRow, IdempotencyRecordRow, MultipartPartRow,
    MultipartUploadRow, OrganizationMemberRow, OrganizationRow, OrganizationStorageConfigRow,
    OrganizationTagRow, OutboxEventRow, PermissionGrantRow, SearchDocumentRow, WebhookReceiptRow,
};
pub use repository::{NewAuditEvent, NewOutboxEvent, PostgresRepository};

/// Request identity installed as transaction-local PostgreSQL settings.
///
/// Row-level security reads the organization setting. The remaining values are
/// available to repository code and database diagnostics without becoming
/// authorization inputs.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TenantContext {
    org_id: String,
    actor_type: &'static str,
    actor_id: String,
    origin_app_id: Option<String>,
    request_id: String,
    groups: Vec<String>,
}

impl TenantContext {
    /// Creates database context from verified request facts.
    #[must_use]
    pub fn from_execution(execution: &ExecutionContext) -> Self {
        let auth = execution.authorization();
        let actor_type = match auth.actor().kind() {
            ActorKind::Carbon => "carbon",
            ActorKind::Silicon => "silicon",
        };
        Self {
            org_id: auth.organization_id().as_str().to_owned(),
            actor_type,
            actor_id: auth.actor().id().as_str().to_owned(),
            origin_app_id: auth
                .originating_application()
                .map(|application_id| application_id.as_str().to_owned()),
            request_id: execution.request_id().to_owned(),
            groups: execution.organizations().groups.clone(),
        }
    }

    /// Creates an internal service context for one tenant, used where no
    /// account is acting (anonymous link reads, capability transfers).
    #[must_use]
    pub fn for_service(org_id: &str, request_id: impl Into<String>) -> Self {
        Self {
            org_id: org_id.to_owned(),
            actor_type: "service",
            actor_id: "briefcase".to_owned(),
            origin_app_id: None,
            request_id: request_id.into(),
            groups: Vec::new(),
        }
    }

    /// Returns the authoritative tenant identifier.
    #[must_use]
    pub fn org_id(&self) -> &str {
        &self.org_id
    }

    /// Returns the represented actor type in its database encoding.
    #[must_use]
    pub const fn actor_type(&self) -> &'static str {
        self.actor_type
    }

    /// Returns the represented actor identifier.
    #[must_use]
    pub fn actor_id(&self) -> &str {
        &self.actor_id
    }

    /// Returns the verified originating application, if any.
    #[must_use]
    pub fn origin_app_id(&self) -> Option<&str> {
        self.origin_app_id.as_deref()
    }

    /// Returns the request correlation identifier.
    #[must_use]
    pub fn request_id(&self) -> &str {
        &self.request_id
    }
}

/// The tests' shared database with every migration applied. The user of the tests is called like
/// our schema, so without a fixed path a second connection would look for the migrations elsewhere.
#[cfg(test)]
pub(crate) async fn test_pool(url: &str) -> anyhow::Result<PgPool> {
    let options = PgConnectOptions::from_str(url)?.options([("search_path", "public")]);
    let pool = PgPool::connect_with(options).await?;
    migrate(&pool).await?;
    Ok(pool)
}

/// Creates and verifies a bounded PostgreSQL pool.
///
/// # Errors
///
/// Returns an error if the URL is malformed, the database is unavailable, or
/// required connection settings cannot be installed.
pub async fn connect(
    settings: &DatabaseSettings,
    application_name: &str,
) -> anyhow::Result<PgPool> {
    let options = PgConnectOptions::from_str(settings.url.expose_secret())?
        .application_name(application_name);
    let statement_timeout_ms = i64::try_from(settings.statement_timeout.as_millis())?;

    let pool = PgPoolOptions::new()
        .max_connections(settings.max_connections.get())
        .min_connections(settings.min_connections)
        .acquire_timeout(settings.acquire_timeout)
        .idle_timeout(Some(std::time::Duration::from_secs(300)))
        .max_lifetime(Some(std::time::Duration::from_mins(30)))
        .test_before_acquire(true)
        .after_connect(move |connection, _metadata| {
            Box::pin(async move {
                // PostgreSQL's default search path starts with a schema named
                // after the connecting role, and one runtime role is named
                // `briefcase` — the same name as the application schema. Every
                // statement Briefcase issues is schema-qualified, so the path
                // is pinned to `public` to keep unqualified names (notably the
                // migration bookkeeping table) resolving to one fixed schema
                // no matter which role connects.
                sqlx::query("SELECT set_config('search_path', 'public', false)")
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("SELECT set_config('timezone', 'UTC', false)")
                    .execute(&mut *connection)
                    .await?;
                sqlx::query("SELECT set_config('statement_timeout', $1, false)")
                    .bind(statement_timeout_ms.to_string())
                    .execute(&mut *connection)
                    .await?;
                Ok(())
            })
        })
        .connect_with(options)
        .await?;

    Ok(pool)
}

/// Executes all embedded forward migrations.
///
/// This function is intended for the dedicated migration process, not API or
/// worker startup.
///
/// # Errors
///
/// Returns an error if migration locking or any migration statement fails.
pub async fn migrate(pool: &PgPool) -> anyhow::Result<()> {
    sqlx::migrate!("./migrations").run(pool).await?;
    Ok(())
}

/// Confirms that PostgreSQL can execute a trivial query.
pub async fn ready(pool: &PgPool) -> bool {
    sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(pool)
        .await
        .is_ok()
}

#[derive(Clone, Copy, Debug, sqlx::FromRow)]
struct RoleCapabilities {
    /// Superuser or `BYPASSRLS` itself.
    exempt: bool,
    /// May become a role that is, with `SET ROLE`.
    may_become_exempt: bool,
    /// Owns a table whose rules do not hold back its owner.
    owns_unforced_table: bool,
}

/// Verifies that an API connection cannot bypass tenant row-level security.
///
/// # Errors
///
/// Returns an error when the effective role cannot be inspected, has
/// superuser/`BYPASSRLS` authority, may take it, or owns a table whose rules do
/// not apply to its owner.
pub async fn verify_tenant_isolated_role(pool: &PgPool) -> anyhow::Result<()> {
    let capabilities = role_capabilities(pool).await?;
    if capabilities.exempt || capabilities.may_become_exempt {
        bail!("API database role must not be SUPERUSER or BYPASSRLS");
    }
    if capabilities.owns_unforced_table {
        bail!("API database role must not own tables whose row rules skip their owner");
    }
    Ok(())
}

/// Verifies that a worker connection can intentionally scan all tenants.
///
/// # Errors
///
/// Returns an error when the effective role cannot be inspected or lacks both
/// superuser and `BYPASSRLS` authority.
pub async fn verify_cross_tenant_role(pool: &PgPool) -> anyhow::Result<()> {
    let capabilities = role_capabilities(pool).await?;
    if !capabilities.exempt {
        bail!("worker database role requires SUPERUSER or BYPASSRLS");
    }
    Ok(())
}

async fn role_capabilities(pool: &PgPool) -> anyhow::Result<RoleCapabilities> {
    sqlx::query_as::<_, RoleCapabilities>(
        "SELECT own.rolsuper OR own.rolbypassrls AS exempt, \
                EXISTS ( \
                    SELECT 1 FROM pg_catalog.pg_roles AS other \
                     WHERE (other.rolsuper OR other.rolbypassrls) \
                       AND pg_catalog.pg_has_role(own.oid, other.oid, 'MEMBER') \
                ) AS may_become_exempt, \
                EXISTS ( \
                    SELECT 1 FROM pg_catalog.pg_class AS held \
                      JOIN pg_catalog.pg_namespace AS schema ON schema.oid = held.relnamespace \
                     WHERE schema.nspname = 'briefcase' AND held.relrowsecurity \
                       AND NOT held.relforcerowsecurity \
                       AND pg_catalog.pg_has_role(own.oid, held.relowner, 'USAGE') \
                ) AS owns_unforced_table \
           FROM pg_catalog.pg_roles AS own \
          WHERE own.rolname = current_user",
    )
    .fetch_optional(pool)
    .await
    .context("database role inspection failed")?
    .ok_or_else(|| anyhow::anyhow!("database role could not be resolved"))
}

/// Begins a transaction and installs request-local tenant identity for RLS.
///
/// Callers must perform all tenant table access through the returned
/// transaction. PostgreSQL automatically clears the settings on commit or
/// rollback, so pooled connections cannot retain authority from a prior
/// request.
///
/// # Errors
///
/// Returns an error when a connection cannot be acquired or transaction-local
/// settings cannot be installed.
pub async fn begin_tenant_transaction<'pool>(
    pool: &'pool PgPool,
    context: &TenantContext,
) -> Result<Transaction<'pool, Postgres>, sqlx::Error> {
    let mut transaction = pool.begin().await?;
    install_transaction_context(
        &mut transaction,
        context.org_id(),
        context.actor_type(),
        context.actor_id(),
        context.origin_app_id(),
        context.request_id(),
    )
    .await?;
    sqlx::query("SELECT set_config('briefcase.groups', $1, true)")
        .bind(
            serde_json::to_string(&context.groups)
                .map_err(|error| sqlx::Error::Protocol(error.to_string()))?,
        )
        .execute(&mut *transaction)
        .await?;
    Ok(transaction)
}

async fn install_transaction_context(
    transaction: &mut Transaction<'_, Postgres>,
    org_id: &str,
    actor_type: &str,
    actor_id: &str,
    origin_app_id: Option<&str>,
    request_id: &str,
) -> Result<(), sqlx::Error> {
    // `briefcase.testing_environment_id` is cleared explicitly: retained SQL
    // from the retired testing plane reads it, and it must never inherit a
    // value from an earlier transaction on a pooled connection.
    sqlx::query(
        "SELECT set_config('briefcase.org_id', $1, true), \
                set_config('briefcase.testing_environment_id', '', true), \
                set_config('briefcase.actor_type', $2, true), \
                set_config('briefcase.actor_id', $3, true), \
                set_config('briefcase.origin_app_id', $4, true), \
                set_config('briefcase.request_id', $5, true)",
    )
    .bind(org_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(origin_app_id.unwrap_or_default())
    .bind(request_id)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{verify_cross_tenant_role, verify_tenant_isolated_role};

    /// A pool whose statements run as `role`.
    async fn pool_as(admin: &sqlx::PgPool, role: &'static str) -> anyhow::Result<sqlx::PgPool> {
        Ok(sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .after_connect(move |connection, _| {
                Box::pin(async move {
                    sqlx::query("SELECT set_config('role', $1, false)")
                        .bind(role)
                        .execute(connection)
                        .await?;
                    Ok(())
                })
            })
            .connect_with((*admin.connect_options()).clone())
            .await?)
    }

    #[tokio::test]
    async fn only_a_user_the_row_rules_hold_for_may_serve_requests() -> anyhow::Result<()> {
        let Ok(url) = std::env::var("BRIEFCASE_TEST_DATABASE_URL") else {
            eprintln!("skipping: BRIEFCASE_TEST_DATABASE_URL is not set");
            return Ok(());
        };
        let admin = super::test_pool(&url).await?;
        let api = pool_as(&admin, "briefcase_api").await?;
        let worker = pool_as(&admin, "briefcase_worker").await?;
        verify_tenant_isolated_role(&api).await?;
        assert!(verify_cross_tenant_role(&api).await.is_err());
        verify_cross_tenant_role(&worker).await?;
        for powerful in [&worker, &admin] {
            assert!(verify_tenant_isolated_role(powerful).await.is_err());
        }
        Ok(())
    }
}

#[cfg(test)]
mod lifetime_tests;
#[cfg(test)]
mod v1_tests;
