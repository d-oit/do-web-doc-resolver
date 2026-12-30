//! Regression tests for exact query identity and the similarity-hit guard (#844).

use super::{SemanticCache, normalize};
use crate::Config;
use crate::types::ResolvedResult;
use std::path::Path;

async fn open_cache(path: &Path) -> SemanticCache {
    let mut config = Config::default();
    config.semantic_cache.enabled = true;
    config.semantic_cache.path = path.to_str().expect("temp path").to_string();
    config.semantic_cache.threshold = 0.85;
    SemanticCache::new(&config)
        .await
        .expect("create cache")
        .expect("cache enabled")
}

fn payload(tag: &str) -> Vec<ResolvedResult> {
    vec![ResolvedResult::new(
        format!("https://example.org/{tag}"),
        Some(format!("payload for {tag}")),
        "test_provider",
        0.9,
    )]
}

fn url_of(results: &[ResolvedResult]) -> &str {
    &results[0].url
}

async fn concept_exists(cache: &SemanticCache, key: &str) -> bool {
    cache
        .framework
        .get_concept(key)
        .await
        .expect("read concept")
        .is_some()
}

async fn assert_pair_isolated(first: &str, second: &str) {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let path = temp_dir.path();

    {
        let cache = open_cache(path).await;
        cache
            .store(first, &payload("first"), "test_provider")
            .await
            .expect("store first");
        let first_hit = cache
            .query(first)
            .await
            .expect("query first")
            .expect("first hit");
        assert_eq!(url_of(&first_hit), "https://example.org/first");

        // Probe before storing the second query: the vector search surfaces
        // the first row, but the identity guard must turn it into a miss and
        // must not create an alias.
        let raw_hits = cache
            .framework
            .probe(cache.encode_query(second), 5)
            .await
            .expect("raw probe");
        assert!(
            raw_hits
                .iter()
                .any(|(id, score)| id == &SemanticCache::cache_key(first) && *score > 0.95),
            "similarity probe should surface {first} for {second}: {raw_hits:?}"
        );
        assert!(
            cache.query(second).await.expect("query second").is_none(),
            "{second} must not hit the row for {first}"
        );
        assert!(
            !concept_exists(&cache, &SemanticCache::cache_key(second)).await,
            "rejected similarity hit must not create an alias for {second}"
        );

        // The near-identical first row must not prune the second store.
        cache
            .store(second, &payload("second"), "test_provider")
            .await
            .expect("store second");

        let second_hit = cache
            .query(second)
            .await
            .expect("query second")
            .expect("second hit");
        assert_eq!(url_of(&second_hit), "https://example.org/second");
        let first_hit = cache
            .query(first)
            .await
            .expect("query first")
            .expect("first hit");
        assert_eq!(url_of(&first_hit), "https://example.org/first");
    }

    // Repeat after reopening from disk: each exact identity keeps its payload.
    let cache = open_cache(path).await;
    let first_hit = cache
        .query(first)
        .await
        .expect("query first")
        .expect("first hit after reopen");
    assert_eq!(url_of(&first_hit), "https://example.org/first");
    let second_hit = cache
        .query(second)
        .await
        .expect("query second")
        .expect("second hit after reopen");
    assert_eq!(url_of(&second_hit), "https://example.org/second");

    // Independent deletion: removing the second query leaves the first intact.
    cache.remove(second).await.expect("remove second");
    assert!(
        cache
            .query(second)
            .await
            .expect("query second after remove")
            .is_none()
    );
    assert!(concept_exists(&cache, &SemanticCache::cache_key(first)).await);
    let first_hit = cache
        .query(first)
        .await
        .expect("query first")
        .expect("first survives removal");
    assert_eq!(url_of(&first_hit), "https://example.org/first");

    cache.remove(first).await.expect("remove first");
    assert!(
        cache
            .query(first)
            .await
            .expect("query first after remove")
            .is_none()
    );
}

#[tokio::test]
async fn reversed_conversion_pair_is_isolated_in_both_orders() {
    assert_pair_isolated("convert JSON to YAML", "convert YAML to JSON").await;
    assert_pair_isolated("convert YAML to JSON", "convert JSON to YAML").await;
}

