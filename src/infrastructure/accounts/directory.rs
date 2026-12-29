//! The account cache and the custodian rule, backed by Silicon Accounts.
//!
//! Every authenticated request passes through here: the credential is
//! verified, the account is recorded (or refused because its sign-ins ended),
//! and callers that name other accounts by `c:`/`si:` id get them resolved to
//! uuids. Custodian facts come from the cache, refreshed by lookups (budgeted)
//! and by `silicon.custodian_changed` webhooks.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use silicon_accounts_client::{
    AccountForApp, AccountKind, AccountSummary, ProofKind, ProofVerification, WebhookEvent,
    WebhookPayload,
};
use time::OffsetDateTime;

use super::{AccountsError, AccountsGateway, Introspection};
use crate::{
    config::{AccountsSettings, ProofIssuers},
    domain::{
        account::{
            AccountUuid, Actor, Credential, CustodyFacts, PublicId, is_account_uuid,
            is_custodian_of, same_circle,
        },
        actor::ActorKind,
    },
    error::AppError,
    infrastructure::postgres::accounts::{
        AccountChange, AccountRecord, AccountSnapshot, AccountStatus, AccountStore, TokenSighting,
        WebhookDelivery, WebhookOutcome,
    },
};

/// Where the owner segment of a permanent address (`/c:ada/notes/a.md`)
/// leads.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DriveOwner {
    /// The drive of the account with this uuid.
    Drive(String),
    /// The id used to belong to this account, which goes by `id` now: the
    /// address moved with it.
    Moved {
        /// The account's uuid.
        uuid: String,
        /// Its current public id.
        id: String,
    },
    /// No account: the address leads nowhere.
    Unknown,
}

/// Verified identities, the account cache, and the custodian rule.
pub struct AccountDirectory {
    gateway: Arc<AccountsGateway>,
    store: AccountStore,
    ttl: Duration,
    proof_issuers: ProofIssuers,
    /// When this copy last asked for the email of a Carbon that has none here.
    emails_asked: Mutex<HashMap<String, Instant>>,
}

impl std::fmt::Debug for AccountDirectory {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AccountDirectory")
            .field("gateway", &self.gateway)
            .field("ttl", &self.ttl)
            .finish_non_exhaustive()
    }
}

impl AccountDirectory {
    /// Combines the gateway and the cache.
    #[must_use]
    pub fn new(
        gateway: Arc<AccountsGateway>,
        store: AccountStore,
        settings: &AccountsSettings,
    ) -> Self {
        Self {
            gateway,
            store,
            ttl: settings.account_cache_ttl,
            proof_issuers: settings.proof_issuers.clone(),
            emails_asked: Mutex::default(),
        }
    }

    /// The Silicon Accounts gateway.
    #[must_use]
    pub fn gateway(&self) -> &AccountsGateway {
        &self.gateway
    }

    /// The account cache.
    #[must_use]
    pub const fn store(&self) -> &AccountStore {
        &self.store
    }

    async fn refuse_retired_uuid(&self, uuid: &AccountUuid) -> Result<(), AppError> {
        if self
            .store
            .retired_uuid(uuid.as_str())
            .await
            .map_err(database_error)?
        {
            return Err(AppError::unauthorized(
                "account_uuid_migrated",
                "This Accounts identity was migrated. Sign in again to use its canonical UUID.",
            ));
        }
        Ok(())
    }

    /// Verifies a Silicon Accounts access token and records the account.
    ///
    /// Every call confirms the token's class, app and current status with
    /// Silicon Accounts, including reads and uploads from interfaces.
    ///
    /// # Errors
    ///
    /// Returns a 401 with the exact reason for an invalid, revoked or deleted
    /// account's token, and 503 when Silicon Accounts cannot be reached for a
    /// check that needs it.
    pub async fn authenticate_token(&self, token: &str) -> Result<Actor, AppError> {
        self.authenticate(token, true).await
    }

