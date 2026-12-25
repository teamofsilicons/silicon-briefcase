//! Gemini Embedding API adapter.
//!
//! The adapter keeps provider credentials inside the process and returns only
//! bounded, typed errors to callers. A missing key disables this optional
//! integration while leaving the existing lexical search path available.

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use reqwest::StatusCode;
use secrecy::{ExposeSecret as _, SecretString};
use serde_json::{Value, json};
use thiserror::Error;

use crate::config::GeminiSettings;

const API_ORIGIN: &str = "https://generativelanguage.googleapis.com/v1beta/models";
// Gemini Embedding 2 accepts 8,192 input tokens. Keep extracted text well
// below that ceiling so a filename, MIME type and provider framing still fit.
const MAX_TEXT_BYTES: usize = 24_000;

/// A configured Gemini embedding client.
#[derive(Clone)]
pub struct GeminiEmbeddingService {
    http: reqwest::Client,
    api_key: SecretString,
    model: String,
    output_dimensionality: u32,
}

impl std::fmt::Debug for GeminiEmbeddingService {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("GeminiEmbeddingService")
            .field("model", &self.model)
            .field("output_dimensionality", &self.output_dimensionality)
            .finish_non_exhaustive()
    }
}

impl GeminiEmbeddingService {
    /// Builds a client when a Gemini key is configured.
    ///
    /// # Errors
    ///
    /// Returns an error if the bounded HTTP client cannot be constructed.
    pub fn from_settings(settings: &GeminiSettings) -> anyhow::Result<Option<Self>> {
        let Some(api_key) = settings.api_key.clone() else {
            return Ok(None);
        };
        let http = reqwest::Client::builder()
            .timeout(settings.request_timeout)
            .build()?;
        Ok(Some(Self {
            http,
            api_key,
            model: settings.model.clone(),
            output_dimensionality: settings.output_dimensionality.get(),
        }))
    }

    /// Embeds a natural-language search query.
    ///
    /// # Errors
    ///
    /// Returns [`GeminiError`] when Gemini cannot be reached or its answer is
    /// not a usable embedding.
    pub async fn embed_query(&self, query: &str) -> Result<Vec<f32>, GeminiError> {
        let text = if self.uses_embedding_two() {
            format!(
                "task: search result | query: {}",
                truncate_utf8(query, MAX_TEXT_BYTES)
            )
        } else {
            truncate_utf8(query, MAX_TEXT_BYTES)
        };
        self.embed_parts(
            vec![json!({"text": text})],
            (!self.uses_embedding_two()).then_some("RETRIEVAL_QUERY"),
        )
        .await
    }

    /// Embeds one file using its descriptive metadata and, when bounded, its
    /// original bytes. Gemini 2 accepts text and inline multimodal parts, so
    /// every file receives an embedding even when its format has no local text
    /// extractor.
    ///
    /// # Errors
    ///
    /// Returns [`GeminiError`] when Gemini cannot be reached or its answer is
    /// not a usable embedding.
    pub async fn embed_document(
        &self,
        filename: &str,
        content_type: Option<&str>,
        extracted_text: Option<&str>,
        inline_bytes: Option<&[u8]>,
    ) -> Result<Vec<f32>, GeminiError> {
        let mut description = if self.uses_embedding_two() {
            format!("title: {filename}")
        } else {
            format!("Filename: {filename}")
        };
        if let Some(content_type) = content_type {
            description.push_str(if self.uses_embedding_two() {
                " | content type: "
            } else {
                "\nContent type: "
            });
            description.push_str(content_type);
        }
        // When the original bytes are present, Gemini can read their visual and
        // text content directly. Omitting the duplicate extraction keeps PDFs
        // and multimodal files inside the model's shared input-token limit.
        if inline_bytes.is_none()
            && let Some(extracted_text) = extracted_text
        {
            description.push_str(if self.uses_embedding_two() {
                " | text: "
            } else {
                "\n\nExtracted text:\n"
            });
            description.push_str(&truncate_utf8(extracted_text, MAX_TEXT_BYTES));
        }
        let mut parts = vec![json!({"text": description})];
        if let (Some(bytes), Some(content_type)) = (inline_bytes, content_type)
            && !bytes.is_empty()
        {
            parts.push(json!({
                "inline_data": {
                    "mime_type": content_type,
                    "data": BASE64.encode(bytes),
                }
            }));
        }
        let request = self.embed_parts(
            parts,
            (!self.uses_embedding_two()).then_some("RETRIEVAL_DOCUMENT"),
        );
        match request.await {
            Ok(values) => Ok(values),
            Err(error) if inline_bytes.is_some() => {
                // Some MIME types or oversized documents cannot be sent inline
                // even though their metadata can still be indexed. Preserve
                // natural-language search for those files with a text-only
                // retry instead of marking the document permanently failed.
                self.embed_parts(
                    vec![json!({"text": description})],
                    (!self.uses_embedding_two()).then_some("RETRIEVAL_DOCUMENT"),
                )
                .await
                .map_err(|_| error)
            }
            Err(error) => Err(error),
        }
    }

