use super::{SemanticCache, StdResult};
use crate::ResolverError;
use crate::types::ResolvedResult;

#[cfg(feature = "semantic-cache")]
use {serde_json::Value, std::collections::HashMap};

impl SemanticCache {
    #[cfg(feature = "semantic-cache")]
    pub async fn remove(&self, query: &str) -> StdResult<(), ResolverError> {
        let key = Self::cache_key(query);

        self.framework
            .delete_concept(&key)
            .await
            .map_err(|e| ResolverError::Cache(format!("delete failed: {e}")))?;

        tracing::info!("Removed from semantic cache: query='{}'", query);
        Ok(())
    }

    #[cfg(not(feature = "semantic-cache"))]
    #[allow(dead_code)]
    pub async fn remove(&self, _query: &str) -> StdResult<(), ResolverError> {
        Ok(())
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn query_url(&self, url: &str) -> StdResult<Option<ResolvedResult>, ResolverError> {
        self.query(url)
            .await
            .map(|opt| opt.and_then(|vec| vec.into_iter().next()))
    }

    #[cfg(not(feature = "semantic-cache"))]
    pub async fn query_url(&self, _url: &str) -> StdResult<Option<ResolvedResult>, ResolverError> {
        Ok(None)
    }

    /// Exact URL lookup that keeps storage and payload errors.
    ///
    /// Unlike `query_url`, a failed read or a malformed entry returns an
    /// error instead of collapsing to `Ok(None)`. Modes such as
    /// `--cache-only` need to tell a miss from an unreadable cache.
    #[cfg(feature = "semantic-cache")]
    pub async fn query_url_strict(
        &self,
        url: &str,
    ) -> StdResult<Option<ResolvedResult>, ResolverError> {
        let key = Self::cache_key(url);
        let kind = super::normalize::key_kind(&key);
        if kind != "url" {
            return Err(ResolverError::Cache(format!(
                "expected a URL cache key, got {kind} key for '{url}'"
            )));
        }

        let concept = self
            .framework
            .get_concept(&key)
            .await
            .map_err(|e| ResolverError::Cache(format!("read failed: {e}")))?;
        let Some(concept) = concept else {
            return Ok(None);
        };

        let metadata = &concept.metadata;
        let is_current = metadata.get("cache_version").and_then(|v| v.as_str())
            == Some(super::normalize::CACHE_METADATA_VERSION)
            && metadata.get("kind").and_then(|v| v.as_str()) == Some("url");
        if !is_current {
            // Legacy rows are not current entries and cannot satisfy the lookup.
            return Ok(None);
        }

        if let (Some(provider), Some(ts)) = (
            metadata.get("provider").and_then(|v| v.as_str()),
            metadata.get("timestamp").and_then(|v| v.as_str()),
        ) {
            if let Ok(ts) = chrono::DateTime::parse_from_rfc3339(ts) {
                let ttl_secs = self.config.get_ttl(provider);
                let age = chrono::Utc::now().signed_duration_since(ts);
                if age.num_seconds() > ttl_secs as i64 {
                    tracing::info!("Semantic cache entry expired for url='{}'", url);
                    let _ = self.framework.delete_concept(&key).await;
                    return Ok(None);
                }
            }
        }

        let results_value = metadata.get("results").ok_or_else(|| {
            ResolverError::Cache("malformed entry: 'results' metadata is missing".to_string())
        })?;
        let results: Vec<ResolvedResult> = serde_json::from_value(results_value.clone())
            .map_err(|e| ResolverError::Cache(format!("malformed entry: {e}")))?;
        self.hit_count
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        tracing::info!("Semantic cache EXACT HIT for url='{}'", url);
        Ok(results.into_iter().next())
    }

    #[cfg(not(feature = "semantic-cache"))]
    #[allow(dead_code)]
    pub async fn query_url_strict(
        &self,
        _url: &str,
    ) -> StdResult<Option<ResolvedResult>, ResolverError> {
        Ok(None)
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn query_provider(
        &self,
        query: &str,
        provider: &str,
    ) -> StdResult<Option<Vec<ResolvedResult>>, ResolverError> {
        self.query_scoped(query, Some(provider)).await
    }

    #[cfg(not(feature = "semantic-cache"))]
    pub async fn query_provider(
        &self,
        _query: &str,
        _provider: &str,
    ) -> StdResult<Option<Vec<ResolvedResult>>, ResolverError> {
        Ok(None)
    }

    #[cfg(feature = "semantic-cache")]
    pub async fn has_valid_entry(&self, query: &str) -> bool {
        let key = Self::cache_key(query);
        let kind = super::normalize::key_kind(&key);
        let is_current = |metadata: &HashMap<String, Value>, expected: &str| -> bool {
            metadata.get("cache_version").and_then(|v| v.as_str())
                == Some(super::normalize::CACHE_METADATA_VERSION)
                && metadata.get("kind").and_then(|v| v.as_str()) == Some(expected)
        };

        if let Ok(Some(concept)) = self.framework.get_concept(&key).await {
            if is_current(&concept.metadata, kind) {
                return true;
            }
        }

        if kind == "url" {
            return false;
        }

        let query_vector = self.encode_query(query);

        if let Ok(hits) = self.framework.probe(query_vector, 5).await {
            for (best_id, score) in hits {
                if score < self.config.threshold {
                    continue;
                }
                if let Ok(Some(concept)) = self.framework.get_concept(&best_id).await {
                    if is_current(&concept.metadata, "query") {
                        return true;
                    }
                }
            }
        }

        false
    }

    #[cfg(not(feature = "semantic-cache"))]
    pub async fn has_valid_entry(&self, _query: &str) -> bool {
        false
    }
}