    pub(crate) async fn authenticate(&self, token: &str, live: bool) -> Result<Actor, AppError> {
        let claims = self.gateway.verify_access_token(token).await?;
        let uuid = AccountUuid::new(claims.sub.clone()).map_err(|_| {
            AppError::unauthorized(
                "token_invalid_subject",
                "The access token's `sub` is not a Silicon Accounts uuid. Sign in again with Silicon Accounts.",
            )
        })?;
        let kind = claims.kind.map(actor_kind).ok_or_else(|| {
            AppError::unauthorized(
                "token_missing_kind",
                "The access token has no `kind` claim, so Briefcase cannot tell a Carbon from a Silicon. Sign in again with Silicon Accounts.",
            )
        })?;
        self.refuse_retired_uuid(&uuid).await?;
        let issued_at = claims
            .iat
            .and_then(|seconds| OffsetDateTime::from_unix_timestamp(seconds).ok())
            .ok_or_else(|| {
                AppError::unauthorized(
                    "token_missing_iat",
                    "The access token has no `iat` claim, so Briefcase cannot check it against sign-outs. Sign in again with Silicon Accounts.",
                )
            })?;
        match self.gateway.check(token, live).await? {
            Introspection::Active { subject } if subject.as_deref() == Some(uuid.as_str()) => {}
            _ => {
                return Err(AppError::unauthorized(
                    "token_revoked",
                    "Silicon Accounts did not confirm an active Briefcase access token for this account. Sign in again and send its access_token, not a refresh token or another app's token.",
                ));
            }
        }
        let record = self
            .store
            .observe_token(TokenSighting {
                uuid: uuid.as_str(),
                kind,
                public_id: claims.id.as_deref(),
                issued_at,
            })
            .await
            .map_err(database_error)?;
        refuse_ended(&record, issued_at)?;
        if kind == ActorKind::Silicon && record.custodian_uuid.is_none() {
            // Learn the custodian now, so the custodian rule has it; a failure
            // only delays that until the next lookup or webhook.
            if let Err(error) = self.refresh(&uuid).await {
                tracing::warn!(
                    event = "accounts_custodian_lookup_failed",
                    error = %error,
                    "could not look up a Silicon's custodian"
                );
            }
        }
        if kind == ActorKind::Carbon
            && record.email.is_none()
            && shares_email(claims.scope.as_deref())
            && self.may_ask_for_email(uuid.as_str())
        {
            self.learn_email(token).await;
        }
        Ok(Actor {
            uuid,
            kind,
            id: claims.id,
            credential: Credential::AccessToken {
                token_family: claims.fid,
                membership_id: claims.mid,
                scope: claims.scope,
                issued_at: claims.iat,
            },
        })
    }

    /// Reads the email a Carbon shared when it signed in, so that mail about
    /// shares reaches it. Any request does this, because the website never asks
    /// for `/me`. A failure only delays it.
    async fn learn_email(&self, token: &str) {
        let learned = match self.gateway.userinfo(token).await {
            Ok(info) => self
                .store
                .apply_snapshot(&snapshot_from_account(&info.account, true))
                .await
                .map(drop)
                .map_err(database_error),
            Err(error) => Err(error.into()),
        };
        if let Err(error) = learned {
            tracing::warn!(
                event = "accounts_email_lookup_failed",
                error = %error,
                "could not read the email a Carbon shared"
            );
        }
    }

    /// Whether to ask now: once per cache lifetime, for a Carbon may share its
    /// email and still have none.
    fn may_ask_for_email(&self, uuid: &str) -> bool {
        let mut asked = self
            .emails_asked
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        asked.retain(|_, at| at.elapsed() < self.ttl);
        if asked.contains_key(uuid) {
            return false;
        }
        asked.insert(uuid.to_owned(), Instant::now());
        true
    }

