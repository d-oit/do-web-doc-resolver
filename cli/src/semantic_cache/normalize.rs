/// Internal normalization for cache keys and semantic comparison.
pub(crate) fn normalize_text(text: &str, filter_stop_words: bool) -> String {
    let mut tokens: Vec<&str> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();

    if crate::resolver::is_url(text) {
        tokens.retain(|w| {
            let low = w.to_lowercase();
            ![
                "https", "http", "www", "html", "htm", "php", "asp", "aspx", "jsp", "docs", "api",
                "index",
            ]
            .contains(&low.as_str())
        });
    }

    if filter_stop_words && !crate::resolver::is_url(text) {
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
