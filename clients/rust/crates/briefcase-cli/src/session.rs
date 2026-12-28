//! The saved sign-in, refreshed single-flight and turned into a connected client.

use briefcase_client::{
    Client, Config, Error,
    accounts::{SignIn, SignInError, SignedIn},
    endpoints::{ACCOUNTS_BACKEND_URL, BRIEFCASE_BACKEND_URL, api_url},
};
use secrecy::ExposeSecret as _;
use time::{Duration, OffsetDateTime};

use crate::{
    cli::GlobalArgs,
    error::{CliError, Result, SIGN_IN, SIGN_IN_AGAIN},
    state::{Configuration, Credentials, Profile, StateDirectory, StoredAccount, StoredSession},
};

/// Keep using a token that cannot be refreshed right now only while it has this long left.
const GRACE: Duration = Duration::seconds(10);
/// An access token a command starts with is good for about this long at least.
pub const MIN_TOKEN_LIFE: std::time::Duration = std::time::Duration::from_secs(60);

/// Which profile and deployment a command uses.
pub struct Selection {
    /// The state directory.
    pub state: StateDirectory,
    /// The profile in use.
    pub profile: String,
    /// The Briefcase API URL in use (with a trailing slash).
    pub api_url: String,
    /// The Silicon Accounts URL in use (without a trailing slash).
    pub accounts_url: String,
}

/// Removes trailing slashes from a Silicon Accounts URL.
#[must_use]
pub fn normalize_accounts_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_owned()
}

/// Resolves the profile and the URLs: options and environment first, then the
/// saved profile, then the hosted defaults.
///
/// # Errors
///
/// Returns a state error when the state directory or its configuration cannot be read.
pub fn select(global: &GlobalArgs) -> Result<Selection> {
    let state = StateDirectory::locate()?;
    let configuration = state.configuration()?;
    Ok(selection_from(global, state, &configuration))
}

/// Like [`select`], with already-loaded state.
pub fn selection_from(
    global: &GlobalArgs,
    state: StateDirectory,
    configuration: &Configuration,
) -> Selection {
    let profile = global
        .profile
        .clone()
        .unwrap_or_else(|| configuration.current_profile.clone());
    let (api_url, accounts_url) = addresses(global, configuration.profiles.get(&profile));
    Selection {
        state,
        profile,
        api_url,
        accounts_url,
    }
}

/// The Briefcase API and the Silicon Accounts backend in use: the options and
/// the environment first, then what the profile saved, then the hosted ones.
#[must_use]
pub fn addresses(global: &GlobalArgs, saved: Option<&Profile>) -> (String, String) {
    let briefcase = global
        .briefcase_backend_url
        .as_deref()
        .or_else(|| saved?.briefcase_backend_url.as_deref())
        .unwrap_or(BRIEFCASE_BACKEND_URL);
    let accounts = global
        .accounts_backend_url
        .as_deref()
        .or_else(|| saved?.accounts_backend_url.as_deref())
        .unwrap_or(ACCOUNTS_BACKEND_URL);
    (api_url(briefcase), normalize_accounts_url(accounts))
}

/// The Briefcase API in use, also when the saved state cannot be read.
#[must_use]
pub fn selected_api_url(global: &GlobalArgs) -> String {
    select(global).map_or_else(|_| addresses(global, None).0, |selection| selection.api_url)
}

/// A connected client and who it acts as.
#[derive(Clone)]
pub struct Context {
    /// The Briefcase client, carrying the access token.
    pub client: Client,
    /// The profile in use.
    pub profile: String,
    /// The signed-in account; learned from Briefcase on first use with `--token`.
    account: Option<StoredAccount>,
}

impl Context {
    /// The signed-in account, when known without asking Briefcase.
    #[must_use]
    pub const fn account(&self) -> Option<&StoredAccount> {
        self.account.as_ref()
    }

    /// The signed-in account's uuid: the key of its own drive.
    ///
    /// # Errors
    ///
    /// Returns Briefcase's refusal when the token does not verify.
    pub async fn own_uuid(&mut self) -> Result<String> {
        if let Some(account) = &self.account {
            return Ok(account.uuid.clone());
        }
        let me = self.client.me().await?;
        let account = StoredAccount {
            uuid: me.uuid.clone(),
            id: me.id.clone().unwrap_or_default(),
            kind: me.kind,
            display_name: me.display_name.clone(),
            custodian: me.custodian,
        };
        self.account = Some(account);
        Ok(me.uuid)
    }
}

