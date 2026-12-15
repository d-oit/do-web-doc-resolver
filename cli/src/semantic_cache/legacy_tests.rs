//! Regression tests for cache rows written before the versioned key scheme.

#[cfg(feature = "semantic-cache")]
mod tests {
    use crate::Config;
    use crate::semantic_cache::SemanticCache;
    use crate::types::ResolvedResult;

    #[tokio::test]
    async fn test_legacy_rows_are_ignored() {
        let temp_dir = tempfile::tempdir().expect("Failed to create temp dir");
        let mut config = Config::default();
        config.semantic_cache.enabled = true;
        config.semantic_cache.path = temp_dir.path().to_str().unwrap().to_string();
        config.semantic_cache.threshold = 0.85;

        let cache = SemanticCache::new(&config)
            .await
            .expect("Failed to create cache")
            .expect("Cache should be enabled");

        // Pre-v2 rows used sorted-token ids and carried no cache_version marker,
        // so an old URL row can be told apart from a current one only by absence.
        let legacy_url = "https://example.org/a/b";
        let legacy_results = vec![ResolvedResult::new(
            legacy_url,
            Some("legacy page".to_string()),
            "jina",
            1.0,
        )];
        let mut metadata = std::collections::HashMap::new();
        metadata.insert(
            "query".to_string(),
            serde_json::Value::String(legacy_url.to_string()),
        );
        metadata.insert(
            "results".to_string(),
            serde_json::to_value(&legacy_results).expect("serialize legacy results"),
        );
        metadata.insert(
            "provider".to_string(),
            serde_json::Value::String("jina".to_string()),
        );
        metadata.insert(
            "timestamp".to_string(),
            serde_json::Value::String(chrono::Utc::now().to_rfc3339()),
        );

        let url_vector = cache.encode_query(legacy_url);
        cache
            .framework
            .inject_concept_with_metadata(
                SemanticCache::normalize_text(legacy_url, false),
                url_vector,
                metadata,
            )
            .await
            .expect("inject legacy URL concept");

        // The old URL row is unreachable, for its own URL and for another.
        assert!(
            cache
                .query_url(legacy_url)
                .await
                .expect("query legacy URL")
                .is_none()
        );
        assert!(
            cache
                .query_url("https://example.org/b/a")
                .await
                .expect("query other URL")
                .is_none()
        );

        // A legacy query row (same id, same vector) must not satisfy a probe.
        let legacy_query = "legacy sorted tokens";
        let legacy_key = SemanticCache::normalize_text(legacy_query, false);
        let query_results = vec![ResolvedResult::new(
            "https://example.org/page0",
            Some("Content for a legacy page".to_string()),
            "test_provider",
            0.9,
        )];
        let query_vector = cache.encode_query(legacy_query);
        let mut query_metadata = std::collections::HashMap::new();
        query_metadata.insert(
            "query".to_string(),
            serde_json::Value::String(legacy_query.to_string()),
        );
        query_metadata.insert(
            "results".to_string(),
            serde_json::to_value(&query_results).expect("serialize legacy query results"),
        );
        query_metadata.insert(
            "provider".to_string(),
            serde_json::Value::String("test_provider".to_string()),
        );
        query_metadata.insert(
            "timestamp".to_string(),
            serde_json::Value::String(chrono::Utc::now().to_rfc3339()),
        );

        cache
            .framework
            .inject_concept_with_metadata(legacy_key, query_vector, query_metadata)
            .await
            .expect("inject legacy query concept");

        assert!(
            cache
                .query(legacy_query)
                .await
                .expect("query legacy text")
                .is_none(),
            "legacy row without a cache_version must not satisfy a query"
        );
    }
}