    /// Verifies a User verification proof another app sent for `scope`.
    ///
    /// # Errors
    ///
    /// Returns 401 `proof_invalid` for a proof Silicon Accounts does not
    /// confirm, 403 with the exact reason when the proof is valid but may not
    /// do this (wrong kind, missing scope, issuer not allowed, account
    /// deleted or its access removed), and 503 when the check failed.
    pub async fn authenticate_proof(&self, token: &str, scope: &str) -> Result<Actor, AppError> {
        let ProofVerification::Valid(proof) = self.gateway.verify_proof(token).await? else {
            return Err(invalid_proof());
        };
        if proof.receiving_app.app_id != self.gateway.app_id() {
            return Err(invalid_proof());
        }
        let issuer = proof.issuing_app.app_id.clone();
        if proof.kind != ProofKind::UserVerification {
            return Err(AppError::refused(
                "proof_kind_not_accepted",
                format!(
                    "Briefcase acts only for an account, but {issuer} sent an App verification proof. Send a User verification proof for the account."
                ),
            ));
        }
        if !proof.scopes.iter().any(|granted| granted == scope) {
            return Err(AppError::refused(
                "proof_scope_missing",
                format!(
                    "The proof from {issuer} does not carry the scope `{scope}` this route requires. Ask for a proof with that scope."
                ),
            ));
        }
        if !self.proof_issuers.allows(scope, &issuer) {
            return Err(AppError::refused(
                "proof_issuer_not_allowed",
                format!(
                    "{issuer} may not use `{scope}` at Briefcase. Briefcase's operator lists the apps allowed for each scope in BRIEFCASE_PROOF_ISSUERS."
                ),
            ));
        }
        let user = proof.user.as_ref().ok_or_else(invalid_proof)?;
        let uuid = AccountUuid::new(user.uuid.clone()).map_err(|_| invalid_proof())?;
        self.refuse_retired_uuid(&uuid).await?;
        let record = match user.kind {
            Some(kind) => self
                .store
                .observe_account(uuid.as_str(), actor_kind(kind), Some(user.id.as_str()))
                .await
                .map_err(database_error)?,
            None => self.record(&uuid).await?,
        };
        match record.status {
            AccountStatus::Active => {}
            AccountStatus::Deleted => {
                return Err(AppError::refused(
                    "account_deleted",
                    "The account this proof acts for was deleted at Silicon Accounts.",
                ));
            }
            AccountStatus::AccessRemoved => {
                return Err(AppError::refused(
                    "account_access_removed",
                    format!(
                        "{} removed Briefcase's access, so no app can act for it here until it signs in to Briefcase again.",
                        display_id(&record)
                    ),
                ));
            }
        }
        Ok(Actor {
            uuid,
            kind: record.kind,
            id: (!user.id.is_empty()).then(|| user.id.clone()),
            credential: Credential::Proof {
                first_party: self.proof_issuers.is_first_party(&issuer),
                issuing_app: issuer,
                proof_id: proof.proof_id.clone(),
                scope: scope.to_owned(),
            },
        })
    }

    /// Returns the cached account, looking it up when Briefcase has never
    /// seen it.
    ///
    /// # Errors
    ///
    /// Returns 422 `unknown_account` when Silicon Accounts has no such
    /// account, or the lookup error.
    pub async fn record(&self, uuid: &AccountUuid) -> Result<AccountRecord, AppError> {
        self.refuse_retired_uuid(uuid).await?;
        if let Some(record) = self
            .store
            .find(uuid.as_str())
            .await
            .map_err(database_error)?
        {
            return Ok(record);
        }
        self.refresh(uuid)
            .await?
            .ok_or_else(|| unknown_account(uuid.as_str()))
    }

    /// Returns who an account is for the custodian rule.
    ///
    /// Carbons never change; a Silicon's custodian is refreshed by lookup when
    /// unknown or older than the cache lifetime (webhooks keep it current in
    /// between). A failed refresh falls back to the cached custodian.
    ///
    /// # Errors
    ///
    /// Returns 422 `unknown_account` for an account Silicon Accounts does not
    /// know, or the lookup error when nothing is cached.
    pub async fn custody(&self, uuid: &AccountUuid) -> Result<CustodyFacts, AppError> {
        let cached = self
            .store
            .find(uuid.as_str())
            .await
            .map_err(database_error)?;
        let fresh = cached.as_ref().is_some_and(|record| {
            record.kind == ActorKind::Carbon
                || (record.custodian_uuid.is_some() && self.is_fresh(record))
        });
        let record = if fresh {
            cached
        } else {
            match self.refresh(uuid).await {
                Ok(Some(record)) => Some(record),
                Ok(None) => cached,
                Err(error) if cached.is_some() => {
                    tracing::warn!(
                        event = "accounts_custody_refresh_failed",
                        error = %error,
                        "using the cached custodian"
                    );
                    cached
                }
                Err(error) => return Err(error),
            }
        };
        let record = record.ok_or_else(|| unknown_account(uuid.as_str()))?;
        Ok(CustodyFacts {
            uuid: uuid.clone(),
            kind: record.kind,
            custodian: record
                .custodian_uuid
                .and_then(|custodian| AccountUuid::new(custodian).ok()),
        })
    }

