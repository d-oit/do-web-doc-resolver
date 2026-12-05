//! Direct HTTP fetch provider.
//!
//! Basic content extraction from HTML.

use crate::error::{ResolverError, detect_error_type};
use crate::providers::shared_client::get_client;
use crate::types::ResolvedResult;
use async_trait::async_trait;
use std::result::Result;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use super::direct_fetch_html::strip_html;

/// Direct HTTP fetch provider
pub struct DirectFetchProvider {
    rate_limited: Arc<AtomicBool>,
}

impl DirectFetchProvider {
    /// Create a new direct fetch provider
    pub fn new() -> Self {
        Self {
            rate_limited: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Check if rate limited
    pub fn is_rate_limited(&self) -> bool {
        self.rate_limited.load(Ordering::SeqCst)
    }

    /// Set rate limit
    pub fn set_rate_limited(&self, limited: bool) {
        self.rate_limited.store(limited, Ordering::SeqCst);
    }
}

impl Default for DirectFetchProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl crate::providers::UrlProvider for DirectFetchProvider {
    fn name(&self) -> &str {
        "direct_fetch"
    }

    fn is_available(&self) -> bool {
        !self.is_rate_limited()
    }

    async fn extract(&self, url: &str) -> Result<ResolvedResult, ResolverError> {
        if self.is_rate_limited() {
            return Err(ResolverError::RateLimit(
                "Direct fetch is rate limited".to_string(),
            ));
        }

        let client = get_client();
        let response = client
            .get(url)
            .header("Accept", "text/html,application/xhtml+xml")
            .send()
            .await
            .map_err(|e| ResolverError::Network(e.to_string()))?;

        if response.status() == 429 {
            self.set_rate_limited(true);
            return Err(ResolverError::RateLimit("Rate limit exceeded".to_string()));
        }

        if response.status() == 404 {
            return Err(ResolverError::NotFound("URL not found".to_string()));
        }

        if !response.status().is_success() {
            let error_text = response.text().await.unwrap_or_default();
            return Err(detect_error_type(&error_text));
        }

        let html = response
            .text()
            .await
            .map_err(|e| ResolverError::Parse(e.to_string()))?;

        // Simple HTML to text conversion
        let content = strip_html(&html);

        Ok(ResolvedResult::new(url, Some(content), "direct_fetch", 0.5))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::UrlProvider;
    use crate::providers::direct_fetch_html::strip_html;

    #[test]
    fn test_provider_name() {
        let provider = DirectFetchProvider::new();
        assert_eq!(provider.name(), "direct_fetch");
    }

    #[test]
    fn test_strip_html() {
        let html = "<html><body><h1>Title</h1><p>Hello <b>world</b> &amp; others</p><script>alert(1)</script></body></html>";
        let result = strip_html(html);
        assert!(result.contains("Title"));
        assert!(result.contains("Hello world & others"));
        assert!(!result.contains("alert(1)"));
    }

    #[test]
    fn test_code_blocks() {
        let html = "<p>Use <code>fn main()</code></p><pre>println!(\"Hi\");</pre>";
        let result = strip_html(html);
        assert!(result.contains("`fn main()`"));
        assert!(result.contains("```"));
        assert!(result.contains("println!(\"Hi\");"));
    }

    #[test]
    fn test_code_blocks_with_lang() {
        let html = "<pre class=\"language-rust\"><code>fn main() {}</code></pre>";
        let result = strip_html(html);
        assert!(result.contains("```rust"));
        assert!(!result.contains("`` ` ``")); // Ensure no double backticks
    }

    #[test]
    fn test_code_blocks_nested_lang() {
        let html = "<pre><code class=\"language-python\">print(1)</code></pre>";
        let result = strip_html(html);
        assert!(result.contains("```python"));
    }

    #[test]
    fn test_img_alt() {
        let html = "<img src=\"math.svg\" alt=\"x^2 + y^2 = z^2\">";
        let result = strip_html(html);
        assert!(result.contains("x^2 + y^2 = z^2"));
    }

    #[test]
    fn test_img_alt_latex() {
        let html = "<img src=\"math.svg\" alt=\"{\\displaystyle x^2 + y^2 = z^2}\">";
        let result = strip_html(html);
        assert!(result.contains("${\\displaystyle x^2 + y^2 = z^2}$"));
    }

    #[test]
    fn test_skip_math_svg() {
        let html = "<div>Keep this <math><mi>x</mi></math><svg><rect/></svg></div>";
        let result = strip_html(html);
        assert!(result.contains("Keep this"));
        assert!(!result.contains("<mi>"));
        assert!(!result.contains("x"));
        assert!(!result.contains("<rect"));
    }

    #[test]
    fn test_extended_entities() {
        let html = "<p>Copyright &copy; 2026 &mdash; All rights &reg; reserved &trade;.</p>";
        let result = strip_html(html);
        assert!(result.contains("Copyright © 2026 — All rights ® reserved ™."));
    }

    #[test]
    fn test_math_data_mw_extsrc() {
        // Current MediaWiki markup: TeX source lives in data-mw extsrc.
        let html = r#"<math class="mwe-math-element" data-mw='{"name":"math","attrs":{},"body":{"extsrc":"\\textstyle ax^2 + bx + c = 0"}}'><mrow><mi>x</mi></mrow></math>"#;
        let result = strip_html(html);
        assert!(
            result.contains("$\\textstyle ax^2 + bx + c = 0$"),
            "got: {result}"
        );
        assert!(!result.contains("<mrow>"));
    }

    #[test]
    fn test_strip_html_quotes_in_tags() {
        let html = r#"<div data-json='{"foo": ">"}'>leaked content</div>"#;
        let result = strip_html(html);
        assert_eq!(result, "leaked content");
    }

    #[test]
    fn test_strip_html_script_with_gt() {
        let html = r#"<script>if (1 > 0) console.log("greater");</script>Keep this"#;
        let result = strip_html(html);
        assert_eq!(result, "Keep this");
    }
}