/// Connects with the saved sign-in (refreshed when needed) or `--token`.
///
/// # Errors
///
/// Returns `not_signed_in` (or why the sign-in ended), a refusal to send a
/// sign-in to another deployment than its own, a refresh failure, or a
/// contract mismatch.
pub async fn connect(global: &GlobalArgs) -> Result<Context> {
    let selection = select(global)?;
    if let Some(token) = global
        .token
        .as_deref()
        .filter(|token| !token.trim().is_empty())
    {
        let client = client(global, &selection.api_url, Some(token)).await?;
        return Ok(Context {
            client,
            profile: selection.profile,
            account: None,
        });
    }
    let session = usable_session(&selection, global).await?;
    let client = client(global, &session.api_url, Some(&session.access_token)).await?;
    Ok(Context {
        client,
        profile: selection.profile,
        account: Some(session.account),
    })
}

/// Builds a client for `api_url`, presenting `token` when given, checking the
/// contract first unless `--no-verify` or it was found compatible within a day.
///
/// # Errors
///
/// Returns a configuration error for an unusable URL, a transport error, or an
/// incompatible contract.
pub async fn client(global: &GlobalArgs, api_url: &str, token: Option<&str>) -> Result<Client> {
    let mut config =
        Config::new(api_url)?.with_user_agent(concat!("briefcase-cli/", env!("CARGO_PKG_VERSION")));
    if let Some(token) = token {
        config = config.with_token(token);
    }
    let state = StateDirectory::locate().ok();
    let checked = |state: &StateDirectory| state.contract_is_checked(api_url);
    if global.no_verify || state.as_ref().is_some_and(checked) {
        return Ok(Client::new_unchecked(config)?);
    }
    let client = Client::connect(config).await?;
    if let Some(state) = state {
        // Without it the next command only asks again.
        let _ = state.keep_contract_check(api_url);
    }
    Ok(client)
}

/// Makes the next command check the contract again after a failure that a
/// changed contract would explain.
pub fn recheck_contract(error: &CliError) {
    let suspicious = match error.refusal() {
        Some(Error::Protocol(_) | Error::Incompatible(_)) => true,
        Some(Error::Api(api)) => match api.status {
            400 | 405 | 406 | 410 | 415 | 422 => true,
            // An address the server does not know, rather than a missing entry.
            404 => api.request_id.is_none(),
            _ => false,
        },
        _ => false,
    };
    if suspicious && let Ok(state) = StateDirectory::locate() {
        state.forget_contract_checks();
    }
}

/// The profile's sign-in, refreshed single-flight when less than a minute is left.
///
/// # Errors
///
/// As [`connect`].
pub async fn usable_session(selection: &Selection, global: &GlobalArgs) -> Result<StoredSession> {
    let credentials = selection.state.credentials()?;
    let Some(session) = credentials.session(&selection.profile).cloned() else {
        return Err(not_signed_in(&selection.profile, &credentials));
    };
    check_binding(global, selection, &session)?;
    if !session.needs_refresh() {
        return Ok(session);
    }
    refresh(&selection.state, &selection.profile, false).await
}

/// Refuses to use a saved sign-in with other backends than the ones it was
/// made for: its tokens go to no other Briefcase and no other Silicon Accounts.
///
/// # Errors
///
/// Returns `sign_in_bound_elsewhere`: exit code 2 when this command named the
/// other address, 4 (sign in again) when the address of the profile changed.
pub fn check_binding(
    global: &GlobalArgs,
    selection: &Selection,
    session: &StoredSession,
) -> Result<()> {
    let (made_for, now) = if selection.api_url != session.api_url {
        (&session.api_url, &selection.api_url)
    } else if selection.accounts_url != normalize_accounts_url(&session.accounts_url) {
        (&session.accounts_url, &selection.accounts_url)
    } else {
        return Ok(());
    };
    let named_here =
        global.briefcase_backend_url.is_some() || global.accounts_backend_url.is_some();
    let (hint, exit) = if named_here {
        (
            "Sign in for that deployment under its own profile (`briefcase --briefcase-backend-url <url> --accounts-backend-url <url> login --save-as <name>`), or drop the option or environment variable.",
            2,
        )
    } else {
        (SIGN_IN_AGAIN, 4)
    };
    Err(CliError::refused(
        "sign_in_bound_elsewhere",
        format!(
            "The saved sign-in of profile {} is for {made_for}; it is never used with {now}.",
            selection.profile
        ),
        Some(hint.to_owned()),
        exit,
    ))
}

