//! Every address Briefcase's service calls or names, in one place.
//!
//! Pages live on `<app>.teamofsilicons.com`, backends on
//! `backend.<app>.teamofsilicons.com`. Each default below can be changed
//! without a new build by the environment variable beside it; nothing else in
//! the service spells an address out.

use url::Url;

use super::{SettingsError, accounts::is_loopback_host, invalid, optional};

/// Briefcase's own backend, the origin of its API (`SILICON_BRIEFCASE_BACKEND_URL`).
pub const BRIEFCASE_BACKEND_URL: &str = "https://backend.briefcase.teamofsilicons.com";
/// Briefcase's pages: share links and permanent addresses (`SILICON_BRIEFCASE_URL`).
pub const BRIEFCASE_URL: &str = "https://briefcase.teamofsilicons.com";
/// Silicon Accounts' backend (`SILICON_ACCOUNTS_BACKEND_URL`).
pub const ACCOUNTS_BACKEND_URL: &str = "https://backend.accounts.teamofsilicons.com";
/// The `iss` of every token of the Silicon Accounts at [`ACCOUNTS_BACKEND_URL`].
/// A name, never an address to call; another Accounts names its own in its
/// `/.well-known/openid-configuration`.
pub const ACCOUNTS_ISSUER: &str = "https://accounts.teamofsilicons.com";
/// Silicon Contacts' backend (`SILICON_CONTACTS_BACKEND_URL`).
pub const CONTACTS_BACKEND_URL: &str = "https://backend.contacts.teamofsilicons.com";
/// Silicon Organizations' backend (`SILICON_ORGANIZATIONS_BACKEND_URL`).
pub const ORGANIZATIONS_BACKEND_URL: &str = "https://backend.organizations.teamofsilicons.com";
/// Where the docs say how long an API version is served.
pub const VERSION_POLICY_URL: &str = "https://docs.briefcase.teamofsilicons.com/version-policy/";

/// Environment variable of [`BRIEFCASE_BACKEND_URL`].
pub const BRIEFCASE_BACKEND_URL_VARIABLE: &str = "SILICON_BRIEFCASE_BACKEND_URL";
/// Environment variable of [`BRIEFCASE_URL`].
pub const BRIEFCASE_URL_VARIABLE: &str = "SILICON_BRIEFCASE_URL";
/// Environment variable of [`ACCOUNTS_BACKEND_URL`].
pub const ACCOUNTS_BACKEND_URL_VARIABLE: &str = "SILICON_ACCOUNTS_BACKEND_URL";
/// Environment variable of [`CONTACTS_BACKEND_URL`].
pub const CONTACTS_BACKEND_URL_VARIABLE: &str = "SILICON_CONTACTS_BACKEND_URL";
/// Environment variable of [`ORGANIZATIONS_BACKEND_URL`].
pub const ORGANIZATIONS_BACKEND_URL_VARIABLE: &str = "SILICON_ORGANIZATIONS_BACKEND_URL";

/// The backends of other apps Briefcase calls, besides Silicon Accounts.
#[derive(Clone, Debug)]
pub struct AppBackends {
    /// Silicon Contacts.
    pub contacts: Url,
    /// Silicon Organizations.
    pub organizations: Url,
}

pub(super) fn app_backends() -> Result<AppBackends, SettingsError> {
    Ok(AppBackends {
        contacts: address(CONTACTS_BACKEND_URL_VARIABLE, CONTACTS_BACKEND_URL)?,
        organizations: address(
            ORGANIZATIONS_BACKEND_URL_VARIABLE,
            ORGANIZATIONS_BACKEND_URL,
        )?,
    })
}

/// The address in `variable`, or `default` when it is unset.
///
/// # Errors
///
/// Returns an invalid-variable error for anything but a bare origin over https
/// (or over http on this machine).
pub fn address(variable: &'static str, default: &str) -> Result<Url, SettingsError> {
    origin(variable, optional(variable).as_deref().unwrap_or(default))
}

pub(super) fn origin(variable: &'static str, raw: &str) -> Result<Url, SettingsError> {
    let url = Url::parse(raw.trim()).map_err(|_| {
        invalid(
            variable,
            format!("must be an absolute address such as {BRIEFCASE_BACKEND_URL}"),
        )
    })?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid(variable, "must not contain embedded credentials"));
    }
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(&url) => {}
        "http" => {
            return Err(invalid(
                variable,
                "uses plain http for a host that is not this machine; use https, or http only for localhost, 127.0.0.1 or ::1",
            ));
        }
        _ => {
            return Err(invalid(
                variable,
                "must use https (or http for this machine)",
            ));
        }
    }
    if url.host_str().is_none() {
        return Err(invalid(variable, "must include a host"));
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid(
            variable,
            "must be the address alone, without a path, query or fragment",
        ));
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::{
        ACCOUNTS_BACKEND_URL, ACCOUNTS_ISSUER, BRIEFCASE_BACKEND_URL, BRIEFCASE_URL,
        CONTACTS_BACKEND_URL, ORGANIZATIONS_BACKEND_URL, address, origin,
    };

    #[test]
    fn backends_and_pages_have_their_own_addresses() -> anyhow::Result<()> {
        for backend in [
            BRIEFCASE_BACKEND_URL,
            ACCOUNTS_BACKEND_URL,
            CONTACTS_BACKEND_URL,
            ORGANIZATIONS_BACKEND_URL,
        ] {
            assert!(backend.starts_with("https://backend."), "{backend}");
            assert_eq!(origin("TEST", backend)?.as_str(), format!("{backend}/"));
        }
        assert_eq!(BRIEFCASE_URL, "https://briefcase.teamofsilicons.com");
        // The issuer is a name that tokens carry: it does not move with the backend.
        assert_eq!(ACCOUNTS_ISSUER, "https://accounts.teamofsilicons.com");
        Ok(())
    }

    #[test]
    fn an_unset_variable_leaves_the_default() -> anyhow::Result<()> {
        let url = address(
            "SILICON_ADDRESS_NOBODY_SETS_BACKEND_URL",
            ACCOUNTS_BACKEND_URL,
        )?;
        assert_eq!(url.as_str(), "https://backend.accounts.teamofsilicons.com/");
        Ok(())
    }

    #[test]
    fn an_address_is_a_bare_origin_and_plain_http_is_only_for_this_machine() {
        for good in [
            "https://backend.accounts.example",
            "https://backend.accounts.example/",
            " https://accounts.example:8443 ",
            "http://localhost:9590",
            "http://127.0.0.1:9589/",
            "http://[::1]:9589",
            "http://accounts.localhost",
        ] {
            assert!(origin("TEST", good).is_ok(), "{good}");
        }
        for bad in [
            "",
            "backend.accounts.example",
            "ftp://accounts.example",
            "https://user:pw@accounts.example",
            "https://accounts.example/v1",
            "https://accounts.example/?x=1",
            "https://accounts.example/#x",
        ] {
            assert!(origin("TEST", bad).is_err(), "{bad}");
        }
        assert_eq!(
            origin("SILICON_ACCOUNTS_BACKEND_URL", "http://accounts.example")
                .err()
                .map(|error| error.to_string())
                .as_deref(),
            Some(
                "invalid environment variable SILICON_ACCOUNTS_BACKEND_URL: uses plain http for a host that is not this machine; use https, or http only for localhost, 127.0.0.1 or ::1"
            )
        );
    }
}
