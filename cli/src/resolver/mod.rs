//! Resolver module - cascade orchestrator.
//!
//! Orchestrates the provider cascade for query and URL resolution.
//!
//! ## Module Structure
//!
//! - `cascade`: Shared utilities (URL detection, error classification)
//! - `url`: URL resolution cascade
//! - `query`: Query resolution cascade

pub mod cascade;
mod query;
mod url;
mod url_provider;

pub use cascade::is_url;

use crate::circuit_breaker::CircuitBreakerRegistry;
use crate::compaction::compact_content;
use crate::config::Config;
use crate::error::ResolverError;
use crate::metrics::ResolveMetrics;
use crate::negative_cache::NegativeCache;
use crate::providers::rate_limiter::RateLimiterRegistry;
use crate::quality::score_content;
use crate::routing_memory::RoutingMemory;
use crate::semantic_cache::SemanticCache;
use crate::state_store::PersistedState;
use crate::synthesis::{deterministic_merge, synthesize_results};
use crate::types::{ProviderType, ResolvedResult};
use std::result::Result;
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tokio::sync::RwLock;

static LINK_REGEX: OnceLock<regex::Regex> = OnceLock::new();

/// Extract links from content
fn extract_links(content: &str) -> Vec<String> {
    let re = LINK_REGEX.get_or_init(|| regex::Regex::new(r"https?://[^\s)>\]]+").unwrap());
    re.find_iter(content)
        .map(|m| m.as_str().to_string())
        .take(10)
        .collect()
}

/// Main resolver struct
pub struct Resolver {
    config: Config,
    // Cascade handlers
    url_cascade: url::UrlCascade,
    query_cascade: query::QueryCascade,
    // Cache
    cache: Option<SemanticCache>,
    // Routing components
    negative_cache: Arc<RwLock<NegativeCache>>,
    circuit_breakers: Arc<RwLock<CircuitBreakerRegistry>>,
    routing_memory: Arc<RwLock<RoutingMemory>>,
    rate_limiters: Arc<RateLimiterRegistry>,
}

impl Resolver {
    /// Create a new resolver with default config (async for semantic cache init)
    pub async fn new() -> Self {
        Self::with_config(Config::default()).await
    }

    /// Create a new resolver with custom config (async for semantic cache init)
    pub async fn with_config(config: Config) -> Self {
        #[cfg(feature = "semantic-cache")]
        let cache = SemanticCache::new(&config).await.ok().flatten();
        #[cfg(not(feature = "semantic-cache"))]
        let cache: Option<SemanticCache> = None;
        let rate_limiters = Arc::new(RateLimiterRegistry::new(&config));
        // Routing memory, negative cache and circuit breakers persist across
        // invocations; without this, prewarm never had a tracked domain and
        // every run re-probed providers that had just failed.
        let persisted = PersistedState::load(&config.semantic_cache.path);
        Self {
            config,
            cache,
            url_cascade: url::UrlCascade::new(),
            query_cascade: query::QueryCascade::new(),
            negative_cache: Arc::new(RwLock::new(persisted.negative_cache)),
            circuit_breakers: Arc::new(RwLock::new(persisted.circuit_breakers)),
            routing_memory: Arc::new(RwLock::new(persisted.routing_memory)),
            rate_limiters,
        }
    }

    /// Persist routing state so the next invocation reuses it.
    ///
    /// Best-effort: a read-only or missing cache directory must never fail an
    /// otherwise successful resolve.
    pub async fn persist_state(&self) {
        let mut negative_cache = self.negative_cache.read().await.clone();
        negative_cache.prune_expired();
        let state = PersistedState {
            routing_memory: self.routing_memory.read().await.clone(),
            negative_cache,
            circuit_breakers: self.circuit_breakers.read().await.clone(),
        };
        if let Err(err) = state.save(&self.config.semantic_cache.path) {
            tracing::debug!("Failed to persist routing state: {}", err);
        }
    }