    /// Returns whether two accounts share a custodian circle.
    ///
    /// # Errors
    ///
    /// Propagates [`AccountDirectory::custody`] errors.
    pub async fn same_circle(
        &self,
        left: &AccountUuid,
        right: &AccountUuid,
    ) -> Result<bool, AppError> {
        if left == right {
            return Ok(true);
        }
        let (left, right) = (self.custody(left).await?, self.custody(right).await?);
        Ok(same_circle(&left, &right))
    }

    /// Returns whether `carbon` is the custodian of `silicon`.
    ///
    /// # Errors
    ///
    /// Propagates [`AccountDirectory::custody`] errors.
    pub async fn is_custodian_of(
        &self,
        carbon: &AccountUuid,
        silicon: &AccountUuid,
    ) -> Result<bool, AppError> {
        Ok(is_custodian_of(carbon, &self.custody(silicon).await?))
    }

    /// The cached Silicons an account looks after.
    ///
    /// # Errors
    ///
    /// Returns the database error.
    pub async fn custodial_silicons(
        &self,
        carbon: &AccountUuid,
    ) -> Result<Vec<AccountRecord>, AppError> {
        self.store
            .custodial_silicons(carbon.as_str())
            .await
            .map_err(database_error)
    }

    /// Looks up a few Silicons Briefcase knows without their custodian, so
    /// a custodian finds their drives before the Silicons come back. The
    /// cutover records every linked Silicon this way; a Silicon's own first
    /// request, a lookup or `silicon.custodian_changed` would teach it too.
    /// Failures only delay it: each account is asked at most once per cache
    /// lifetime.
    pub async fn learn_unknown_custodians(&self) {
        const BATCH: i64 = 10;
        let ttl = time::Duration::try_from(self.ttl).unwrap_or(time::Duration::MAX);
        let stale_before = OffsetDateTime::now_utc() - ttl;
        let unknown = match self
            .store
            .silicons_without_custodian(stale_before, BATCH)
            .await
        {
            Ok(unknown) => unknown,
            Err(error) => {
                tracing::warn!(event = "unknown_custodians_query_failed", error = %error, "could not list Silicons without a custodian");
                return;
            }
        };
        for uuid in unknown {
            let Ok(account) = AccountUuid::new(uuid.clone()) else {
                continue;
            };
            match self.refresh(&account).await {
                Ok(Some(_)) => {}
                Ok(None) => {
                    if let Err(error) = self.store.touch(&uuid).await {
                        tracing::warn!(event = "account_touch_failed", error = %error, "could not record a lookup");
                    }
                }
                Err(error) => {
                    tracing::warn!(event = "accounts_custodian_lookup_failed", error = %error, "could not look up a Silicon's custodian");
                    break;
                }
            }
        }
    }

    /// Returns whether `sharer` may share with `recipient`.
    ///
    /// A restricted recipient accepts its custodian circle and its current saved contacts.
    ///
    /// # Errors
    ///
    /// Propagates [`AccountDirectory::custody`] and database errors.
    pub(crate) async fn may_share_with(
        &self,
        sharer: &AccountUuid,
        recipient: &AccountRecord,
        contacts: Option<&crate::infrastructure::contacts::ContactsGateway>,
    ) -> Result<bool, AppError> {
        if recipient.accept_shares_from_anyone {
            return Ok(true);
        }
        let owner = AccountUuid::new(recipient.uuid.clone())
            .map_err(|error| AppError::unprocessable("invalid_account_id", error.to_string()))?;
        if self.same_circle(sharer, &owner).await?
            || self
                .store
                .review_sender_allowed(owner.as_str(), sharer.as_str())
                .await
                .map_err(database_error)?
        {
            return Ok(true);
        }
        contacts
            .ok_or(AppError::DependencyUnavailable {
                dependency: "silicon_contacts",
            })?
            .is_saved_sender(self.gateway(), owner.as_str(), sharer.as_str())
            .await
    }

