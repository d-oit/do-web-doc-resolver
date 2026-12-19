//! Aggregated resolution: fan out over providers, then synthesize or merge.
//!
//! One request budget governs both the retrieval fan-out and the terminal
//! synthesis call, so a paid dispatch can never exceed the profile's limits.

use crate::compaction::compact_content;
use crate::config::Config;
use crate::error::ResolverError;
use crate::metrics::ResolveMetrics;
use crate::quality::score_content;
use crate::routing::ResolutionBudget;
use crate::synthesis::{deterministic_merge, synthesize_results};
use crate::types::{ProviderType, ResolvedResult};
use std::result::Result;
use std::time::Instant;

use super::cascade::request_budget;
use super::{Resolver, extract_links, is_url};

impl Resolver {
    /// Resolve and aggregate multiple results
    pub async fn resolve_aggregated(&self, input: &str) -> Result<ResolvedResult, ResolverError> {
        let result = self.aggregate(input).await?;
        Ok(limit_aggregate(result, self.config.max_chars))
    }

    async fn aggregate(&self, input: &str) -> Result<ResolvedResult, ResolverError> {
        let start_time = Instant::now();
        let mut metrics = ResolveMetrics::new();
        let query = input;
        let mut budget = request_budget(&self.config);
        let synthesis_allowed_at_entry = budget.can_try(true);

        // Check semantic cache for aggregated/synthesized result. When paid
        // calls are forbidden the cache is bypassed: a stored synthesis would
        // replace the local merge the caller asked for.
        if synthesis_allowed_at_entry {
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
        }

        let results = if is_url(input) {
            vec![
                self.resolve_url_with_budget(input, &self.config, &mut budget)
                    .await?,
            ]
        } else {
            collect_query_results(&self.config, &mut budget, |pt| async move {
                self.rate_limiters.acquire(pt.name()).await;
                self.query_cascade
                    .search_with_provider(
                        query,
                        pt,
                        self.config.exa_results,
                        self.config.tavily_results,
                    )
                    .await
            })
            .await
        };

        if results.is_empty() {
            return Err(ResolverError::Provider(
                "No results to aggregate".to_string(),
            ));
        }

        self.finish_aggregation(
            query,
            &results,
            &mut budget,
            self.config.api_key("mistral").as_deref(),
            start_time,
            metrics,
        )
        .await
    }