    /// Resolve a query or URL using the cascade
    pub async fn resolve(&self, input: &str) -> Result<ResolvedResult, ResolverError> {
        if is_url(input) {
            self.resolve_url(input).await
        } else {
            self.resolve_query(input).await
        }
    }

    /// Resolve a URL using the URL cascade
    pub async fn resolve_url(&self, url: &str) -> Result<ResolvedResult, ResolverError> {
        self.resolve_url_with_config(url, &self.config).await
    }

    /// Resolve a URL using the URL cascade with custom config
    pub async fn resolve_url_with_config(
        &self,
        url: &str,
        config: &Config,
    ) -> Result<ResolvedResult, ResolverError> {
        self.url_cascade
            .resolve(
                url,
                self.cache.as_ref(),
                config,
                self.negative_cache.clone(),
                self.circuit_breakers.clone(),
                self.routing_memory.clone(),
                self.rate_limiters.clone(),
                config.max_chars,
                config.min_chars,
            )
            .await
    }

    /// Resolve a query using the query cascade
    pub async fn resolve_query(&self, query: &str) -> Result<ResolvedResult, ResolverError> {
        self.query_cascade
            .resolve(
                query,
                self.cache.as_ref(),
                &self.config,
                self.negative_cache.clone(),
                self.circuit_breakers.clone(),
                self.routing_memory.clone(),
                self.rate_limiters.clone(),
                self.config.max_chars,
                self.config.min_chars,
            )
            .await
    }

    /// Resolve and aggregate multiple results
    pub async fn resolve_aggregated(&self, input: &str) -> Result<ResolvedResult, ResolverError> {
        let start_time = Instant::now();
        let mut metrics = ResolveMetrics::new();
        let query = input; // For now assume query

        // Check semantic cache for aggregated/synthesized result
        if let Some(cache) = self.cache.as_ref() {
            let cache_key = format!("aggregated:{input}");
            if let Ok(Some(res)) = cache.query(&cache_key).await {
                if let Some(res) = res.into_iter().next() {
                    let cache_latency = start_time.elapsed().as_millis() as u64;
                    let mut res = res;
                    metrics.record_semantic_cache_hit(cache_latency, res.score);
                    res.metrics = Some(metrics);
                    return Ok(res);
                }
            }
        }

        let results = if is_url(input) {
            vec![self.resolve_url(input).await?]
        } else {
            // Aggregation logic for queries
            let providers = if self.config.providers_order.is_empty() {
                vec![
                    ProviderType::ExaMcp,
                    ProviderType::Exa,
                    ProviderType::Tavily,
                ]
            } else {
                self.config
                    .providers_order
                    .iter()
                    .filter_map(|p| p.parse::<ProviderType>().ok())
                    .filter(|pt| pt.is_query_provider())
                    .collect()
            };

            let mut all_results = Vec::new();
            for pt in providers {
                if self.config.is_skipped(pt.name()) {
                    continue;
                }
                self.rate_limiters.acquire(pt.name()).await;
                if let Ok(res) = self
                    .query_cascade
                    .search_with_provider(
                        query,
                        pt,
                        self.config.exa_results,
                        self.config.tavily_results,
                    )
                    .await
                {
                    all_results.extend(res);
                }
                if all_results.len() >= self.config.output_limit {
                    break;
                }
            }
            all_results
        };

        if results.is_empty() {
            return Err(ResolverError::Provider(
                "No results to aggregate".to_string(),
            ));
        }

        // Synthesize if MISTRAL_API_KEY is available
        if let Some(api_key) = self.config.api_key("mistral") {
            let model = std::env::var("DO_WDR_SYNTHESIS_MODEL")
                .unwrap_or_else(|_| "mistral-small-latest".to_string());
            let synthesis_start = Instant::now();
            match synthesize_results(
                query,
                &results,
                &api_key,
                &model,
                self.cache.as_ref(),
                &self.config,
                &mut metrics,
            )
            .await
            {
                Ok(synthesized) => {
                    let synthesis_latency = synthesis_start.elapsed().as_millis() as u64;

                    let links = extract_links(&synthesized);
                    let threshold = self.config.quality_threshold.unwrap_or(0.85);
                    let quality = score_content(&synthesized, &links, threshold);
                    metrics.record_gate(quality.score);

                    let mut res = ResolvedResult::new(
                        results[0].url.clone(),
                        Some(synthesized),
                        "synthesis",
                        quality.score as f64,
                    );
                    metrics.record_provider(
                        ProviderType::MistralWebSearch,
                        synthesis_latency,
                        true,
                    );
                    metrics.total_latency_ms = start_time.elapsed().as_millis() as u64;
                    res.metrics = Some(metrics);

                    // Store in semantic cache
                    if self.config.semantic_cache.enabled {
                        if let Some(cache) = self.cache.as_ref() {
                            let cache_key = format!("aggregated:{input}");
                            let _ = cache
                                .store(&cache_key, std::slice::from_ref(&res), &res.source)
                                .await;
                        }
                    }

                    return Ok(res);
                }
                Err(err) => {
                    // A Mistral failure (outage, quota, malformed response)
                    // must not abort an aggregation that already fetched
                    // usable provider results: fall through to the
                    // deterministic merge below.
                    tracing::warn!(
                        "Synthesis failed, falling back to deterministic merge: {}",
                        err
                    );
                }
            }
        }

        // Fallback to deterministic merge for 2026 standards compliance
        let content = deterministic_merge(&results);
        let links = extract_links(&content);
        let threshold = self.config.quality_threshold.unwrap_or(0.70);
        let quality = score_content(&content, &links, threshold);
        metrics.record_gate(quality.score);
        metrics.total_latency_ms = start_time.elapsed().as_millis() as u64;

        let mut final_res = ResolvedResult::new(
            results[0].url.clone(),
            Some(content),
            "aggregated",
            quality.score as f64,
        );
        final_res.metrics = Some(metrics);
        Ok(final_res)
    }

