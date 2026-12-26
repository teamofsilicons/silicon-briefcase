//! Tickets that let Briefcase's own website send one file straight to the backend.
//!
//! The website's server holds the sign-in and never hands it to a page, and
//! the host it runs on does not relay large files. So its server asks for a
//! ticket (`POST /api/v1/uploads/tickets`, with the access token), and the
//! page sends the file here with the ticket instead of a credential.
//!
//! A ticket is the caller's access token, sealed with a key only this service
//! has. The page cannot read it, `POST /api/v1/uploads` is the only route that
//! opens it, and the token inside is verified and introspected as on any other
//! request: a sign-in that ended ends its tickets too.

use std::time::Duration;

use aes_gcm::{
    Aes256Gcm, KeyInit as _, Nonce,
    aead::{Aead as _, AeadCore as _, OsRng, Payload},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac as _};
use http::{HeaderMap, HeaderName, HeaderValue, header::AUTHORIZATION};
use secrecy::{ExposeSecret as _, SecretString};
use sha2::Sha256;
use time::OffsetDateTime;

use crate::error::AppError;

use super::auth;

/// Carries the ticket on `POST /api/v1/uploads`.
pub(crate) const TICKET_HEADER: &str = "x-briefcase-upload-ticket";
/// How long after it was given out a ticket can start an upload. The upload
/// itself may take as long as any other.
pub(crate) const LIFETIME: Duration = Duration::from_mins(5);

const PURPOSE: &[u8] = b"briefcase upload ticket v1";
const NONCE_BYTES: usize = 12;
const EXPIRY_BYTES: usize = 8;
/// An access token is at most 8 KiB; sealed and encoded it stays under this.
const MAX_TICKET_BYTES: usize = 12_288;

/// Seals and opens upload tickets.
#[derive(Clone)]
pub(crate) struct UploadTickets {
    cipher: Aes256Gcm,
}

impl UploadTickets {
    /// Derives the ticket key from Briefcase's app secret, so every instance of
    /// the service opens the tickets of the others.
    pub(crate) fn new(app_secret: &SecretString) -> Result<Self, AppError> {
        let failed = |_| AppError::Internal {
            category: "upload_ticket_key",
        };
        let mut key =
            <Hmac<Sha256> as hmac::Mac>::new_from_slice(app_secret.expose_secret().as_bytes())
                .map_err(failed)?;
        key.update(PURPOSE);
        let cipher = Aes256Gcm::new_from_slice(&key.finalize().into_bytes()).map_err(failed)?;
        Ok(Self { cipher })
    }

    /// Seals `token` until `expires_at`.
    pub(crate) fn seal(
        &self,
        token: &SecretString,
        expires_at: OffsetDateTime,
    ) -> Result<String, AppError> {
        let mut plain = expires_at.unix_timestamp().to_be_bytes().to_vec();
        plain.extend_from_slice(token.expose_secret().as_bytes());
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let sealed = self
            .cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: &plain,
                    aad: PURPOSE,
                },
            )
            .map_err(|_| AppError::Internal {
                category: "upload_ticket_seal",
            })?;
        Ok(URL_SAFE_NO_PAD.encode([nonce.as_slice(), &sealed].concat()))
    }

    fn open(&self, ticket: &str, now: OffsetDateTime) -> Option<String> {
        if ticket.len() > MAX_TICKET_BYTES {
            return None;
        }
        let bytes = URL_SAFE_NO_PAD.decode(ticket).ok()?;
        let (nonce, sealed) = bytes.split_at_checked(NONCE_BYTES)?;
        let plain = self
            .cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: sealed,
                    aad: PURPOSE,
                },
            )
            .ok()?;
        let (expiry, token) = plain.split_at_checked(EXPIRY_BYTES)?;
        let expires = i64::from_be_bytes(expiry.try_into().ok()?);
        if expires <= now.unix_timestamp() {
            return None;
        }
        String::from_utf8(token.to_vec()).ok()
    }

    /// The headers of an upload with its ticket exchanged for the access token
    /// inside. Without a ticket they are returned as they came.
    ///
    /// # Errors
    ///
    /// Returns 401 for a ticket that is not Briefcase's or has run out, and 400
    /// for a request that carries more than one credential.
    pub(crate) fn redeem(&self, mut headers: HeaderMap) -> Result<HeaderMap, AppError> {
        let name = HeaderName::from_static(TICKET_HEADER);
        let Some(ticket) = auth::optional_single_header(&headers, &name)? else {
            return Ok(headers);
        };
        if headers.contains_key(AUTHORIZATION) {
            return Err(AppError::bad_request("duplicate_security_header"));
        }
        let refused = || {
            AppError::unauthorized(
                "upload_ticket_invalid",
                "This upload ticket is not one of Briefcase's, or it ran out before the upload began. Ask for a new one (POST /api/v1/uploads/tickets).",
            )
        };
        let token = self
            .open(ticket, OffsetDateTime::now_utc())
            .ok_or_else(refused)?;
        let mut bearer =
            HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| refused())?;
        bearer.set_sensitive(true);
        headers.remove(&name);
        headers.insert(AUTHORIZATION, bearer);
        Ok(headers)
    }
}

