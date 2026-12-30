use super::{SemanticCache, StdResult};
use crate::ResolverError;
use crate::config::Config;
use crate::types::ResolvedResult;

#[cfg(feature = "semantic-cache")]
use {
    chaotic_semantic_memory::encoder::TextEncoder,
    chaotic_semantic_memory::prelude::*,
    serde_json::Value,
    std::collections::HashMap,
    std::sync::{Mutex, OnceLock},
};

#[cfg(feature = "semantic-cache")]
static GLOBAL_ENCODER: OnceLock<TextEncoder> = OnceLock::new();

impl SemanticCache {
    /// Internal normalization for cache keys and semantic comparison.
    /// Delegates to the shared helper so call sites stay unchanged.
    #[cfg(feature = "semantic-cache")]
    pub(crate) fn normalize_text(text: &str, filter_stop_words: bool) -> String {
        super::normalize::normalize_text(text, filter_stop_words)
    }

    /// Versioned, type-separated cache key for an input.
    #[cfg(feature = "semantic-cache")]
    pub(crate) fn cache_key(text: &str) -> String {
        super::normalize::cache_key(text)
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn new(config: &Config) -> StdResult<Option<Self>, ResolverError> {
        if !config.semantic_cache.enabled {
            tracing::debug!("Semantic cache disabled");
            return Ok(None);
        }

        let mut cache_config = config.semantic_cache.clone();

        let mut ttls = std::collections::HashMap::new();
        ttls.insert("firecrawl".into(), config.cache.ttl.firecrawl);
        ttls.insert("exa".into(), config.cache.ttl.exa);
        ttls.insert("exa_mcp".into(), config.cache.ttl.exa);
        ttls.insert("tavily".into(), config.cache.ttl.tavily);
        ttls.insert("serper".into(), config.cache.ttl.serper);
        ttls.insert("jina".into(), config.cache.ttl.jina);
        ttls.insert("mistral".into(), config.cache.ttl.mistral);
        ttls.insert("mistral_browser".into(), config.cache.ttl.mistral);
        ttls.insert("mistral_websearch".into(), config.cache.ttl.mistral);
        ttls.insert("duckduckgo".into(), config.cache.ttl.duckduckgo);
        ttls.insert("scrim".into(), config.cache.ttl.llms_txt);
        ttls.insert("scrim_search".into(), config.cache.ttl.llms_txt);
        ttls.insert("llms_txt".into(), config.cache.ttl.llms_txt);
        ttls.insert("synthesis".into(), config.cache.ttl.synthesis);
        ttls.insert("default".into(), config.cache.ttl.default);
        cache_config.ttls = Some(ttls);

        tracing::info!(
            "Initializing semantic cache at '{}' with threshold {}",
            cache_config.path,
            cache_config.threshold
        );

        if let Err(e) = std::fs::create_dir_all(&cache_config.path) {
            tracing::warn!("Failed to create cache directory: {}", e);
            return Ok(None);
        }

        let db_path = std::path::Path::new(&cache_config.path).join("semantic.db");

        let framework = ChaoticSemanticFramework::builder()
            .with_local_db(db_path.to_str().unwrap_or("memory.db"))
            .with_max_concepts(cache_config.max_entries)
            .build()
            .await
            .map_err(|e| ResolverError::Config(e.to_string()))?;

        // Warm up the encoder in a background task to pay the ~1s loading cost upfront
        // This ensures the first semantic hit in a long-running session is fast,
        // and for CLI it makes the 'init' phase include model loading.
        tokio::task::spawn_blocking(|| {
            let _ = GLOBAL_ENCODER.get_or_init(|| {
                tracing::info!("Warming up text encoder in background...");
                TextEncoder::new_code_aware()
            });
        });

        Ok(Some(Self {
            framework,
            config: cache_config,
            embedding_cache: Mutex::new(HashMap::new()),
            hit_count: std::sync::atomic::AtomicUsize::new(0),
            miss_count: std::sync::atomic::AtomicUsize::new(0),
        }))
    }

    #[cfg(not(feature = "semantic-cache"))]
    pub async fn new(_config: &Config) -> StdResult<Option<Self>, ResolverError> {
        Ok(None)
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn query(
        &self,
        query: &str,
    ) -> StdResult<Option<Vec<ResolvedResult>>, ResolverError> {
        self.query_scoped(query, None).await
    }

    /// Look up a query, optionally restricted to one provider.
    ///
    /// URL inputs use exact keys only. A similarity probe could return a
    /// different page whose tokens sort the same (`/a/b` vs `/b/a`), which is a
    /// wrong-answer bug rather than a cache miss.
    #[cfg(feature = "semantic-cache")]
    pub(super) async fn query_scoped(
        &self,
        query: &str,
        provider: Option<&str>,
    ) -> StdResult<Option<Vec<ResolvedResult>>, ResolverError> {
        let key = Self::cache_key(query);
        let kind = super::normalize::key_kind(&key);
        let normalized = Self::normalize_text(query, false);

        let is_expired = |metadata: &HashMap<String, Value>| -> bool {
            if let (Some(provider_val), Some(ts_val)) =
                (metadata.get("provider"), metadata.get("timestamp"))
            {
                if let (Some(cached_provider), Some(ts_str)) =
                    (provider_val.as_str(), ts_val.as_str())
                {
                    if let Ok(ts) = chrono::DateTime::parse_from_rfc3339(ts_str) {
                        let ttl_secs = self.config.get_ttl(cached_provider);
                        let age = chrono::Utc::now().signed_duration_since(ts);
                        return age.num_seconds() > ttl_secs as i64;
                    }
                }
            }
            false
        };

        if let Ok(Some(concept)) = self.framework.get_concept(&key).await {
            let provider_matches = provider.is_none_or(|expected| {
                concept.metadata.get("provider").and_then(|v| v.as_str()) == Some(expected)
            });
            if super::is_current_entry(&concept.metadata, kind) && provider_matches {
                if is_expired(&concept.metadata) {
                    tracing::info!("Semantic cache entry expired for query='{}'", query);
                    let _ = self.framework.delete_concept(&key).await;
                    return Ok(None);
                }
                if let Some(results_value) = concept.metadata.get("results") {
                    if let Ok(results) =
                        serde_json::from_value::<Vec<ResolvedResult>>(results_value.clone())
                    {
                        self.hit_count
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        tracing::info!("Semantic cache EXACT HIT for query='{}'", query);
                        return Ok(Some(results));
                    }
                }
            }
        }

        if kind == "url" {
            return Ok(None);
        }

        let query_vector = self.encode_query(query);

        let hits = self
            .framework
            .probe(query_vector, 5)
            .await
            .map_err(|e| ResolverError::Cache(format!("probe failed: {e}")))?;

        if hits.is_empty() {
            tracing::debug!("Semantic cache miss for query='{}'", query);
            self.miss_count
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            return Ok(None);
        }

        // Dynamic threshold adjustment: if query is very short, be more strict
        let effective_threshold = if normalized.len() < 10 {
            self.config.threshold.max(0.92)
        } else {
            self.config.threshold
        };

        for (best_id, best_score) in hits {
            if best_score < effective_threshold {
                continue;
            }
            let concept = match self.framework.get_concept(&best_id).await {
                Ok(Some(concept)) => concept,
                _ => continue,
            };
            if !super::is_current_entry(&concept.metadata, "query") {
                // Legacy rows and URL rows never satisfy a query.
                continue;
            }
            if let Some(expected) = provider {
                if concept.metadata.get("provider").and_then(|v| v.as_str()) != Some(expected) {
                    continue;
                }
            }
            if is_expired(&concept.metadata) {
                tracing::info!(
                    "Semantic cache entry expired (semantic) for id: {}",
                    best_id
                );
                let _ = self.framework.delete_concept(&best_id).await;
                continue;
            }
            if !super::identity::matches(query, &concept.metadata) {
                tracing::debug!(
                    "Semantic cache candidate rejected for query='{}' (id: {})",
                    query,
                    best_id
                );
                continue;
            }

            if let Some(results_value) = concept.metadata.get("results") {
                if let Ok(results) =
                    serde_json::from_value::<Vec<ResolvedResult>>(results_value.clone())
                {
                    self.hit_count
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    tracing::info!(
                        "Semantic cache HIT for query='{}' (score: {:.2}, id: {})",
                        query,
                        best_score,
                        best_id
                    );

                    // Optimization: alias this semantic hit as an exact hit for next time.
                    if provider.is_none() && best_score > 0.95 {
                        let alias_provider = concept
                            .metadata
                            .get("provider")
                            .and_then(|v| v.as_str())
                            .unwrap_or("cache_alias")
                            .to_string();
                        let _ = self
                            .store_alias(query, &results, query_vector, &alias_provider)
                            .await;
                    }
                    return Ok(Some(results));
                }
            }
        }

        tracing::debug!(
            "Semantic cache miss for query='{}' (best score below {})",
            query,
            effective_threshold
        );
        self.miss_count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(None)
    }

    #[cfg(not(feature = "semantic-cache"))]
    #[allow(dead_code)]
    pub async fn query(
        &self,
        _query: &str,
    ) -> StdResult<Option<Vec<ResolvedResult>>, ResolverError> {
        Ok(None)
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn store(
        &self,
        query: &str,
        results: &[ResolvedResult],
        provider: &str,
    ) -> StdResult<(), ResolverError> {
        let key = Self::cache_key(query);
        let kind = super::normalize::key_kind(&key);
        let query_vector = self.encode_query(query);

        // Redundancy pruning is for query rows only. URL rows must never
        // suppress each other, even when their tokens sort identically.
        if kind == "query" {
            if let Ok(hits) = self.framework.probe(query_vector, 5).await {
                for (best_id, best_score) in hits {
                    if best_score <= 0.98 {
                        continue;
                    }
                    let Ok(Some(existing)) = self.framework.get_concept(&best_id).await else {
                        continue;
                    };
                    if !super::is_current_entry(&existing.metadata, "query") {
                        continue;
                    }
                    // A different query identity needs its own row even when
                    // its embedding is nearly identical.
                    if !super::identity::matches(query, &existing.metadata) {
                        continue;
                    }
                    // If score is extremely high (>0.995), always skip to avoid database bloat.
                    // High similarity often indicates near-duplicate normalization results.
                    if best_score > 0.995 {
                        tracing::info!(
                            "Skipping store for query='{}': extremely similar entry already exists (id: {}, score: {:.4})",
                            query,
                            best_id,
                            best_score
                        );
                        return Ok(());
                    }

                    // If similarity is very high (>0.98), check if content is identical
                    if let (Some(existing_results), Some(new_results)) = (
                        existing.metadata.get("results"),
                        serde_json::to_value(results).ok(),
                    ) {
                        if existing_results == &new_results {
                            tracing::info!(
                                "Skipping store for query='{}': identical result already exists (id: {}, score: {:.4})",
                                query,
                                best_id,
                                best_score
                            );
                            return Ok(());
                        }
                    }
                }
            }
        }

        let mut metadata = HashMap::new();
        metadata.insert("query".to_string(), Value::String(query.to_string()));
        metadata.insert(
            "results".to_string(),
            serde_json::to_value(results)
                .map_err(|e| ResolverError::Cache(format!("serialize results: {e}")))?,
        );
        metadata.insert("provider".to_string(), Value::String(provider.to_string()));
        metadata.insert(
            "timestamp".to_string(),
            Value::String(chrono::Utc::now().to_rfc3339()),
        );
        metadata.insert(
            "cache_version".to_string(),
            Value::String(super::normalize::metadata_version(kind).to_string()),
        );
        metadata.insert("kind".to_string(), Value::String(kind.to_string()));

        self.framework
            .inject_concept_with_metadata(key, query_vector, metadata)
            .await
            .map_err(|e| ResolverError::Cache(format!("inject failed: {e}")))?;
        if kind == "query" {
            // The framework does not invalidate its similarity cache when a
            // new concept id is inserted, so a probe would miss the new row.
            self.framework.clear_similarity_cache().await;
        }

        tracing::info!(
            "Stored result in semantic cache: provider={}, query='{}'",
            provider,
            query
        );
        Ok(())
    }

    #[cfg(not(feature = "semantic-cache"))]
    #[allow(dead_code)]
    pub async fn store(
        &self,
        _query: &str,
        _results: &[ResolvedResult],
        _provider: &str,
    ) -> StdResult<(), ResolverError> {
        Ok(())
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn store_alias(
        &self,
        query: &str,
        results: &[ResolvedResult],
        vector: HVec10240,
        provider: &str,
    ) -> StdResult<(), ResolverError> {
        let key = Self::cache_key(query);

        let mut metadata = std::collections::HashMap::new();
        metadata.insert(
            "query".to_string(),
            serde_json::Value::String(query.to_string()),
        );
        metadata.insert(
            "results".to_string(),
            serde_json::to_value(results)
                .map_err(|e| ResolverError::Cache(format!("serialize results: {e}")))?,
        );
        metadata.insert(
            "provider".to_string(),
            serde_json::Value::String(provider.to_string()),
        );
        metadata.insert(
            "timestamp".to_string(),
            serde_json::Value::String(chrono::Utc::now().to_rfc3339()),
        );
        metadata.insert(
            "cache_version".to_string(),
            serde_json::Value::String(super::normalize::metadata_version("query").to_string()),
        );
        metadata.insert(
            "kind".to_string(),
            serde_json::Value::String("query".to_string()),
        );

        self.framework
            .inject_concept_with_metadata(key, vector, metadata)
            .await
            .map_err(|e| ResolverError::Cache(format!("inject alias failed: {e}")))?;
        self.framework.clear_similarity_cache().await;

        Ok(())
    }

    #[cfg(not(feature = "semantic-cache"))]
    #[allow(dead_code)]
    pub async fn store_alias(
        &self,
        _query: &str,
        _results: &[ResolvedResult],
        _vector: (),
        _provider: &str,
    ) -> StdResult<(), ResolverError> {
        Ok(())
    }

    #[cfg(feature = "semantic-cache")]
    pub(crate) fn encode_query(&self, query: &str) -> HVec10240 {
        let start = std::time::Instant::now();
        let normalized = Self::normalize_text(query, true);

        if let Ok(cache) = self.embedding_cache.lock() {
            if let Some(vec) = cache.get(&normalized) {
                tracing::debug!("Embedding cache hit in {}ms", start.elapsed().as_millis());
                return *vec;
            }
        }

        tracing::debug!("Encoding query: '{}'", normalized);
        let encoder_start = std::time::Instant::now();
        let encoder = GLOBAL_ENCODER.get_or_init(|| {
            tracing::info!("Loading text encoder (first use)... ");
            TextEncoder::new_code_aware()
        });
        tracing::debug!("Encoder ready in {}ms", encoder_start.elapsed().as_millis());

        let encode_start = std::time::Instant::now();
        let vec = encoder.encode(&normalized);
        tracing::debug!("Text encoded in {}ms", encode_start.elapsed().as_millis());

        if let Ok(mut cache) = self.embedding_cache.lock() {
            if cache.len() < 1000 {
                cache.insert(normalized, vec);
            }
        }

        vec
    }

    #[cfg(not(feature = "semantic-cache"))]
    #[allow(dead_code, clippy::unused_unit)]
    pub(crate) fn encode_query(&self, _query: &str) -> () {}
}
