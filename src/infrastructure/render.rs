//! The function that reads untrusted documents, video and sound (`deploy/render`).
//!
//! It runs outside this machine and holds no secrets, so its answers are data
//! from a stranger: each is bounded and checked before it is kept.

use std::time::Duration;

use aws_config::{BehaviorVersion, Region, timeout::TimeoutConfig};
use aws_sdk_lambda::{Client, error::SdkError, primitives::Blob};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use url::Url;

use crate::application::ports::DirectWrite;

/// Longer than the function may run.
const TIMEOUT: Duration = Duration::from_secs(130);
const MAX_PICTURE_BYTES: usize = 1 << 20;

/// What to read from one file.
#[derive(Debug, Serialize)]
pub(crate) struct RenderRequest<'a> {
    /// Link that reads the file.
    pub url: Url,
    /// Its exact size.
    pub size: u64,
    pub content_type: &'a str,
    pub name: &'a str,
    /// Whether a picture is wanted.
    pub image: bool,
    /// Whether its text is wanted.
    pub text: bool,
    /// Where to store a light copy of its sound, if one is wanted.
    pub audio_put: Option<DirectWrite>,
}

/// What the function made of a file; parts it could not make are absent.
#[derive(Debug, Default, Deserialize)]
pub(crate) struct Rendered {
    pub image: Option<Picture>,
    pub text: Option<String>,
    pub audio: Option<LightCopy>,
}

/// A JPEG that shows the file.
#[derive(Debug, Deserialize)]
#[serde(try_from = "EncodedPicture")]
pub(crate) struct Picture {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[derive(Deserialize)]
struct EncodedPicture {
    data: String,
    width: u32,
    height: u32,
}

impl TryFrom<EncodedPicture> for Picture {
    type Error = &'static str;

    fn try_from(picture: EncodedPicture) -> Result<Self, Self::Error> {
        let bytes = STANDARD
            .decode(picture.data)
            .map_err(|_| "picture is not base64")?;
        if bytes.len() > MAX_PICTURE_BYTES || !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
            return Err("picture is not a small JPEG");
        }
        if !(1..=4096).contains(&picture.width) || !(1..=4096).contains(&picture.height) {
            return Err("picture has no usable size");
        }
        Ok(Self {
            bytes,
            width: picture.width,
            height: picture.height,
        })
    }
}

/// How the function reports that it could not go on.
#[derive(Default, Deserialize)]
struct Failure {
    #[serde(default, rename = "errorMessage")]
    message: String,
}

/// The stored light copy of a sound file.
#[derive(Debug, Deserialize)]
pub(crate) struct LightCopy {
    pub size: u64,
}

/// The function gave no answer; another try may.
#[derive(Debug, Error)]
pub(crate) enum RenderError {
    /// Nothing about the file: a right is missing, or the function cannot be reached.
    #[error("the render function was not asked: {0}")]
    NotAsked(String),
    /// Nothing about the file either: storage does not let us open it.
    #[error("the file could not be opened: {0}")]
    NoAccess(String),
    #[error("the render function could not be called: {0}")]
    Call(String),
    #[error("the render function failed: {0}")]
    Function(String),
    #[error("the render function's answer is unusable: {0}")]
    Answer(#[from] serde_json::Error),
}

/// The configured function.
#[derive(Clone, Debug)]
pub(crate) struct RenderFunction {
    client: Client,
    name: String,
}

impl RenderFunction {
    pub(crate) async fn new(name: String, region: String) -> Self {
        let config = aws_config::defaults(BehaviorVersion::latest())
            .region(Region::new(region))
            .timeout_config(
                TimeoutConfig::builder()
                    .read_timeout(TIMEOUT)
                    .operation_timeout(TIMEOUT)
                    .build(),
            )
            .load()
            .await;
        Self {
            client: Client::new(&config),
            name,
        }
    }

    #[cfg(test)]
    pub(crate) fn at(endpoint: &str) -> Self {
        let config = aws_sdk_lambda::Config::builder()
            .behavior_version(BehaviorVersion::latest())
            .region(Region::new("us-east-1"))
            .credentials_provider(aws_credential_types::Credentials::new(
                "test", "test", None, None, "test",
            ))
            .endpoint_url(endpoint)
            .build();
        Self {
            client: Client::from_conf(config),
            name: "render".to_owned(),
        }
    }

    pub(crate) async fn read(&self, request: &RenderRequest<'_>) -> Result<Rendered, RenderError> {
        let answer = self
            .client
            .invoke()
            .function_name(&self.name)
            .payload(Blob::new(serde_json::to_vec(request)?))
            .send()
            .await
            .map_err(|error| {
                // A function that never answers may have choked on the file.
                let asked = matches!(
                    error,
                    SdkError::TimeoutError(_) | SdkError::ResponseError(_)
                );
                // The request, whose links open the file, is not part of this.
                let reason = format!("{:?}", error.into_service_error().meta());
                if asked {
                    RenderError::Call(reason)
                } else {
                    RenderError::NotAsked(reason)
                }
            })?;
        let payload = answer.payload.map(Blob::into_inner).unwrap_or_default();
        if let Some(kind) = answer.function_error {
            // Storage refused the links we signed.
            let failure = serde_json::from_slice::<Failure>(&payload).unwrap_or_default();
            return Err(
                if matches!(failure.message.as_str(), "HTTP 401" | "HTTP 403") {
                    RenderError::NoAccess(failure.message)
                } else {
                    RenderError::Function(kind)
                },
            );
        }
        Ok(serde_json::from_slice(&payload)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_small_jpegs_are_taken_as_pictures() {
        let answer = |bytes: &[u8], width: u32| {
            serde_json::from_value::<Rendered>(serde_json::json!({
                "image": {"content_type": "image/jpeg", "data": STANDARD.encode(bytes),
                          "width": width, "height": 10},
                "text": "words", "audio": null, "error": null,
            }))
        };
        assert!(answer(&[0xff, 0xd8, 0xff, 0xe0], 800).is_ok());
        assert!(answer(b"<svg onload=x>", 800).is_err());
        assert!(answer(&[0xff, 0xd8, 0xff, 0xe0], 0).is_err());
        assert!(answer(&vec![0xff; MAX_PICTURE_BYTES + 1], 800).is_err());
    }
}
