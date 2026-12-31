//! Single-provider dispatch for the query cascade.
//!
//! Split from `mod.rs` to keep each source file under the 500-line limit.

use crate::bias_scorer::score_result;
use crate::error::ResolverError;
use crate::providers::QueryProvider;
use crate::types::{ProviderType, ResolvedResult};
use std::result::Result;

use super::QueryCascade;

impl QueryCascade {
    /// Search using a specific provider
    pub async fn search_with_provider(
        &self,
        query: &str,
        provider_type: ProviderType,
        exa_limit: usize,
        tavily_limit: usize,
    ) -> Result<Vec<ResolvedResult>, ResolverError> {
        macro_rules! try_provider {
            ($provider:expr, $query:expr, $limit:expr, $name:expr) => {
                if $provider.is_available() {
                    $provider.search($query, $limit).await
                } else {
                    Err(ResolverError::Provider(format!("{} unavailable", $name)))
                }
            };
        }
        match provider_type {
            ProviderType::ExaMcp => try_provider!(self.exa_mcp, query, exa_limit, "exa_mcp"),
            ProviderType::Exa => try_provider!(self.exa_sdk, query, exa_limit, "exa"),
            ProviderType::Tavily => try_provider!(self.tavily, query, tavily_limit, "tavily"),
            ProviderType::Serper => try_provider!(self.serper, query, exa_limit, "serper"),
            ProviderType::DuckDuckGo => {
                try_provider!(self.duckduckgo, query, exa_limit, "duckduckgo")
            }
            ProviderType::MistralWebSearch => {
                try_provider!(self.mistral_ws, query, exa_limit, "mistral_websearch")
            }
            ProviderType::ScrimSearch => {
                try_provider!(self.scrim_search, query, exa_limit, "scrim_search")
            }
            _ => Err(ResolverError::Provider(format!(
                "Invalid query provider: {provider_type}"
            ))),
        }
    }

    /// Combine all cache-hit result chunks into one and re-score it, so the
    /// hit path assigns a score exactly like the cache-miss path does.
    pub(crate) fn combine_cache_results(results: &[ResolvedResult]) -> ResolvedResult {
        let mut first = results[0].clone();
        if results.len() > 1 {
            let combined_content = results
                .iter()
                .filter_map(|r| r.content.as_deref())
                .collect::<Vec<_>>()
                .join("\n\n");
            first.content = Some(combined_content);
            first.score = score_result(&first.url, first.content.as_deref().unwrap_or(""));
        }
        first
    }
}
