//! URL resolution logic.
//!
//! Handles the cascade for URL-based inputs.

use crate::bias_scorer::score_result;
use crate::circuit_breaker::CircuitBreakerRegistry;
use crate::compaction::compact_content;
use crate::config::routing_profile_defaults;
use crate::error::ResolverError;
use crate::link_validator::validate_links;
use crate::metrics::ResolveMetrics;
use crate::negative_cache::NegativeCache;
use crate::providers::rate_limiter::RateLimiterRegistry;
use crate::providers::{DirectFetchProvider, DoclingProvider, MistralBrowserProvider, OcrProvider};
use crate::providers::{FirecrawlProvider, JinaProvider, LlmsTxtProvider, ScrimProvider};
use crate::quality::score_content;
use crate::routing::{ResolutionBudget, plan_provider_order};
use crate::routing_memory::{Outcome, RoutingMemory};
use crate::semantic_cache::SemanticCache;
use crate::types::{ProviderType, ResolvedResult, RoutingDecision};
use std::collections::HashMap;
use std::result::Result;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

use super::cascade::{classify_error, extract_domain_or_default, is_safe_url};

/// URL cascade resolver
pub struct UrlCascade {
    pub(crate) llms_txt: LlmsTxtProvider,
    pub(crate) jina: JinaProvider,
    pub(crate) docling: DoclingProvider,
    pub(crate) ocr: OcrProvider,
    pub(crate) firecrawl: FirecrawlProvider,
    pub(crate) direct_fetch: DirectFetchProvider,
    pub(crate) mistral_browser: MistralBrowserProvider,
    pub(crate) scrim: ScrimProvider,
}

impl UrlCascade {
    /// Create new URL cascade
    pub fn new() -> Self {
        Self {
            llms_txt: LlmsTxtProvider::new(),
            jina: JinaProvider::new(),
            docling: DoclingProvider::new(),
            ocr: OcrProvider::new(),
            firecrawl: FirecrawlProvider::new(),
            direct_fetch: DirectFetchProvider::new(),
            mistral_browser: MistralBrowserProvider::new(),
            scrim: ScrimProvider::new(),
        }
    }

