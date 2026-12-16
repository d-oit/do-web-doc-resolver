#![cfg(feature = "semantic-cache")]

/// Versioned, type-separated cache keys.
///
/// URL rows are exact resources: path order, path case, scheme and query are
/// preserved, so `/a/b` and `/b/a` cannot share a key. Only query rows may
/// match by semantic similarity. A version bump invalidates rows written by
/// older code, whose sorted-token keys were ambiguous.
pub(crate) const URL_KEY_PREFIX: &str = "url:v3:";
pub(crate) const QUERY_KEY_PREFIX: &str = "query:v3:";
/// Bumped with the key prefixes so rows written before the retrieval-evidence
/// contract cannot satisfy current queries.
pub(crate) const CACHE_METADATA_VERSION: &str = "3";

/// Match Python's URL detection: only HTTP(S) inputs use URL keys.
fn is_url(text: &str) -> bool {
    text.starts_with("http://") || text.starts_with("https://")
}

/// Build the cache key for an input.
pub(crate) fn cache_key(text: &str) -> String {
    if is_url(text) {
        let canonical = url::Url::parse(text)
            .map(|parsed| parsed.to_string())
            .unwrap_or_else(|_| text.trim().to_string());
        format!("{URL_KEY_PREFIX}{canonical}")
    } else {
        format!("{QUERY_KEY_PREFIX}{}", normalize_text(text, false))
    }
}

/// Return `url` or `query` for a current key.
pub(crate) fn key_kind(key: &str) -> &'static str {
    if key.starts_with(URL_KEY_PREFIX) {
        "url"
    } else {
        "query"
    }
}

/// Internal normalization for cache keys and semantic comparison.
pub(crate) fn normalize_text(text: &str, filter_stop_words: bool) -> String {
    let mut tokens: Vec<&str> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();

    if is_url(text) {
        tokens.retain(|w| {
            let low = w.to_lowercase();
            ![
                "https", "http", "www", "html", "htm", "php", "asp", "aspx", "jsp", "docs", "api",
                "index",
            ]
            .contains(&low.as_str())
        });
    }

    if filter_stop_words && !is_url(text) {
        tokens.retain(|w| {
            let low = w.to_lowercase();
            ![
                "docs",
                "documentation",
                "guide",
                "tutorial",
                "reference",
                "ref",
                "lib",
                "library",
                "std",
                "standard",
                "for",
                "of",
                "the",
                "a",
                "an",
                "and",
                "programming",
                "language",
                "module",
                "api",
            ]
            .contains(&low.as_str())
        });
    }

    if tokens.is_empty() {
        return text
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
    }

    let mut lowered: Vec<String> = tokens.into_iter().map(|s| s.to_lowercase()).collect();
    lowered.sort();
    lowered.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ftp_urls_use_query_key_space() {
        let input = "ftp://example.org/Docs/Page";
        let key = cache_key(input);
        assert!(key.starts_with(QUERY_KEY_PREFIX));
        assert!(!key.starts_with(URL_KEY_PREFIX));
        assert_eq!(key, format!("{QUERY_KEY_PREFIX}docs example ftp org page"));
        assert_eq!(key_kind(&key), "query");
    }
}