    /// Returns whether `caller` owns the account or is its Silicon custodian.
    ///
    /// # Errors
    ///
    /// Propagates [`AccountDirectory::custody`] errors.
    pub async fn manages_account(
        &self,
        caller: &AccountUuid,
        owner: &AccountUuid,
    ) -> Result<bool, AppError> {
        if caller == owner {
            return Ok(true);
        }
        Ok(is_custodian_of(caller, &self.custody(owner).await?))
    }

    /// The accounts a Silicon lets share with it, with when they were allowed.
    ///
    /// # Errors
    ///
    /// Returns the database error.
    pub async fn allowed_sharers(
        &self,
        silicon: &AccountUuid,
    ) -> Result<Vec<(AccountRecord, OffsetDateTime)>, AppError> {
        self.store
            .allowed_sharers(silicon.as_str())
            .await
            .map_err(database_error)
    }

    /// Lets `account` share with `silicon`. Returns whether it was new.
    ///
    /// # Errors
    ///
    /// Returns the database error.
    pub async fn allow_sharer(
        &self,
        silicon: &AccountUuid,
        account: &AccountUuid,
        allowed_by: &AccountUuid,
    ) -> Result<bool, AppError> {
        self.store
            .allow_sharer(silicon.as_str(), account.as_str(), allowed_by.as_str())
            .await
            .map_err(database_error)
    }

    /// Stops letting `account` share with `silicon`. Returns whether it had
    /// been allowed.
    ///
    /// # Errors
    ///
    /// Returns the database error.
    pub async fn disallow_sharer(
        &self,
        silicon: &AccountUuid,
        account: &AccountUuid,
    ) -> Result<bool, AppError> {
        self.store
            .disallow_sharer(silicon.as_str(), account.as_str())
            .await
            .map_err(database_error)
    }

    /// Resolves a `c:`/`si:` id (or a uuid) a caller named to an active
    /// account.
    ///
    /// # Errors
    ///
    /// Returns 422 `invalid_account_id` for text that is neither, 422
    /// `unknown_account` when no account has that id, and 422
    /// `account_inactive` for a deleted, unclaimed or pending account.
    pub async fn resolve(&self, input: &str) -> Result<AccountRecord, AppError> {
        let record = if is_account_uuid(input) {
            let uuid = AccountUuid::new(input).map_err(|error| {
                AppError::unprocessable("invalid_account_id", error.to_string())
            })?;
            self.record(&uuid).await?
        } else {
            let id = PublicId::parse(input).map_err(|error| {
                AppError::unprocessable("invalid_account_id", error.to_string())
            })?;
            self.resolve_public_id(&id).await?
        };
        if record.status == AccountStatus::Deleted {
            return Err(AppError::unprocessable(
                "account_inactive",
                format!("{input} is a deleted account; it cannot be shared with."),
            ));
        }
        Ok(record)
    }

    /// Resolves the owner segment of a permanent address: an account uuid,
    /// or a `c:`/`si:` id.
    ///
    /// Silicon Accounts tells Briefcase about every id change by webhook, so
    /// a fresh cached holder of the id answers without a lookup (permanent
    /// addresses are opened far more often than recipients are named). An id
    /// nobody holds any more leads to the account that gave it up, by its
    /// current id ([`DriveOwner::Moved`]). An id someone else took since
    /// leads to that account's drive: the id belongs to its current holder.
    ///
    /// # Errors
    ///
    /// Returns the database error, or the lookup error when Silicon Accounts
    /// cannot answer and nothing usable is cached.
    pub async fn drive_owner(&self, segment: &str) -> Result<DriveOwner, AppError> {
        if is_account_uuid(segment) {
            return Ok(DriveOwner::Drive(segment.to_owned()));
        }
        let Ok(id) = PublicId::parse(segment) else {
            return Ok(DriveOwner::Unknown);
        };
        let cached = self
            .store
            .find_by_public_id(id.as_str())
            .await
            .map_err(database_error)?;
        if let [record] = cached.as_slice()
            && self.is_fresh(record)
        {
            return Ok(DriveOwner::Drive(record.uuid.clone()));
        }
        match self.gateway.lookup_by_id(id.as_str()).await {
            Ok(Some(summary)) => {
                let record = self
                    .store
                    .apply_snapshot(&snapshot_from_summary(&summary))
                    .await
                    .map_err(database_error)?;
                Ok(if record.status == AccountStatus::Deleted {
                    DriveOwner::Unknown
                } else {
                    DriveOwner::Drive(record.uuid)
                })
            }
            Ok(None) => self.moved_from(&id).await,
            Err(
                error @ (AccountsError::RateLimited { .. } | AccountsError::Unavailable { .. }),
            ) => match cached.first() {
                Some(record) => {
                    tracing::warn!(
                        event = "accounts_lookup_fell_back_to_cache",
                        error = %error,
                        "resolved a permanent address's owner from the cache"
                    );
                    Ok(DriveOwner::Drive(record.uuid.clone()))
                }
                None => Err(error.into()),
            },
            Err(error) => Err(error.into()),
        }
    }