    /// The configured model identifier.
    #[must_use]
    pub fn model(&self) -> &str {
        &self.model
    }

    fn uses_embedding_two(&self) -> bool {
        self.model == "gemini-embedding-2" || self.model == "gemini-embedding-2-preview"
    }

    async fn embed_parts(
        &self,
        parts: Vec<Value>,
        task_type: Option<&str>,
    ) -> Result<Vec<f32>, GeminiError> {
        let endpoint = format!("{API_ORIGIN}/{}:embedContent", self.model);
        let mut body = json!({
            "content": {"parts": parts},
            "output_dimensionality": self.output_dimensionality,
        });
        if let Some(task_type) = task_type {
            body["taskType"] = json!(task_type);
        }
        let mut request = self
            .http
            .post(endpoint)
            .header("x-goog-api-key", self.api_key.expose_secret())
            .json(&body);
        // Keeping this binding explicit makes it clear that the key is only
        // ever sent as a header, never serialized into request JSON.
        request = request.header("accept", "application/json");
        let response = request.send().await.map_err(GeminiError::Transport)?;
        let status = response.status();
        if !status.is_success() {
            return Err(GeminiError::Http { status });
        }
        let body = response
            .json::<EmbeddingResponse>()
            .await
            .map_err(GeminiError::Response)?;
        let values = body
            .embedding
            .or_else(|| body.embeddings.into_iter().next())
            .map(|embedding| embedding.values)
            .filter(|values| !values.is_empty())
            .ok_or(GeminiError::MissingEmbedding)?;
        Ok(values)
    }
}

#[derive(Debug, serde::Deserialize)]
struct EmbeddingResponse {
    embedding: Option<EmbeddingValues>,
    #[serde(default)]
    embeddings: Vec<EmbeddingValues>,
}

#[derive(Debug, serde::Deserialize)]
struct EmbeddingValues {
    values: Vec<f32>,
}

/// Errors returned by Gemini without including response bodies or secrets.
#[derive(Debug, Error)]
pub enum GeminiError {
    /// The provider request could not be completed.
    #[error("Gemini embedding request failed")]
    Transport(#[source] reqwest::Error),
    /// The provider rejected the request.
    #[error("Gemini embedding request returned HTTP {status}")]
    Http {
        /// HTTP status returned by the provider.
        status: StatusCode,
    },
    /// The provider response was not the expected shape.
    #[error("Gemini embedding response was invalid")]
    Response(#[source] reqwest::Error),
    /// The provider returned no vector.
    #[error("Gemini embedding response contained no vector")]
    MissingEmbedding,
}

fn truncate_utf8(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_owned();
    }
    let mut end = max_bytes;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::truncate_utf8;

    #[test]
    fn truncation_keeps_utf8_boundaries() {
        assert_eq!(truncate_utf8("aé", 2), "a");
        assert_eq!(truncate_utf8("abc", 10), "abc");
    }
}
