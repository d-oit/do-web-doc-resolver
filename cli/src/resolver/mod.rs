//! Resolver module - cascade orchestrator.
//!
//! Orchestrates the provider cascade for query and URL resolution.
//!
//! ## Module Structure
//!
//! - `cascade`: Shared utilities (URL detection, error classification)
//! - `url`: URL resolution cascade
//! - `query`: Query resolution cascade

mod aggregate;
pub mod cascade;
mod query;
mod url;
mod url_provider;

pub use cascade::is_url;

use crate::circuit_breaker::CircuitBreakerRegistry;
use crate::compaction::compact_content;
use crate::config::Config;
use crate::error::ResolverError;
use crate::negative_cache::NegativeCache;
use crate::providers::rate_limiter::RateLimiterRegistry;
use crate::routing_memory::RoutingMemory;
use crate::semantic_cache::SemanticCache;
use crate::state_store::PersistedState;
use crate::types::{ProviderType, ResolvedResult};
use std::result::Result;
use std::sync::{Arc, OnceLock};
use tokio::sync::RwLock;

static LINK_REGEX: OnceLock<regex::Regex> = OnceLock::new();

/// Extract links from content
pub(super) fn extract_links(content: &str) -> Vec<String> {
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
        let mut budget = cascade::request_budget(config);
        self.resolve_url_with_budget(url, config, &mut budget).await
    }

    /// Resolve a URL sharing the caller's request budget.
    pub(crate) async fn resolve_url_with_budget(
        &self,
        url: &str,
        config: &Config,
        budget: &mut crate::routing::ResolutionBudget,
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
                budget,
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

    /// Resolve directly with a specific provider
    pub async fn resolve_direct(
        &self,
        input: &str,
        provider: ProviderType,
    ) -> Result<ResolvedResult, ResolverError> {
        let mut budget = cascade::request_budget(&self.config);
        if !budget.can_try(provider.is_paid()) {
            return Err(ResolverError::Config(format!(
                "Provider {provider} rejected: {}",
                budget
                    .stop_reason
                    .as_deref()
                    .expect("denied budget has a stop reason")
            )));
        }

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