    /// The account that gave up `id`, by the id it uses now.
    async fn moved_from(&self, id: &PublicId) -> Result<DriveOwner, AppError> {
        let Some(uuid) = self
            .store
            .former_holder(id.as_str())
            .await
            .map_err(database_error)?
        else {
            return Ok(DriveOwner::Unknown);
        };
        let account = AccountUuid::new(uuid.clone()).map_err(|_| AppError::Internal {
            category: "account_uuid",
        })?;
        // The cache can still list the old id when the change arrived only
        // as history; ask Silicon Accounts for the account's id now.
        let current = match self.store.find(&uuid).await.map_err(database_error)? {
            Some(record) if record.public_id.as_deref() != Some(id.as_str()) => Some(record),
            _ => self.refresh(&account).await?,
        };
        Ok(match current {
            Some(record) if record.status != AccountStatus::Deleted => match record.public_id {
                Some(current) if current != id.as_str() => DriveOwner::Moved { uuid, id: current },
                _ => DriveOwner::Unknown,
            },
            _ => DriveOwner::Unknown,
        })
    }

    /// The current public id of each listed account Briefcase knows one for,
    /// keyed by uuid: the owner segment of its drive's permanent addresses.
    ///
    /// # Errors
    ///
    /// Returns the database error.
    pub async fn labels(
        &self,
        uuids: &[String],
    ) -> Result<std::collections::BTreeMap<String, String>, AppError> {
        self.store.public_ids(uuids).await.map_err(database_error)
    }

    /// Public ids move between accounts (an id given up can be taken by
    /// someone else), so naming a recipient asks Silicon Accounts first. The
    /// cache answers only when Silicon Accounts cannot (budget spent or
    /// unreachable) and it holds exactly one fresh account for the id.
    async fn resolve_public_id(&self, id: &PublicId) -> Result<AccountRecord, AppError> {
        let looked_up = match self.gateway.lookup_by_id(id.as_str()).await {
            Ok(found) => found,
            Err(
                error @ (AccountsError::RateLimited { .. } | AccountsError::Unavailable { .. }),
            ) => {
                let cached = self
                    .store
                    .find_by_public_id(id.as_str())
                    .await
                    .map_err(database_error)?;
                if let [record] = cached.as_slice()
                    && self.is_fresh(record)
                {
                    tracing::warn!(
                        event = "accounts_lookup_fell_back_to_cache",
                        error = %error,
                        "resolved an account id from the cache"
                    );
                    return Ok(record.clone());
                }
                return Err(error.into());
            }
            Err(error) => return Err(error.into()),
        };
        match looked_up {
            Some(summary) => {
                require_active(&summary, id.as_str())?;
                self.store
                    .apply_snapshot(&snapshot_from_summary(&summary))
                    .await
                    .map_err(database_error)
            }
            None => Err(AppError::unprocessable(
                "unknown_account",
                format!(
                    "No Carbon or Silicon has the id {id} at Silicon Accounts. Check the spelling; ids look like c:ada or si:scout."
                ),
            )),
        }
    }

