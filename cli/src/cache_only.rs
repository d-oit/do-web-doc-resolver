//! Local-only URL lookup mode (`--cache-only`).
//!
//! Answers an exact URL lookup from the semantic cache without constructing
//! the resolver, prewarming the cache, or calling any live provider.

use crate::config::Config;
use crate::resolver::cascade::is_safe_url;
use crate::types::ResolvedResult;

#[cfg(feature = "semantic-cache")]
use crate::compaction::compact_content;
#[cfg(feature = "semantic-cache")]
use crate::error::ResolverError;
#[cfg(feature = "semantic-cache")]
use crate::metrics::ResolveMetrics;
#[cfg(feature = "semantic-cache")]
use std::time::Instant;

/// Failure modes of a `--cache-only` lookup.
///
/// Each variant is distinct so callers can tell a cache miss from an
/// unavailable cache, a read failure, or an input the mode does not support.
#[derive(Debug, thiserror::Error)]
pub enum CacheOnlyError {
    /// The input is not an http(s) URL; cache-only mode starts with exact URL lookups.
    #[error("--cache-only needs an http(s) URL; free-text queries need live search: {0}")]
    NotAUrl(String),
    /// The URL is blocked by the SSRF guard.
    #[error("URL blocked (SSRF): {0}")]
    BlockedUrl(String),
    /// The binary was built without the `semantic-cache` feature.
    #[error(
        "cache-only mode is unavailable in this build: rebuild with the semantic-cache feature"
    )]
    Unsupported,
    /// The semantic cache is turned off in configuration.
    #[error(
        "cache-only mode is unavailable: the semantic cache is disabled (set semantic_cache.enabled = true)"
    )]
    Disabled,
    /// The cache directory or database could not be opened.
    #[error("cache-only mode is unavailable: cannot open the semantic cache at '{path}': {detail}")]
    Unavailable {
        /// Configured cache path.
        path: String,
        /// Reason the cache could not be opened.
        detail: String,
    },
    /// No cached entry exists for the exact URL.
    #[error("cache-only miss: no cached entry for '{url}' (run without --cache-only to fetch it)")]
    Miss {
        /// URL that was looked up.
        url: String,
    },
    /// The cache lookup itself failed.
    #[error("cache-only read error for '{url}': {detail}")]
    ReadFailure {
        /// URL that was looked up.
        url: String,
        /// Underlying cache error.
        detail: String,
    },
}

impl CacheOnlyError {
    /// Stable machine-readable code for `--cache-only --json` failures.
    ///
    /// The strings are part of the CLI contract. Keep them stable and keep
    /// the match exhaustive so a new variant cannot go unmapped.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotAUrl(_) => "invalid_url",
            Self::BlockedUrl(_) => "blocked_url",
            Self::Unsupported => "cache_unsupported",
            Self::Disabled => "cache_disabled",
            Self::Unavailable { .. } => "cache_unavailable",
            Self::Miss { .. } => "cache_miss",
            Self::ReadFailure { .. } => "cache_read_failed",
        }
    }
}