    /// Resolve directly with a specific provider
    pub async fn resolve_direct(
        &self,
        input: &str,
        provider: ProviderType,
    ) -> Result<ResolvedResult, ResolverError> {
        // Check cache first
        if let Some(cache) = self.cache.as_ref() {
            if let Ok(Some(mut res)) = cache.query_url(input).await {
                if let Some(content) = res.content.take() {
                    res.content = Some(compact_content(&content, self.config.max_chars));
                }
                return Ok(res);
            }
        }

        let result = if is_url(input) {
            self.rate_limiters.acquire(provider.name()).await;
            self.url_cascade
                .extract_with_provider(input, provider)
                .await
        } else {
            self.rate_limiters.acquire(provider.name()).await;
            let results = self
                .query_cascade
                .search_with_provider(
                    input,
                    provider,
                    self.config.exa_results,
                    self.config.tavily_results,
                )
                .await?;
            results
                .into_iter()
                .next()
                .ok_or_else(|| ResolverError::Provider("No results from provider".to_string()))
        };

        // Store in cache if successful
        if let Ok(res) = &result {
            if self.config.semantic_cache.enabled {
                if let Some(cache) = self.cache.as_ref() {
                    let _ = cache
                        .store(input, std::slice::from_ref(res), &res.source)
                        .await;
                }
            }
        }

        result
    }

    /// Access to routing memory
    pub fn routing_memory(&self) -> Arc<RwLock<RoutingMemory>> {
        self.routing_memory.clone()
    }

    /// Access to semantic cache
    pub fn cache(&self) -> Option<&SemanticCache> {
        self.cache.as_ref()
    }
}

// Note: Default trait removed because Resolver::new() is now async

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_url() {
        assert!(is_url("https://example.com"));
        assert!(is_url("http://example.com"));
        assert!(is_url("ftp://ftp.example.com"));
        assert!(!is_url("not a url"));
        assert!(!is_url("just some text"));
    }

    #[tokio::test]
    async fn test_resolver_creation() {
        let resolver = Resolver::new().await;
        assert!(resolver.config.max_chars > 0);
    }
}
