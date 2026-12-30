#![cfg(feature = "semantic-cache")]

/// Versioned, type-separated cache keys.
///
/// URL rows are exact resources: path order, path case, scheme and query are
/// preserved, so `/a/b` and `/b/a` cannot share a key. Only query rows may
/// match by semantic similarity. Query v4 keys keep token order and
/// punctuation, so reversed conversions (`convert JSON to YAML` vs
/// `convert YAML to JSON`) and punctuation-sensitive identifiers (`C++` vs
/// `C#`) stay distinct. Older sorted-token query rows were ambiguous and must
/// not satisfy a current lookup.
pub(crate) const URL_KEY_PREFIX: &str = "url:v3:";
pub(crate) const QUERY_KEY_PREFIX: &str = "query:v4:";
/// Query rows bump to v4 with the exact query identity. URL rows keep v3
/// because their identity was already exact.
pub(crate) const URL_METADATA_VERSION: &str = "3";
pub(crate) const QUERY_METADATA_VERSION: &str = "4";

/// Metadata version expected for rows of `kind`.
pub(crate) fn metadata_version(kind: &str) -> &'static str {
    if kind == "url" {
        URL_METADATA_VERSION
    } else {
        QUERY_METADATA_VERSION
    }
}

/// Match Python's URL detection: only HTTP(S) inputs use URL keys.
fn is_url(text: &str) -> bool {
    text.starts_with("http://") || text.starts_with("https://")
}

/// Exact identity for query keys: case-folded and whitespace-collapsed, with
/// token order and punctuation preserved. Kept separate from `normalize_text`,
/// which only prepares text for similarity search.
pub(crate) fn query_identity(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Build the cache key for an input.
pub(crate) fn cache_key(text: &str) -> String {
    if is_url(text) {
        let canonical = url::Url::parse(text)
            .map(|parsed| parsed.to_string())
            .unwrap_or_else(|_| text.trim().to_string());
        format!("{URL_KEY_PREFIX}{canonical}")
    } else {
        format!("{QUERY_KEY_PREFIX}{}", query_identity(text))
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

/// Similarity preprocessing for embeddings and vector comparison.
///
/// Splits on non-alphanumerics, lowercases, drops stop words, and sorts
/// tokens. Because it sorts tokens and strips punctuation it is not an
/// identity: never use it for cache keys.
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
        assert_eq!(
            key,
            format!("{QUERY_KEY_PREFIX}ftp://example.org/docs/page")
        );
        assert_eq!(key_kind(&key), "query");
    }

    #[test]
    fn query_keys_preserve_order_and_punctuation() {
        assert_ne!(
            cache_key("convert JSON to YAML"),
            cache_key("convert YAML to JSON")
        );
        assert_ne!(cache_key("C++"), cache_key("C#"));
        assert_ne!(cache_key("C"), cache_key("C++"));
        assert_eq!(
            cache_key("Convert   JSON to YAML"),
            format!("{QUERY_KEY_PREFIX}convert json to yaml")
        );
        assert_eq!(
            cache_key("Rust  Programming"),
            cache_key("rust programming")
        );
    }
}