/// Validate the input and return its canonical URL form.
///
/// Trimming and canonicalization keep uppercase schemes, uppercase hosts and
/// surrounding whitespace inside the URL key space instead of the query
/// namespace.
fn canonical_url(input: &str) -> Result<String, CacheOnlyError> {
    let parsed =
        url::Url::parse(input.trim()).map_err(|_| CacheOnlyError::NotAUrl(input.to_string()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(CacheOnlyError::NotAUrl(input.to_string()));
    }
    if !is_safe_url(parsed.as_str()) {
        return Err(CacheOnlyError::BlockedUrl(input.to_string()));
    }
    Ok(parsed.to_string())
}

/// Turn a cache lookup result into a hit, miss, or read-failure error.
#[cfg(feature = "semantic-cache")]
fn complete_lookup(
    url: &str,
    config: &Config,
    result: Result<Option<ResolvedResult>, ResolverError>,
    latency_ms: u64,
) -> Result<ResolvedResult, CacheOnlyError> {
    match result {
        Err(error) => Err(CacheOnlyError::ReadFailure {
            url: url.to_string(),
            detail: error.to_string(),
        }),
        Ok(None) => Err(CacheOnlyError::Miss {
            url: url.to_string(),
        }),
        Ok(Some(mut res)) => {
            let mut metrics = ResolveMetrics::new();
            metrics.record_semantic_cache_hit(latency_ms, res.score);
            if let Some(content) = res.content.take() {
                res.content = Some(compact_content(&content, config.max_chars));
            }
            res.metrics = Some(metrics);
            Ok(res)
        }
    }
}

/// Answer an exact URL lookup from the local semantic cache only.
///
/// Never builds the resolver, prewarms domains, or falls back to a provider.
pub async fn resolve_cached_url(
    input: &str,
    config: &Config,
) -> Result<ResolvedResult, CacheOnlyError> {
    let url = canonical_url(input)?;

    #[cfg(feature = "semantic-cache")]
    {
        if !config.semantic_cache.enabled {
            return Err(CacheOnlyError::Disabled);
        }
        let path = config.semantic_cache.path.clone();
        let cache = crate::semantic_cache::SemanticCache::new(config)
            .await
            .map_err(|error| CacheOnlyError::Unavailable {
                path: path.clone(),
                detail: error.to_string(),
            })?
            .ok_or(CacheOnlyError::Unavailable {
                path,
                detail: "the cache directory could not be created".to_string(),
            })?;
        let started = Instant::now();
        let result = cache.query_url_strict(&url).await;
        complete_lookup(&url, config, result, started.elapsed().as_millis() as u64)
    }

    #[cfg(not(feature = "semantic-cache"))]
    {
        let _ = (&url, config);
        Err(CacheOnlyError::Unsupported)
    }
}

#[cfg(test)]
mod code_tests {
    use super::CacheOnlyError;

    #[test]
    fn every_variant_maps_to_a_stable_code() {
        let cases = [
            (
                CacheOnlyError::NotAUrl("free text query".to_string()),
                "invalid_url",
            ),
            (
                CacheOnlyError::BlockedUrl("http://localhost/page".to_string()),
                "blocked_url",
            ),
            (CacheOnlyError::Unsupported, "cache_unsupported"),
            (CacheOnlyError::Disabled, "cache_disabled"),
            (
                CacheOnlyError::Unavailable {
                    path: "/tmp/cache".to_string(),
                    detail: "permission denied".to_string(),
                },
                "cache_unavailable",
            ),
            (
                CacheOnlyError::Miss {
                    url: "https://example.org/docs/page".to_string(),
                },
                "cache_miss",
            ),
            (
                CacheOnlyError::ReadFailure {
                    url: "https://example.org/docs/page".to_string(),
                    detail: "disk I/O error".to_string(),
                },
                "cache_read_failed",
            ),
        ];

        for (error, expected) in cases {
            assert_eq!(error.code(), expected, "code for {error:?}");
        }
    }
}

#[cfg(all(test, feature = "semantic-cache"))]
mod tests {
    use super::*;

    fn test_config() -> Config {
        Config {
            max_chars: 12,
            ..Config::default()
        }
    }

    #[test]
    fn hit_compacts_content_and_records_hit_metrics() {
        let result = ResolvedResult::new(
            "https://example.org/docs/page",
            Some("First line\nCookie Policy\nSecond line".repeat(2)),
            "jina",
            0.9,
        );
        let resolved = complete_lookup(
            "https://example.org/docs/page",
            &test_config(),
            Ok(Some(result)),
            7,
        )
        .expect("hit");
        let content = resolved.content.as_deref().expect("content");
        assert!(content.chars().count() <= 12);
        assert!(content.starts_with("First line"));
        let metrics = resolved.metrics.expect("metrics");
        assert!(metrics.cache_hit);
        assert!(metrics.provider_metrics.is_empty());
        assert_eq!(metrics.cascade_depth, 0);
    }

    #[test]
    fn hit_without_truncation_strips_boilerplate() {
        let mut config = test_config();
        config.max_chars = 1000;
        let result = ResolvedResult::new(
            "https://example.org/docs/page",
            Some("First line\nCookie Policy\nSecond line".to_string()),
            "jina",
            0.9,
        );
        let resolved = complete_lookup(
            "https://example.org/docs/page",
            &config,
            Ok(Some(result)),
            3,
        )
        .expect("hit");
        assert_eq!(resolved.content.as_deref(), Some("First line\nSecond line"));
    }

    #[test]
    fn miss_and_read_failure_are_distinct() {
        let config = test_config();
        let miss =
            complete_lookup("https://example.org/b/a", &config, Ok(None), 1).expect_err("miss");
        assert!(matches!(miss, CacheOnlyError::Miss { .. }));
        assert!(miss.to_string().contains("cache-only miss"));

        let failure = complete_lookup(
            "https://example.org/docs/page",
            &config,
            Err(ResolverError::Cache("disk I/O error".to_string())),
            1,
        )
        .expect_err("read failure");
        assert!(matches!(failure, CacheOnlyError::ReadFailure { .. }));
        assert!(failure.to_string().contains("cache-only read error"));
        assert!(failure.to_string().contains("disk I/O error"));
    }
}