#[tokio::test]
async fn punctuation_sensitive_language_pair_is_isolated_in_both_orders() {
    assert_pair_isolated("C++ tutorial", "C# tutorial").await;
    assert_pair_isolated("C# tutorial", "C++ tutorial").await;
}

#[tokio::test]
async fn bare_language_pair_is_isolated_in_both_orders() {
    assert_pair_isolated("C tutorial", "C++ tutorial").await;
    assert_pair_isolated("C++ tutorial", "C tutorial").await;
    assert_pair_isolated("C tutorial", "C# tutorial").await;
    assert_pair_isolated("C# tutorial", "C tutorial").await;
}

#[tokio::test]
async fn legacy_v3_query_row_is_isolated_across_operations() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let cache = open_cache(temp_dir.path()).await;

    let legacy_query = "convert YAML to JSON";
    let legacy_key = format!(
        "query:v3:{}",
        normalize::normalize_text(legacy_query, false)
    );
    let legacy_results = payload("legacy");
    let mut metadata = std::collections::HashMap::new();
    metadata.insert(
        "query".to_string(),
        serde_json::Value::String(legacy_query.to_string()),
    );
    metadata.insert(
        "results".to_string(),
        serde_json::to_value(&legacy_results).expect("serialize legacy results"),
    );
    metadata.insert(
        "provider".to_string(),
        serde_json::Value::String("test_provider".to_string()),
    );
    metadata.insert(
        "timestamp".to_string(),
        serde_json::Value::String(chrono::Utc::now().to_rfc3339()),
    );
    metadata.insert(
        "cache_version".to_string(),
        serde_json::Value::String("3".to_string()),
    );
    metadata.insert(
        "kind".to_string(),
        serde_json::Value::String("query".to_string()),
    );
    cache
        .framework
        .inject_concept_with_metadata(
            legacy_key.clone(),
            cache.encode_query(legacy_query),
            metadata,
        )
        .await
        .expect("inject legacy row");

    // Lookup: the probe would surface the legacy row, but neither direction
    // may read the ambiguous v3 row.
    let legacy_hits = cache
        .framework
        .probe(cache.encode_query("convert YAML to JSON"), 5)
        .await
        .expect("probe legacy");
    assert!(
        legacy_hits
            .iter()
            .any(|(id, score)| id == &legacy_key && *score > 0.95),
        "legacy row should be a high-scoring probe candidate: {legacy_hits:?}"
    );
    assert!(
        cache
            .query("convert YAML to JSON")
            .await
            .expect("query legacy")
            .is_none()
    );
    assert!(
        cache
            .query("convert JSON to YAML")
            .await
            .expect("query reversed")
            .is_none()
    );

    // Store: the legacy row does not suppress a current row.
    cache
        .store("convert JSON to YAML", &payload("current"), "test_provider")
        .await
        .expect("store current");
    let current = cache
        .query("convert JSON to YAML")
        .await
        .expect("query current")
        .expect("current hit");
    assert_eq!(url_of(&current), "https://example.org/current");
    assert!(
        concept_exists(&cache, &legacy_key).await,
        "legacy row must stay untouched"
    );

    // The other direction still misses and does not alias the legacy row.
    assert!(
        cache
            .query("convert YAML to JSON")
            .await
            .expect("query legacy again")
            .is_none()
    );
    assert!(
        !concept_exists(&cache, &SemanticCache::cache_key("convert YAML to JSON")).await,
        "legacy row must not be promoted to an alias"
    );

    // Remove: deletes only the current row, not the isolated legacy row.
    cache
        .remove("convert JSON to YAML")
        .await
        .expect("remove current");
    assert!(
        cache
            .query("convert JSON to YAML")
            .await
            .expect("query removed")
            .is_none()
    );
    assert!(concept_exists(&cache, &legacy_key).await);
}