    /// Turn retrieved results into one answer: synthesis when the budget and a
    /// key allow it, deterministic merge otherwise.
    async fn finish_aggregation(
        &self,
        query: &str,
        results: &[ResolvedResult],
        budget: &mut ResolutionBudget,
        api_key: Option<&str>,
        start_time: Instant,
        mut metrics: ResolveMetrics,
    ) -> Result<ResolvedResult, ResolverError> {
        if budget.can_try(true) {
            if let Some(api_key) = api_key {
                let model = std::env::var("DO_WDR_SYNTHESIS_MODEL")
                    .unwrap_or_else(|_| "mistral-small-latest".to_string());
                let synthesis_start = Instant::now();
                match synthesize_results(
                    query,
                    results,
                    api_key,
                    &model,
                    self.cache.as_ref(),
                    &self.config,
                    &mut metrics,
                )
                .await
                {
                    Ok(synthesized) => {
                        let synthesis_latency = synthesis_start.elapsed().as_millis() as u64;
                        budget.record_attempt(true, synthesis_latency);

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
                                let cache_key = format!("aggregated:{query}");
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
        }

        // Fallback to deterministic merge for 2026 standards compliance
        let content = deterministic_merge(results);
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
}

/// Apply the configured output limit to aggregated content.
fn limit_aggregate(mut result: ResolvedResult, max_chars: usize) -> ResolvedResult {
    if let Some(content) = result.content.as_deref() {
        result.content = Some(compact_content(content, max_chars));
    }
    result
}

/// Fan out over query providers under one shared budget.
async fn collect_query_results<F, Fut>(
    config: &Config,
    budget: &mut ResolutionBudget,
    mut search: F,
) -> Vec<ResolvedResult>
where
    F: FnMut(ProviderType) -> Fut,
    Fut: Future<Output = Result<Vec<ResolvedResult>, ResolverError>>,
{
    let providers: Vec<ProviderType> = if config.providers_order.is_empty() {
        vec![
            ProviderType::ExaMcp,
            ProviderType::Exa,
            ProviderType::Tavily,
        ]
    } else {
        config
            .providers_order
            .iter()
            .filter_map(|p| p.parse::<ProviderType>().ok())
            .filter(|pt| pt.is_query_provider())
            .collect()
    };

    let mut all_results = Vec::new();
    for pt in providers {
        if config.is_skipped(pt.name()) {
            continue;
        }
        if !budget.can_try(pt.is_paid()) {
            if matches!(
                budget.stop_reason.as_deref(),
                Some("paid_disabled") | Some("max_paid_attempts")
            ) {
                continue;
            }
            break;
        }
        let started = Instant::now();
        let outcome = search(pt).await;
        budget.record_attempt(pt.is_paid(), started.elapsed().as_millis() as u64);
        if let Ok(res) = outcome {
            all_results.extend(res);
        }
        if all_results.len() >= config.output_limit {
            break;
        }
    }
    all_results
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    fn fixture(source: &str, body: &str) -> ResolvedResult {
        ResolvedResult::new("https://example.org/a", Some(body.to_string()), source, 0.9)
    }

    fn config_with(profile: crate::types::Profile) -> Config {
        Config {
            profile,
            disable_routing_memory: true,
            ..Config::default()
        }
    }

    #[tokio::test]
    async fn free_collects_only_free_providers_in_order() {
        let config = config_with(crate::types::Profile::Free);
        let mut budget = request_budget(&config);
        let mut called = Vec::new();
        let results = collect_query_results(&config, &mut budget, |pt| {
            called.push(pt);
            async move { Ok(vec![fixture("exa_mcp", "body")]) }
        })
        .await;

        // The default aggregate list is Exa MCP, Exa SDK, Tavily; Free admits
        // only the free entry.
        assert_eq!(called, vec![ProviderType::ExaMcp]);
        assert_eq!(results.len(), 1);
        assert_eq!(budget.paid_attempts, 0);
    }

    #[tokio::test]
    async fn paid_only_selection_makes_no_calls() {
        let config = Config {
            providers_order: vec!["exa".to_string(), "tavily".to_string()],
            ..config_with(crate::types::Profile::Free)
        };
        let mut budget = request_budget(&config);
        let mut called = Vec::new();
        let results = collect_query_results(&config, &mut budget, |pt| {
            called.push(pt);
            async move { Ok(vec![fixture("exa", "body")]) }
        })
        .await;

        assert!(called.is_empty());
        assert!(results.is_empty());
        assert_eq!(budget.stop_reason.as_deref(), Some("paid_disabled"));
    }

    #[tokio::test]
    async fn paid_cap_keeps_later_free_provider() {
        let config = Config {
            providers_order: vec!["exa".to_string(), "duckduckgo".to_string()],
            max_paid_attempts: Some(1),
            ..config_with(crate::types::Profile::Balanced)
        };
        let mut budget = request_budget(&config);
        let mut called = Vec::new();
        let results = collect_query_results(&config, &mut budget, |pt| {
            called.push(pt);
            async move {
                if pt == ProviderType::Exa {
                    Err(ResolverError::Provider("boom".to_string()))
                } else {
                    Ok(vec![fixture("duckduckgo", "free body")])
                }
            }
        })
        .await;

        assert_eq!(called.len(), 2);
        assert_eq!(called[0], ProviderType::Exa);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].source, "duckduckgo");
        assert_eq!(budget.paid_attempts, 1);
    }

    #[tokio::test]
    async fn finish_aggregation_falls_back_when_paid_forbidden() {
        let config = config_with(crate::types::Profile::Free);
        let resolver = Resolver::with_config(config).await;
        let mut budget = request_budget(&resolver.config);
        let results = vec![fixture("jina", "merged fixture text")];

        let res = resolver
            .finish_aggregation(
                "query",
                &results,
                &mut budget,
                Some("test_key"),
                Instant::now(),
                ResolveMetrics::new(),
            )
            .await
            .expect("merge");

        assert_eq!(res.source, "aggregated");
        assert!(
            res.content
                .as_deref()
                .unwrap_or_default()
                .contains("merged fixture text")
        );
    }

    #[tokio::test]
    async fn finish_aggregation_falls_back_when_paid_cap_spent() {
        let config = config_with(crate::types::Profile::Balanced);
        let resolver = Resolver::with_config(config).await;
        let mut budget = request_budget(&resolver.config);
        budget.max_paid_attempts = 0;
        let results = vec![fixture("jina", "merged fixture text")];

        let res = resolver
            .finish_aggregation(
                "query",
                &results,
                &mut budget,
                Some("test_key"),
                Instant::now(),
                ResolveMetrics::new(),
            )
            .await
            .expect("merge");

        assert_eq!(res.source, "aggregated");
    }

    #[tokio::test]
    async fn finish_aggregation_synthesizes_with_fresh_paid_budget() {
        let config = config_with(crate::types::Profile::Balanced);
        let resolver = Resolver::with_config(config).await;
        let mut budget = request_budget(&resolver.config);
        let results = vec![fixture("jina", "merged fixture text")];

        let res = resolver
            .finish_aggregation(
                "query",
                &results,
                &mut budget,
                Some("test_key"),
                Instant::now(),
                ResolveMetrics::new(),
            )
            .await
            .expect("synthesis");

        assert_eq!(res.source, "synthesis");
        assert_eq!(budget.paid_attempts, 1);
    }

    #[tokio::test]
    async fn resolve_direct_rejects_paid_provider_in_free_profile() {
        let resolver = Resolver::with_config(config_with(crate::types::Profile::Free)).await;
        let err = resolver
            .resolve_direct("query", ProviderType::Exa)
            .await
            .expect_err("free profile must reject Exa");
        assert_eq!(
            err.to_string(),
            "Configuration error: Provider exa rejected: paid_disabled"
        );
    }

    #[tokio::test]
    async fn resolve_direct_rejects_paid_provider_at_zero_cap() {
        let config = Config {
            max_paid_attempts: Some(0),
            ..config_with(crate::types::Profile::Balanced)
        };
        let resolver = Resolver::with_config(config).await;
        let err = resolver
            .resolve_direct("https://example.org/page", ProviderType::Firecrawl)
            .await
            .expect_err("zero paid cap must reject Firecrawl");
        assert_eq!(
            err.to_string(),
            "Configuration error: Provider firecrawl rejected: max_paid_attempts"
        );
    }

    #[test]
    fn limit_aggregate_caps_unicode_content() {
        let body = "😀".repeat(120);
        let limited = limit_aggregate(fixture("synthesis", &body), 100);
        assert_eq!(limited.source, "synthesis");
        assert_eq!(limited.content.as_deref().unwrap().chars().count(), 100);
    }
}
