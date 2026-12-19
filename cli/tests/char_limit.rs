//! Cache hits must respect the current output character limit.

#[cfg(feature = "semantic-cache")]
mod char_limit_tests {
    use do_wdr_lib::config::Config;
    use do_wdr_lib::resolver::Resolver;
    use do_wdr_lib::types::ResolvedResult;
    use tempfile::TempDir;

    const LIMIT: usize = 100;

    fn test_config() -> (Config, TempDir) {
        let temp_dir = TempDir::new().expect("temp dir");
        let mut config = Config {
            max_chars: LIMIT,
            min_chars: 10,
            disable_routing_memory: true,
            ..Config::default()
        };
        config.semantic_cache.enabled = true;
        config.semantic_cache.path = temp_dir.path().to_str().unwrap().to_string();
        (config, temp_dir)
    }

    #[tokio::test]
    async fn query_cache_hit_is_limited_and_keeps_metrics() {
        let (config, _temp_dir) = test_config();
        let resolver = Resolver::with_config(config).await;
        let cache = resolver.cache().expect("semantic cache must be enabled");
        let query = "cached multi result query";

        let body = format!("{}{}", "a".repeat(45), "😀".repeat(60));
        let results = vec![
            ResolvedResult::new(
                "https://example.org/a",
                Some(format!("first {body}")),
                "serper",
                0.9,
            ),
            ResolvedResult::new(
                "https://example.org/b",
                Some(format!("second {body}")),
                "serper",
                0.9,
            ),
        ];
        cache.store(query, &results, "serper").await.expect("store");

        let resolved = resolver
            .resolve_query(query)
            .await
            .expect("resolve query cache hit");
        let content = resolved.content.as_deref().expect("content");
        assert!(
            content.chars().count() <= LIMIT,
            "got {} chars",
            content.chars().count()
        );
        assert!(!content.is_empty());

        let metrics = resolved.metrics.expect("metrics");
        assert!(metrics.cache_hit);
        assert!(metrics.provider_metrics.is_empty());
        assert!(metrics.total_latency_ms >= 1);
        assert_eq!(metrics.cascade_depth, 0);
    }

    #[tokio::test]
    async fn url_cache_hit_is_limited_and_keeps_metrics() {
        let (config, _temp_dir) = test_config();
        let resolver = Resolver::with_config(config).await;
        let cache = resolver.cache().expect("semantic cache must be enabled");
        let url = "https://example.org/docs/page";

        let body = format!("{}{}", "b".repeat(49), "😀".repeat(60));
        let results = vec![ResolvedResult::new(url, Some(body), "jina", 0.9)];
        cache.store(url, &results, "jina").await.expect("store");

        let resolved = resolver
            .resolve_url(url)
            .await
            .expect("resolve url cache hit");
        let content = resolved.content.as_deref().expect("content");
        assert!(
            content.chars().count() <= LIMIT,
            "got {} chars",
            content.chars().count()
        );
        assert_eq!(content.chars().count(), LIMIT);
        assert!(content.starts_with(&"b".repeat(49)));
        assert!(content.contains('😀'));

        let metrics = resolved.metrics.expect("metrics");
        assert!(metrics.cache_hit);
        assert!(metrics.provider_metrics.is_empty());
        assert!(metrics.total_latency_ms >= 1);
    }

    #[tokio::test]
    async fn aggregate_in_free_profile_prefers_url_cache_over_stale_synthesis() {
        let (config, _temp_dir) = test_config();
        let mut config = Config {
            profile: do_wdr_lib::types::Profile::Free,
            ..config
        };
        config.max_chars = 4000;
        let resolver = Resolver::with_config(config).await;
        let cache = resolver.cache().expect("semantic cache must be enabled");
        let url = "https://example.org/docs/page";

        let jina_text = format!("JINA BODY {}", "j".repeat(60));
        cache
            .store(
                url,
                &[ResolvedResult::new(
                    url,
                    Some(jina_text.clone()),
                    "jina",
                    0.9,
                )],
                "jina",
            )
            .await
            .expect("store url");
        let aggregate_key = format!("aggregated:{url}");
        cache
            .store(
                &aggregate_key,
                &[ResolvedResult::new(
                    url,
                    Some("STALE SYNTHESIS".to_string()),
                    "synthesis",
                    0.9,
                )],
                "synthesis",
            )
            .await
            .expect("store aggregate");

        let resolved = resolver
            .resolve_aggregated(url)
            .await
            .expect("aggregated resolve");
        assert_eq!(resolved.source, "aggregated");
        let content = resolved.content.as_deref().unwrap_or_default();
        assert!(content.contains("JINA BODY"));
        assert!(content.contains(url));
        assert!(!content.contains("STALE SYNTHESIS"));
    }
}