    /// Returns the account's own cached profile, refreshed from Silicon
    /// Accounts with its token when missing or stale.
    ///
    /// # Errors
    ///
    /// Returns the database error, or a lookup error when nothing is cached.
    pub async fn profile(
        &self,
        actor: &Actor,
        access_token: Option<&str>,
    ) -> Result<AccountRecord, AppError> {
        let cached = self
            .store
            .find(actor.uuid.as_str())
            .await
            .map_err(database_error)?;
        let stale = cached
            .as_ref()
            .is_none_or(|record| record.display_name.is_none() || !self.is_fresh(record));
        if stale && let Some(token) = access_token {
            match self.gateway.userinfo(token).await {
                Ok(info) => {
                    let shared_email = shares_email(actor.scope());
                    return self
                        .store
                        .apply_snapshot(&snapshot_from_account(&info.account, shared_email))
                        .await
                        .map_err(database_error);
                }
                Err(error) => tracing::warn!(
                    event = "accounts_userinfo_failed",
                    error = %error,
                    "serving the cached profile"
                ),
            }
        }
        match cached {
            Some(record) => Ok(record),
            None => self.record(&actor.uuid).await,
        }
    }

    /// Applies one verified webhook delivery.
    ///
    /// # Errors
    ///
    /// Returns 400 when a verified body names an invalid account, and the
    /// database error otherwise (Silicon Accounts then retries).
    pub async fn apply_webhook(&self, event: &WebhookEvent) -> Result<WebhookOutcome, AppError> {
        let delivery = delivery_from_event(event)?;
        let outcome = self
            .store
            .apply_webhook(&delivery)
            .await
            .map_err(database_error)?;
        Ok(outcome)
    }

    async fn refresh(&self, uuid: &AccountUuid) -> Result<Option<AccountRecord>, AppError> {
        match self.gateway.lookup(uuid.as_str()).await? {
            Some(summary) => self
                .store
                .apply_snapshot(&snapshot_from_summary(&summary))
                .await
                .map(Some)
                .map_err(database_error),
            None => Ok(None),
        }
    }

    fn is_fresh(&self, record: &AccountRecord) -> bool {
        let ttl = time::Duration::try_from(self.ttl).unwrap_or(time::Duration::MAX);
        record.refreshed_at + ttl > OffsetDateTime::now_utc()
    }
}

/// Whether the account let Briefcase know its email when it signed in.
fn shares_email(scope: Option<&str>) -> bool {
    scope.is_some_and(|scope| scope.split_whitespace().any(|item| item == "email"))
}

/// Refuses a token issued before the account's sign-ins ended.
fn refuse_ended(record: &AccountRecord, issued_at: OffsetDateTime) -> Result<(), AppError> {
    if record.status == AccountStatus::Deleted {
        return Err(AppError::unauthorized(
            "account_deleted",
            "This account was deleted at Silicon Accounts; Briefcase no longer serves it.",
        ));
    }
    if record
        .revoked_before
        .is_some_and(|revoked| issued_at <= revoked)
    {
        return Err(AppError::unauthorized(
            "token_revoked",
            "This access token was issued before the account's sign-in at Briefcase ended (it signed out, removed Briefcase's access, or its STK was rotated). Sign in again.",
        ));
    }
    Ok(())
}

fn require_active(summary: &AccountSummary, input: &str) -> Result<(), AppError> {
    match summary.status.as_str() {
        "active" | "" => Ok(()),
        status => Err(AppError::unprocessable(
            "account_inactive",
            format!(
                "{input} is not an active account at Silicon Accounts (its status is {status}); it cannot be shared with until it is active."
            ),
        )),
    }
}