    /// Resolve a URL using the cascade
    #[allow(clippy::too_many_arguments)]
    pub async fn resolve(
        &self,
        url: &str,
        cache: Option<&SemanticCache>,
        config: &crate::config::Config,
        negative_cache: Arc<RwLock<NegativeCache>>,
        circuit_breakers: Arc<RwLock<CircuitBreakerRegistry>>,
        routing_memory: Arc<RwLock<RoutingMemory>>,
        rate_limiters: Arc<RateLimiterRegistry>,
        budget: &mut ResolutionBudget,
    ) -> Result<ResolvedResult, ResolverError> {
        let max_chars = config.max_chars;
        let min_chars = config.min_chars;
        let start_time = Instant::now();
        let mut metrics = ResolveMetrics::new();

        if !is_safe_url(url) {
            return Err(ResolverError::Auth(format!("URL blocked (SSRF): {url}")));
        }

        // Check for document or image format first
        if let Some(provider_type) = Self::check_format(url) {
            if !budget.can_try(provider_type.is_paid()) {
                return Err(ResolverError::Config(format!(
                    "Provider {provider_type} rejected: {}",
                    budget
                        .stop_reason
                        .as_deref()
                        .expect("denied budget has a stop reason")
                )));
            }
            let started = Instant::now();
            let result = self.extract_with_provider(url, provider_type).await;
            budget.record_attempt(
                provider_type.is_paid(),
                started.elapsed().as_millis() as u64,
            );
            return result;
        }

        // Check semantic cache
        if let Some(cache) = cache {
            if let Ok(Some(res)) = cache.query_url(url).await {
                let cache_latency = start_time.elapsed().as_millis() as u64;
                let mut res = res;
                metrics.record_semantic_cache_hit(cache_latency, res.score);
                if let Some(content) = res.content.take() {
                    res.content = Some(compact_content(&content, max_chars));
                }
                res.metrics = Some(metrics);
                return Ok(res);
            }
        }

        let profile_name = format!("{:?}", config.profile).to_lowercase();
        let profile_defaults = routing_profile_defaults(&profile_name);
        let mut routing_decisions = Vec::new();
        let mut best_free_result: Option<ResolvedResult> = None;
        let routing_key = extract_domain_or_default(url);

        let planned = {
            let routing_memory = routing_memory.read().await;
            plan_provider_order(
                url,
                true,
                if config.providers_order.is_empty() {
                    None
                } else {
                    Some(&config.providers_order)
                },
                &config.skip_providers,
                if config.disable_routing_memory {
                    None
                } else {
                    Some(&routing_memory)
                },
            )
        };

        for (idx, provider) in planned.iter().enumerate() {
            if provider.is_paid {
                if let Some(ref result) = best_free_result {
                    let score = result.score as f32;

                    let threshold = config
                        .routing
                        .min_free_quality_to_skip_paid
                        .unwrap_or(profile_defaults.min_free_quality_to_skip_paid);

                    if score >= threshold {
                        metrics.record_gate(score);
                        let mut final_res = result.clone();
                        final_res.metrics = Some(metrics);
                        final_res.routing_decisions = routing_decisions;
                        return Ok(final_res);
                    }
                }
            }

            if !budget.can_try(provider.is_paid) {
                if matches!(
                    budget.stop_reason.as_deref(),
                    Some("paid_disabled") | Some("max_paid_attempts")
                ) {
                    continue;
                }
                break;
            }

            let provider_type: ProviderType = provider
                .name
                .parse()
                .map_err(|e| ResolverError::Provider(format!("Invalid provider name: {e}")))?;

            // Check negative cache
            {
                let nc = negative_cache.read().await;
                if nc.should_skip(url, &provider.name) {
                    metrics.record_provider_detailed(
                        provider_type,
                        0,
                        false,
                        idx,
                        None,
                        false,
                        Some("negative_cache".into()),
                        budget.stop_reason.clone(),
                        true,
                        false,
                    );
                    routing_decisions.push(RoutingDecision {
                        provider: provider.name.clone(),
                        attempt_index: idx,
                        quality_score: None,
                        accepted: false,
                        skip_reason: Some("negative_cache".into()),
                        stop_reason: budget.stop_reason.clone(),
                        negative_cache_hit: true,
                        circuit_open: false,
                        paid_provider: provider.is_paid,
                    });
                    continue;
                }
            }

            // Check circuit breaker
            {
                let cb = circuit_breakers.read().await;
                if cb.is_open(&provider.name) {
                    metrics.record_provider_detailed(
                        provider_type,
                        0,
                        false,
                        idx,
                        None,
                        false,
                        Some("circuit_open".into()),
                        budget.stop_reason.clone(),
                        false,
                        true,
                    );
                    routing_decisions.push(RoutingDecision {
                        provider: provider.name.clone(),
                        attempt_index: idx,
                        quality_score: None,
                        accepted: false,
                        skip_reason: Some("circuit_open".into()),
                        stop_reason: budget.stop_reason.clone(),
                        negative_cache_hit: false,
                        circuit_open: true,
                        paid_provider: provider.is_paid,
                    });
                    continue;
                }
            }

            // Acquire rate limit token
            rate_limiters.acquire(&provider.name).await;

            let started = Instant::now();
            let result = self.extract_with_provider(url, provider_type).await;
            let latency = started.elapsed().as_millis() as u64;
            budget.record_attempt(provider.is_paid, latency);
            metrics.budget_elapsed_ms = budget.elapsed_ms;
            metrics.cascade_depth = idx + 1;

            match result {
                Ok(mut res) => {
                    let content_str = res.content.as_deref().unwrap_or("");
                    let links = super::extract_links(content_str);
                    let threshold = config
                        .quality_threshold
                        .unwrap_or(profile_defaults.quality_threshold);
                    let quality = score_content(content_str, &links, threshold);

                    let acceptable = quality.acceptable && res.is_valid(min_chars);

                    metrics.record_provider_detailed(
                        provider_type,
                        latency,
                        true,
                        idx,
                        Some(quality.score),
                        acceptable,
                        None,
                        budget.stop_reason.clone(),
                        false,
                        false,
                    );
                    routing_decisions.push(RoutingDecision {
                        provider: provider.name.clone(),
                        attempt_index: idx,
                        quality_score: Some(quality.score),
                        accepted: acceptable,
                        skip_reason: None,
                        stop_reason: budget.stop_reason.clone(),
                        negative_cache_hit: false,
                        circuit_open: false,
                        paid_provider: provider.is_paid,
                    });

                    if acceptable {
                        res.validated_links = validate_links(&links).await;
                        res.score = score_result(&res.url, content_str);
                        res.metrics = Some(metrics.clone());
                        res.routing_decisions = routing_decisions.clone();
                        // Keep the full source in the cache so a later request
                        // with a larger limit can display more than this one.
                        let full_result = res.clone();
                        res.content = Some(compact_content(content_str, max_chars));

                        // Record success
                        {
                            let mut cb = circuit_breakers.write().await;
                            cb.record_success(&provider.name);
                        }
                        if !config.disable_routing_memory {
                            let mut rm = routing_memory.write().await;
                            rm.record_outcome(
                                &routing_key,
                                &provider.name,
                                Outcome::Success,
                                latency,
                                quality.score,
                                true,
                            );
                        }
                        if let Some(cache) = cache {
                            let _ = cache.store(url, &[full_result], &res.source).await;
                        }

                        if provider.is_paid {
                            return Ok(res);
                        } else {
                            let better_than_free = match best_free_result.as_ref() {
                                Some(best) => (quality.score as f64) > best.score,
                                None => true,
                            };
                            if better_than_free {
                                let mut candidate = res.clone();
                                candidate.score = quality.score as f64;
                                best_free_result = Some(candidate);
                            }

                            let threshold = config
                                .routing
                                .min_free_quality_to_skip_paid
                                .unwrap_or(profile_defaults.min_free_quality_to_skip_paid);

                            if quality.score >= threshold {
                                metrics.record_gate(quality.score);
                                res.metrics = Some(metrics);
                                res.score = quality.score as f64;
                                return Ok(res);
                            }
                        }
                    } else {
                        // Record thin content
                        {
                            let mut nc = negative_cache.write().await;
                            nc.insert(
                                url,
                                &provider.name,
                                "thin_content",
                                Duration::from_secs(config.negative_cache_ttl_secs),
                                HashMap::new(),
                            );
                        }
                        if !config.disable_routing_memory {
                            let mut rm = routing_memory.write().await;
                            rm.record_outcome(
                                &routing_key,
                                &provider.name,
                                Outcome::LowQuality,
                                latency,
                                quality.score,
                                false,
                            );
                        }
                    }
                }
                Err(err) => {
                    let reason = classify_error(&err);
                    metrics.record_provider_detailed(
                        provider_type,
                        latency,
                        false,
                        idx,
                        None,
                        false,
                        Some(reason.clone()),
                        budget.stop_reason.clone(),
                        false,
                        false,
                    );
                    routing_decisions.push(RoutingDecision {
                        provider: provider.name.clone(),
                        attempt_index: idx,
                        quality_score: None,
                        accepted: false,
                        skip_reason: Some(reason.clone()),
                        stop_reason: budget.stop_reason.clone(),
                        negative_cache_hit: false,
                        circuit_open: false,
                        paid_provider: provider.is_paid,
                    });

                    if !config.disable_routing_memory {
                        let mut rm = routing_memory.write().await;
                        rm.record_outcome(
                            &routing_key,
                            &provider.name,
                            Outcome::from_reason(&reason),
                            latency,
                            0.0,
                            false,
                        );
                    }

                    if matches!(reason.as_str(), "timeout" | "provider_5xx" | "rate_limited") {
                        let mut cb = circuit_breakers.write().await;
                        cb.record_failure(
                            &provider.name,
                            config.circuit_breaker_threshold as usize,
                            Duration::from_secs(config.circuit_breaker_cooldown_secs),
                        );
                    }

                    {
                        let mut nc = negative_cache.write().await;
                        nc.insert(
                            url,
                            &provider.name,
                            reason,
                            Duration::from_secs(config.error_cache_ttl_secs),
                            HashMap::new(),
                        );
                    }
                }
            }
        }

        if let Some(mut result) = best_free_result {
            result.metrics = Some(metrics);
            result.routing_decisions = routing_decisions;
            return Ok(result);
        }

        Err(ResolverError::Provider(
            "No URL resolution method available".to_string(),
        ))
    }
}

impl Default for UrlCascade {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
#[path = "url_tests.rs"]
mod tests;
