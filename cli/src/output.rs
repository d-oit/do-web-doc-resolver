//! Output formatting module.
//!
//! Handles stdout/stderr formatting for the CLI.

use crate::types::ResolvedResult;
use serde::Serialize;

/// JSON output wrapper
#[derive(Serialize)]
pub struct JsonOutput<'a> {
    pub source: &'a str,
    pub url: &'a str,
    pub content: Option<&'a str>,
    pub score: f64,
    pub metrics: Option<&'a crate::metrics::ResolveMetrics>,
    /// Failure reason. `None` for successful resolutions. Skipped when absent
    /// so success payloads stay byte-compatible with earlier versions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<&'a str>,
    /// Stable machine-readable failure code. Set only for cache-only JSON
    /// failures. Skipped when absent so other payloads stay unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<&'a str>,
}

impl<'a> JsonOutput<'a> {
    /// Create from resolved result
    pub fn from_result(result: &'a ResolvedResult) -> Self {
        Self {
            source: &result.source,
            url: &result.url,
            content: result.content.as_deref(),
            score: result.score,
            metrics: result.metrics.as_ref(),
            error: None,
            error_code: None,
        }
    }

    /// Create error output. The message is surfaced in the `error` field so
    /// `--json` consumers get the reason instead of having to scrape stderr.
    pub fn error(msg: &'a str) -> Self {
        Self {
            source: "none",
            url: "",
            content: None,
            score: 0.0,
            metrics: None,
            error: Some(msg),
            error_code: None,
        }
    }

    /// Create cache-only error output with a stable `error_code`.
    pub fn error_with_code(msg: &'a str, code: &'a str) -> Self {
        Self {
            error_code: Some(code),
            ..Self::error(msg)
        }
    }

    /// Print to stdout
    pub fn print(&self) {
        if let Ok(json) = serde_json::to_string_pretty(self) {
            println!("{json}");
        }
    }
}

/// Plain text output
pub struct TextOutput;

impl TextOutput {
    /// Print resolved result to stdout
    pub fn print_result(result: &ResolvedResult) {
        if let Some(content) = &result.content {
            println!("{content}");
        } else {
            eprintln!("No content returned");
        }
    }

    /// Print error to stderr
    pub fn print_error(error: &str) {
        eprintln!("Error: {error}");
    }

    /// Print info message to stderr
    pub fn print_info(msg: &str) {
        eprintln!("Info: {msg}");
    }

    /// Print success message to stdout
    pub fn print_success(msg: &str) {
        println!("{msg}");
    }
}

/// Provider list output
pub struct ProviderList;

impl ProviderList {
    /// Print available providers
    pub fn print() {
        println!("Available providers:");
        println!();
        println!("Query providers:");
        println!("  - exa_mcp: Exa MCP (free, no API key required)");
        println!("  - exa: Exa SDK (requires EXA_API_KEY)");
        println!("  - tavily: Tavily search (requires TAVILY_API_KEY)");
        println!("  - duckduckgo: DuckDuckGo (free, no API key required)");
        println!("  - mistral_websearch: Mistral web search (requires MISTRAL_API_KEY)");
        println!(
            "  - scrim_search: Scrim-backed free web search (requires DO_WDR_SCRIM_ENABLED=1)"
        );
        println!();
        println!("URL providers:");
        println!("  - llms_txt: Check for llms.txt (free)");
        println!("  - jina: Jina Reader (free)");
        println!("  - firecrawl: Firecrawl extraction (requires FIRECRAWL_API_KEY)");
        println!("  - direct_fetch: Direct HTTP fetch (free)");
        println!("  - mistral_browser: Mistral browser (requires MISTRAL_API_KEY)");
        println!("  - scrim: Scrim local JS rendering (requires DO_WDR_SCRIM_ENABLED=1)");
    }
}

/// Config output
pub struct ConfigOutput;

impl ConfigOutput {
    /// Print configuration
    pub fn print(config: &crate::Config) {
        println!("Current configuration:");
        println!("  max_chars: {}", config.max_chars);
        println!("  min_chars: {}", config.min_chars);
        println!("  exa_results: {}", config.exa_results);
        println!("  tavily_results: {}", config.tavily_results);
        println!("  output_limit: {}", config.output_limit);
        println!("  log_level: {}", config.log_level);
        println!("  skip_providers: {:?}", config.skip_providers);
        println!("  providers_order: {:?}", config.providers_order);
        println!(
            "  semantic_cache.enabled: {}",
            config.semantic_cache.enabled
        );
        println!("  semantic_cache.path: {}", config.semantic_cache.path);
        println!(
            "  semantic_cache.threshold: {}",
            config.semantic_cache.threshold
        );
        if let Some(q) = config.routing.min_free_quality_to_skip_paid {
            println!("  routing.min_free_quality_to_skip_paid: {q}");
        }
        println!(
            "  routing.prewarm.enabled: {}",
            config.routing.prewarm.enabled
        );
        println!(
            "  routing.prewarm.top_n_domains: {}",
            config.routing.prewarm.top_n_domains
        );
        println!(
            "  routing.prewarm.max_concurrency: {}",
            config.routing.prewarm.max_concurrency
        );
        let ttl = &config.cache.ttl;
        println!("  cache.ttl: {ttl:#?}");
        let mut providers: Vec<_> = config.providers.iter().collect();
        providers.sort_by(|a, b| a.0.cmp(b.0));
        for (name, provider) in providers {
            if let Some(rl) = &provider.rate_limit {
                println!(
                    "  providers.{}.rate_limit: {} rps, burst {}",
                    name, rl.requests_per_second, rl.burst
                );
            }
        }
    }
}

/// Cache stats output
pub struct CacheStatsOutput;

impl CacheStatsOutput {
    /// Print cache statistics
    pub fn print(stats: &crate::semantic_cache::CacheStats) {
        println!("Cache statistics:");
        println!("  entries: {}", stats.entries);
        println!("  hit_rate: {:.2}", stats.hit_rate);
        println!("  path: {}", stats.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_json_output_from_result() {
        let result = ResolvedResult::new(
            "https://example.com",
            Some("Test content".to_string()),
            "jina",
            0.95,
        );
        let json = JsonOutput::from_result(&result);
        assert_eq!(json.source, "jina");
        assert_eq!(json.score, 0.95);
    }

    #[test]
    fn test_json_output_error() {
        let json = JsonOutput::error("Test error");
        assert_eq!(json.source, "none");
        assert!(json.error_code.is_none());
    }

    #[test]
    fn test_json_output_error_with_code() {
        let json = JsonOutput::error_with_code("cache-only miss", "cache_miss");
        assert_eq!(json.error, Some("cache-only miss"));
        assert_eq!(json.error_code, Some("cache_miss"));
    }
}
