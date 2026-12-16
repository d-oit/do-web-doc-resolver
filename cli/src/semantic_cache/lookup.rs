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