fn delivery_from_event(event: &WebhookEvent) -> Result<WebhookDelivery, AppError> {
    let occurred_at = event.occurred_at.unwrap_or_else(OffsetDateTime::now_utc);
    let (account_uuid, change) = match &event.payload {
        WebhookPayload::AccountIdChanged(data) => (
            Some(data.uuid.clone()),
            AccountChange::IdChanged {
                kind: data.kind.map(actor_kind),
                old_id: data.old_id.clone(),
                new_id: data.new_id.clone(),
            },
        ),
        WebhookPayload::AccountUpdated(data) => (
            Some(data.uuid.clone()),
            data.account
                .as_ref()
                .map_or(AccountChange::Ignore, |account| {
                    let shared_email = account.email.is_some()
                        || data.changed.iter().any(|field| field == "email");
                    AccountChange::Updated(Box::new(snapshot_from_account(account, shared_email)))
                }),
        ),
        WebhookPayload::CustodianChanged(data) => (
            Some(data.uuid.clone()),
            data.to.as_ref().map_or(AccountChange::Ignore, |to| {
                AccountChange::CustodianChanged {
                    custodian_uuid: to.uuid.clone(),
                }
            }),
        ),
        WebhookPayload::MembershipSignedOut(data) => (
            Some(data.uuid.clone()),
            if data.reason.as_deref() == Some("app_revoked") {
                // Briefcase itself revoked one sign-in (a CLI logout or the
                // web's sign-out): the account's other sign-ins stay valid.
                AccountChange::Ignore
            } else {
                AccountChange::SignedOut
            },
        ),
        WebhookPayload::MembershipAccessRemoved(data) => {
            (Some(data.uuid.clone()), AccountChange::AccessRemoved)
        }
        WebhookPayload::AccountDeleted(data) => (Some(data.uuid.clone()), AccountChange::Deleted),
        _ => (None, AccountChange::Ignore),
    };
    if let Some(uuid) = &account_uuid
        && !is_account_uuid(uuid)
    {
        return Err(AppError::bad_request("webhook_invalid_account"));
    }
    if let AccountChange::CustodianChanged { custodian_uuid } = &change
        && !is_account_uuid(custodian_uuid)
    {
        return Err(AppError::bad_request("webhook_invalid_account"));
    }
    Ok(WebhookDelivery {
        event_id: event.event_id.clone(),
        event_type: event.event_type.clone(),
        occurred_at,
        account_uuid,
        change,
    })
}

fn snapshot_from_summary(summary: &AccountSummary) -> AccountSnapshot {
    AccountSnapshot {
        uuid: summary.uuid.clone(),
        kind: actor_kind(summary.kind),
        public_id: non_empty(&summary.id),
        display_name: non_empty(&summary.display_name),
        pfp_url: non_empty(&summary.pfp_url),
        email: None,
        custodian_uuid: summary
            .custodian
            .as_ref()
            .map(|custodian| custodian.uuid.clone()),
        remote_status: summary.status.clone(),
        version: None,
    }
}

fn snapshot_from_account(account: &AccountForApp, shared_email: bool) -> AccountSnapshot {
    AccountSnapshot {
        uuid: account.uuid.clone(),
        kind: actor_kind(account.kind),
        public_id: non_empty(&account.id),
        display_name: non_empty(&account.display_name),
        pfp_url: non_empty(&account.pfp_url),
        email: shared_email.then(|| account.email.clone()),
        custodian_uuid: account
            .custodian
            .as_ref()
            .map(|custodian| custodian.uuid.clone()),
        remote_status: "active".to_owned(),
        version: (account.version > 0).then_some(account.version),
    }
}

fn non_empty(value: &str) -> Option<String> {
    (!value.trim().is_empty()).then(|| value.to_owned())
}

const fn actor_kind(kind: AccountKind) -> ActorKind {
    match kind {
        AccountKind::Carbon => ActorKind::Carbon,
        AccountKind::Silicon => ActorKind::Silicon,
    }
}

fn display_id(record: &AccountRecord) -> &str {
    record.public_id.as_deref().unwrap_or(&record.uuid)
}

fn invalid_proof() -> AppError {
    AppError::unauthorized(
        "proof_invalid",
        "The proof is not valid for Briefcase right now: it is unknown, expired or revoked, it was issued for another app, or the account's sign-in at the issuing app ended. Ask the issuing app for a new proof.",
    )
}

fn unknown_account(uuid: &str) -> AppError {
    AppError::unprocessable(
        "unknown_account",
        format!("No Carbon or Silicon has the uuid {uuid} at Silicon Accounts."),
    )
}

#[allow(
    clippy::needless_pass_by_value,
    reason = "passed straight to Result::map_err"
)]
fn database_error(error: sqlx::Error) -> AppError {
    tracing::error!(event = "account_cache_failed", error = %error, "account cache query failed");
    AppError::Internal {
        category: "account_cache",
    }
}
