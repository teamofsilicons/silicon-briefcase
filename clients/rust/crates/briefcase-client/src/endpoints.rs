//! Every address Briefcase's client and CLI use unless told otherwise, in one
//! place. Pages live on `<app>.teamofsilicons.com`, backends on
//! `backend.<app>.teamofsilicons.com`.
//!
//! The CLI lets each backend be changed without a new build: a command-line
//! option, then an environment variable, then a saved setting, then these.

/// Briefcase's backend.
pub const BRIEFCASE_BACKEND_URL: &str = "https://backend.briefcase.teamofsilicons.com";
/// The versioned API under [`BRIEFCASE_BACKEND_URL`].
pub const BRIEFCASE_API_URL: &str = "https://backend.briefcase.teamofsilicons.com/api/v1/";
/// Briefcase's pages: the website, share links and permanent addresses.
pub const BRIEFCASE_URL: &str = "https://briefcase.teamofsilicons.com";
/// Briefcase's documentation.
pub const BRIEFCASE_DOCS_URL: &str = "https://docs.briefcase.teamofsilicons.com/";
/// Silicon Accounts' backend.
pub const ACCOUNTS_BACKEND_URL: &str = "https://backend.accounts.teamofsilicons.com";
/// The name the Silicon Accounts at [`ACCOUNTS_BACKEND_URL`] signs its tokens
/// with (`iss`). Never an address to call; another Accounts names its own in
/// its `/.well-known/openid-configuration`.
pub const ACCOUNTS_ISSUER: &str = "https://accounts.teamofsilicons.com";

/// The versioned API under a backend's address:
/// `https://backend.briefcase.example` answers at
/// `https://backend.briefcase.example/api/v1/`.
#[must_use]
pub fn api_url(backend_url: &str) -> String {
    format!(
        "{}/api/{}/",
        backend_url.trim().trim_end_matches('/'),
        crate::API_VERSION
    )
}

#[cfg(test)]
mod tests {
    use super::{ACCOUNTS_BACKEND_URL, BRIEFCASE_API_URL, BRIEFCASE_BACKEND_URL, api_url};

    #[test]
    fn the_api_lives_under_the_backend() {
        assert_eq!(api_url(BRIEFCASE_BACKEND_URL), BRIEFCASE_API_URL);
        assert_eq!(
            api_url(" http://127.0.0.1:4101/ "),
            "http://127.0.0.1:4101/api/v1/"
        );
        for backend in [BRIEFCASE_BACKEND_URL, ACCOUNTS_BACKEND_URL] {
            assert!(backend.starts_with("https://backend."), "{backend}");
        }
    }
}
