//! Single-provider dispatch for the URL cascade.
//!
//! Split from `url.rs` to keep each source file under the 500-line limit.

use crate::error::ResolverError;
use crate::providers::UrlProvider;
use crate::types::{ProviderType, ResolvedResult};
use std::result::Result;

use super::url::UrlCascade;

impl UrlCascade {
    /// Check for document or image format and return provider type.
    ///
    /// Matches the path component case-insensitively and ignores query
    /// strings/fragments so `.PDF`, `file.pdf?v=2` and `file.pdf#page=3`
    /// all route to the document providers.
    pub fn check_format(url: &str) -> Option<ProviderType> {
        let path = url
            .split(['?', '#'])
            .next()
            .unwrap_or(url)
            .to_ascii_lowercase();

        if path.ends_with(".pdf") || path.ends_with(".docx") || path.ends_with(".pptx") {
            Some(ProviderType::Docling)
        } else if path.ends_with(".png") || path.ends_with(".jpg") || path.ends_with(".jpeg") {
            Some(ProviderType::Ocr)
        } else {
            None
        }
    }

    /// Extract content using a specific provider
    pub async fn extract_with_provider(
        &self,
        url: &str,
        provider_type: ProviderType,
    ) -> Result<ResolvedResult, ResolverError> {
        match provider_type {
            ProviderType::LlmsTxt => {
                if self.llms_txt.is_available() {
                    self.llms_txt.extract(url).await
                } else {
                    Err(ResolverError::Provider("llms_txt unavailable".to_string()))
                }
            }
            ProviderType::Jina => {
                if self.jina.is_available() {
                    self.jina.extract(url).await
                } else {
                    Err(ResolverError::Provider("jina unavailable".to_string()))
                }
            }
            ProviderType::Docling => {
                if self.docling.is_available() {
                    self.docling.extract(url).await
                } else {
                    Err(ResolverError::Provider("docling unavailable".to_string()))
                }
            }
            ProviderType::Ocr => {
                if self.ocr.is_available() {
                    self.ocr.extract(url).await
                } else {
                    Err(ResolverError::Provider("ocr unavailable".to_string()))
                }
            }
            ProviderType::Firecrawl => {
                if self.firecrawl.is_available() {
                    self.firecrawl.extract(url).await
                } else {
                    Err(ResolverError::Provider("firecrawl unavailable".to_string()))
                }
            }
            ProviderType::DirectFetch => {
                if self.direct_fetch.is_available() {
                    self.direct_fetch.extract(url).await
                } else {
                    Err(ResolverError::Provider(
                        "direct_fetch unavailable".to_string(),
                    ))
                }
            }
            ProviderType::MistralBrowser => {
                if self.mistral_browser.is_available() {
                    self.mistral_browser.extract(url).await
                } else {
                    Err(ResolverError::Provider(
                        "mistral_browser unavailable".to_string(),
                    ))
                }
            }
            ProviderType::Scrim => {
                if self.scrim.is_available() {
                    self.scrim.extract(url).await
                } else {
                    Err(ResolverError::Provider("scrim unavailable".to_string()))
                }
            }
            _ => Err(ResolverError::Provider(format!(
                "Invalid URL provider: {provider_type}"
            ))),
        }
    }
}