#[cfg(test)]
mod tests {
    use http::{HeaderMap, HeaderValue, header::AUTHORIZATION};
    use secrecy::SecretString;
    use time::{Duration, OffsetDateTime};

    use super::{TICKET_HEADER, UploadTickets};

    const TOKEN: &str = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ6UW8ifQ.c2lnbmF0dXJl";

    fn tickets(secret: &str) -> anyhow::Result<UploadTickets> {
        UploadTickets::new(&SecretString::from(secret.to_owned()))
            .map_err(|error| anyhow::anyhow!("{error:?}"))
    }

    fn with_ticket(ticket: &str) -> anyhow::Result<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(TICKET_HEADER, HeaderValue::from_str(ticket)?);
        Ok(headers)
    }

    #[test]
    fn a_ticket_stands_for_its_token_until_it_runs_out() -> anyhow::Result<()> {
        let tickets = tickets("sa_app_one")?;
        let token = SecretString::from(TOKEN.to_owned());
        let now = OffsetDateTime::now_utc();
        let ticket = tickets
            .seal(&token, now + Duration::minutes(5))
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        assert!(!ticket.contains(TOKEN));
        assert_eq!(tickets.open(&ticket, now).as_deref(), Some(TOKEN));
        assert_eq!(tickets.open(&ticket, now + Duration::minutes(6)), None);

        let headers = tickets
            .redeem(with_ticket(&ticket)?)
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        assert_eq!(headers[AUTHORIZATION], format!("Bearer {TOKEN}"));
        assert!(headers[AUTHORIZATION].is_sensitive());
        assert!(!headers.contains_key(TICKET_HEADER));
        Ok(())
    }

    #[test]
    fn a_ticket_that_was_changed_or_sealed_elsewhere_is_refused() -> anyhow::Result<()> {
        let ours = tickets("sa_app_one")?;
        let token = SecretString::from(TOKEN.to_owned());
        let expires = OffsetDateTime::now_utc() + Duration::minutes(5);
        let foreign = tickets("sa_app_two")?
            .seal(&token, expires)
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        let mut changed = ours
            .seal(&token, expires)
            .map_err(|error| anyhow::anyhow!("{error:?}"))?
            .into_bytes();
        changed[20] = if changed[20] == b'A' { b'B' } else { b'A' };
        for bad in [
            foreign.as_str(),
            std::str::from_utf8(&changed)?,
            "",
            "AAAA",
            TOKEN,
            &"A".repeat(20_000),
        ] {
            assert!(ours.redeem(with_ticket(bad)?).is_err());
        }
        Ok(())
    }

    #[test]
    fn an_upload_carries_one_credential() -> anyhow::Result<()> {
        let tickets = tickets("sa_app_one")?;
        let ticket = tickets
            .seal(
                &SecretString::from(TOKEN.to_owned()),
                OffsetDateTime::now_utc() + Duration::minutes(5),
            )
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        let mut both = with_ticket(&ticket)?;
        both.insert(AUTHORIZATION, HeaderValue::from_static("Bearer a.b.c"));
        assert!(tickets.redeem(both).is_err());
        let mut twice = with_ticket(&ticket)?;
        twice.append(TICKET_HEADER, HeaderValue::from_str(&ticket)?);
        assert!(tickets.redeem(twice).is_err());

        let mut bearer = HeaderMap::new();
        bearer.insert(AUTHORIZATION, HeaderValue::from_static("Bearer a.b.c"));
        let unchanged = tickets
            .redeem(bearer.clone())
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        assert_eq!(unchanged, bearer);
        Ok(())
    }
}