/// Refreshes a profile's sign-in under the credentials lock.
///
/// The file is read again once the lock is held: when another process
/// refreshed meanwhile, its pair is used and nothing is sent. Otherwise the
/// refresh token is presented once, and the new pair is saved before it is
/// used. A refused refresh token signs the profile out (and remembers why); a
/// Silicon Accounts that cannot be reached leaves the pair untouched and, while
/// the access token still has ten seconds, uses it.
///
/// # Errors
///
/// Returns `sign_in_ended`, `accounts_unreachable` or a state error.
pub async fn refresh(state: &StateDirectory, profile: &str, force: bool) -> Result<StoredSession> {
    let _lock = state.lock_credentials()?;
    let mut credentials = state.credentials()?;
    let Some(current) = credentials.session(profile).cloned() else {
        return Err(not_signed_in(profile, &credentials));
    };
    if !force && !current.needs_refresh() {
        return Ok(current);
    }
    let sign_in = SignIn::for_app(&current.accounts_url, &current.app_id)?;
    let started = OffsetDateTime::now_utc();
    match sign_in.refresh(&current.refresh_token).await {
        Ok(signed_in) => {
            let next = refreshed(&current, &signed_in, started)?;
            credentials.set_session(profile, next.clone());
            state.save_credentials(&credentials)?;
            Ok(next)
        }
        Err(SignInError::SignInEnded { description }) => {
            credentials.end_session(profile, "sign_in_ended", &description);
            state.save_credentials(&credentials)?;
            Err(CliError::SignIn(SignInError::SignInEnded { description }))
        }
        Err(error) if error.is_transient() && current.usable_for(GRACE) => {
            eprintln!(
                "briefcase: the sign-in could not be refreshed ({error}); its access token still works until {}",
                crate::render::timestamp(current.expires_at)
            );
            Ok(current)
        }
        Err(error) => Err(error.into()),
    }
}

/// The session after a refresh: the new pair, and the account as Silicon
/// Accounts describes it now.
fn refreshed(
    current: &StoredSession,
    signed_in: &SignedIn,
    started: OffsetDateTime,
) -> Result<StoredSession> {
    if signed_in.account.uuid != current.account.uuid {
        return Err(CliError::refused(
            "account_changed",
            format!(
                "Silicon Accounts refreshed the sign-in of {} as another account ({}); nothing was saved.",
                current.account.display_id(),
                signed_in.account.display_id()
            ),
            Some(SIGN_IN_AGAIN.to_owned()),
            4,
        ));
    }
    let refresh_token = signed_in
        .refresh_token
        .as_ref()
        .map(|token| token.expose_secret().to_owned())
        .ok_or_else(|| {
            CliError::refused(
                "refresh_token_missing",
                "Silicon Accounts refreshed the sign-in without a new refresh token.",
                Some(SIGN_IN_AGAIN.to_owned()),
                4,
            )
        })?;
    Ok(StoredSession {
        access_token: signed_in.access_token.expose_secret().to_owned(),
        refresh_token,
        expires_at: started
            + Duration::seconds(i64::try_from(signed_in.expires_in.as_secs()).unwrap_or(i64::MAX)),
        refresh_expires_at: signed_in.refresh_expires_at.or(current.refresh_expires_at),
        scope: if signed_in.scope.is_empty() {
            current.scope.clone()
        } else {
            signed_in.scope.clone()
        },
        account: stored_account(&signed_in.account),
        ..current.clone()
    })
}

/// The stored form of a signed-in account.
#[must_use]
pub fn stored_account(account: &briefcase_client::accounts::SignedInAccount) -> StoredAccount {
    StoredAccount {
        uuid: account.uuid.clone(),
        id: account.id.clone(),
        kind: account.kind,
        display_name: account.display_name.clone(),
        custodian: account.custodian.clone(),
    }
}

/// Why a profile has no usable sign-in.
#[must_use]
pub fn not_signed_in(profile: &str, credentials: &Credentials) -> CliError {
    if let Some(id) = credentials
        .legacy
        .as_ref()
        .and_then(|legacy| legacy.profiles.get(profile))
    {
        return CliError::refused(
            "signed_in_before_silicon_accounts",
            format!(
                "Profile {profile} was signed in{} before Briefcase moved to Silicon Accounts; that sign-in no longer works.",
                id.as_deref()
                    .map(|id| format!(" as {id}"))
                    .unwrap_or_default()
            ),
            Some(SIGN_IN_AGAIN.to_owned()),
            4,
        );
    }
    if let Some(ended) = credentials.ended.get(profile) {
        return CliError::refused(
            ended.reason.clone(),
            format!(
                "The sign-in of profile {profile}{} ended: {}",
                ended
                    .account_id
                    .as_deref()
                    .map(|id| format!(" (as {id})"))
                    .unwrap_or_default(),
                ended.message
            ),
            Some(SIGN_IN_AGAIN.to_owned()),
            4,
        );
    }
    CliError::refused(
        "not_signed_in",
        format!("Profile {profile} is not signed in to Briefcase."),
        Some(SIGN_IN.to_owned()),
        4,
    )
}