#[tokio::test]
async fn legitimate_paraphrase_hits_and_can_alias() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let cache = open_cache(temp_dir.path()).await;

    cache
        .store(
            "rust programming tutorial",
            &payload("rust"),
            "test_provider",
        )
        .await
        .expect("store rust");
    let paraphrase = cache
        .query("rust tutorial")
        .await
        .expect("query paraphrase")
        .expect("paraphrase hit");
    assert_eq!(url_of(&paraphrase), "https://example.org/rust");
    assert!(
        concept_exists(&cache, &SemanticCache::cache_key("rust tutorial")).await,
        "high-scoring paraphrase should be aliased"
    );
    let repeat = cache
        .query("rust tutorial")
        .await
        .expect("query alias")
        .expect("alias hit");
    assert_eq!(url_of(&repeat), "https://example.org/rust");

    // Same-direction conversion and same-language paraphrases stay valid.
    cache
        .store(
            "convert JSON to YAML guide",
            &payload("json2yaml"),
            "test_provider",
        )
        .await
        .expect("store conversion");
    let converted = cache
        .query("convert JSON to YAML documentation")
        .await
        .expect("query conversion paraphrase")
        .expect("conversion paraphrase hit");
    assert_eq!(url_of(&converted), "https://example.org/json2yaml");

    cache
        .store("C++ tutorial", &payload("cpp"), "test_provider")
        .await
        .expect("store cpp");
    let cpp = cache
        .query("C++ programming guide")
        .await
        .expect("query cpp paraphrase")
        .expect("cpp paraphrase hit");
    assert_eq!(url_of(&cpp), "https://example.org/cpp");
}

#[tokio::test]
async fn url_provider_and_ttl_constraints_are_preserved() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let cache = open_cache(temp_dir.path()).await;

    // URL identity stays exact-only.
    let first_url = "https://example.org/a/b";
    let second_url = "https://example.org/b/a";
    cache
        .store(first_url, &payload("url-a"), "jina")
        .await
        .expect("store url");
    assert!(
        cache
            .query_url(second_url)
            .await
            .expect("query other url")
            .is_none()
    );
    let hit = cache
        .query_url(first_url)
        .await
        .expect("query url")
        .expect("url hit");
    assert_eq!(hit.content.as_deref(), Some("payload for url-a"));

    // Provider-scoped lookups keep their provider constraint, including
    // when the comparable query has a conflicting identity.
    cache
        .store("convert JSON to YAML", &payload("exa"), "exa")
        .await
        .expect("store exa");
    assert!(
        cache
            .query_provider("convert JSON to YAML", "jina")
            .await
            .expect("wrong provider")
            .is_none()
    );
    assert!(
        cache
            .query_provider("convert YAML to JSON", "exa")
            .await
            .expect("conflicting identity")
            .is_none()
    );
    let scoped = cache
        .query_provider("convert JSON to YAML", "exa")
        .await
        .expect("same provider")
        .expect("provider hit");
    assert_eq!(url_of(&scoped), "https://example.org/exa");

    // Expired rows stay misses and are removed even when identity is safe.
    let expired_query = "rust programming tutorial";
    let key = SemanticCache::cache_key(expired_query);
    let mut metadata = std::collections::HashMap::new();
    metadata.insert(
        "query".to_string(),
        serde_json::Value::String(expired_query.to_string()),
    );
    metadata.insert(
        "results".to_string(),
        serde_json::to_value(payload("expired")).expect("serialize expired results"),
    );
    metadata.insert(
        "provider".to_string(),
        serde_json::Value::String("test_provider".to_string()),
    );
    metadata.insert(
        "timestamp".to_string(),
        serde_json::Value::String((chrono::Utc::now() - chrono::Duration::days(365)).to_rfc3339()),
    );
    metadata.insert(
        "cache_version".to_string(),
        serde_json::Value::String(normalize::metadata_version("query").to_string()),
    );
    metadata.insert(
        "kind".to_string(),
        serde_json::Value::String("query".to_string()),
    );
    cache
        .framework
        .inject_concept_with_metadata(key.clone(), cache.encode_query(expired_query), metadata)
        .await
        .expect("inject expired row");
    assert!(
        cache
            .query(expired_query)
            .await
            .expect("query expired")
            .is_none()
    );
    assert!(
        !concept_exists(&cache, &key).await,
        "expired row must be removed"
    );
}
