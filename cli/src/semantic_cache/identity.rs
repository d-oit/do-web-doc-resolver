#![cfg(feature = "semantic-cache")]

//! Identity guard for semantic-cache similarity hits.
//!
//! Similarity preprocessing sorts tokens and drops punctuation, so
//! `convert JSON to YAML` and `convert YAML to JSON` embed identically, and
//! `C++` and `C#` both reduce to `c`. A vector hit between such queries is a
//! wrong answer. Compare the original texts before a similarity candidate is
//! returned, aliased, or allowed to suppress a store.

use regex::Regex;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;

type Direction = (String, String);

static CONVERSION_PHRASE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:convert|converts|converting|conversion|transform|translate)\s+(?:from\s+|of\s+)?([a-z0-9][a-z0-9+#_-]*)(?:\s+(?:format|formats|file|files|data|documents?|strings?|text))?\s+(?:to|into)\s+([a-z0-9][a-z0-9+#_-]*)(?:\s+(?:format|formats|file|files|data|documents?|strings?|text))?",
    )
    .expect("conversion phrase regex")
});

static CONVERSION_SUFFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)([a-z0-9][a-z0-9+#_-]*)(?:\s+(?:format|formats|file|files|data|documents?|strings?|text))?\s+(?:to|into)\s+([a-z0-9][a-z0-9+#_-]*)(?:\s+(?:format|formats|file|files|data|documents?|strings?|text))?\s+(?:converter|conversion|convert|transform|translation|translator)\b",
    )
    .expect("conversion suffix regex")
});

static CONVERSION_ARROW: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)([a-z0-9][a-z0-9+#_-]*)\s*(?:->|=>|→)\s*([a-z0-9][a-z0-9+#_-]*)")
        .expect("conversion arrow regex")
});

static CONVERSION_BARE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*([a-z0-9][a-z0-9+#_-]*)\s+(?:to|into)\s+([a-z0-9][a-z0-9+#_-]*)\s*$")
        .expect("bare conversion regex")
});

/// Leading words that make `X to Y` an ordinary English phrase, not a
/// conversion direction (`how to python` is not a conversion).
const NON_CONVERSION_LEAD: &[&str] = &[
    "how",
    "what",
    "when",
    "where",
    "why",
    "which",
    "who",
    "guide",
    "intro",
    "introduction",
    "tutorial",
    "reference",
    "docs",
    "documentation",
    "roadmap",
    "path",
    "way",
    "step",
    "steps",
    "notes",
    "link",
    "links",
    "back",
    "migrate",
    "switch",
    "move",
    "upgrade",
    "downgrade",
    "return",
    "go",
    "compared",
    "vs",
    "versus",
];

/// Split text into lowercase identity words, keeping the punctuation that
/// distinguishes identifiers (`+`, `#`, `-`, `.`).
fn identity_words(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '+' | '#' | '-' | '.')))
        .map(|word| word.trim_matches(|c: char| matches!(c, '-' | '.')))
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn canonical_language(word: &str) -> Option<&'static str> {
    let base = word.trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, '.' | '-'));
    match base {
        "c" => Some("c"),
        "c++" | "cpp" | "cplusplus" => Some("c++"),
        "c#" | "csharp" | "c-sharp" => Some("c#"),
        "f#" | "fsharp" | "f-sharp" => Some("f#"),
        "objective-c" | "objectivec" => Some("objective-c"),
        _ => None,
    }
}

fn language_identifiers(text: &str) -> BTreeSet<&'static str> {
    let words = identity_words(text);
    let mut found = BTreeSet::new();
    let mut index = 0;

    while index < words.len() {
        let word = words[index].as_str();
        let next = words.get(index + 1).map(String::as_str);
        let next2 = words.get(index + 2).map(String::as_str);

        if word == "c" && next == Some("sharp") {
            found.insert("c#");
            index += 2;
            continue;
        }
        if word == "c" && next == Some("plus") && next2 == Some("plus") {
            found.insert("c++");
            index += 3;
            continue;
        }
        if word == "f" && next == Some("sharp") {
            found.insert("f#");
            index += 2;
            continue;
        }
        if word == "objective" && next == Some("c") {
            found.insert("objective-c");
            index += 2;
            continue;
        }
        if let Some(id) = canonical_language(word) {
            found.insert(id);
        }
        index += 1;
    }

    found
}

fn conversion_directions(text: &str) -> BTreeSet<Direction> {
    let mut directions = BTreeSet::new();

    for captures in CONVERSION_PHRASE
        .captures_iter(text)
        .chain(CONVERSION_SUFFIX.captures_iter(text))
        .chain(CONVERSION_ARROW.captures_iter(text))
    {
        if let (Some(from), Some(to)) = (captures.get(1), captures.get(2)) {
            directions.insert((from.as_str().to_lowercase(), to.as_str().to_lowercase()));
        }
    }

    if let Some(captures) = CONVERSION_BARE.captures(text) {
        let from = captures[1].to_lowercase();
        let to = captures[2].to_lowercase();
        if !NON_CONVERSION_LEAD.contains(&from.as_str()) {
            directions.insert((from, to));
        }
    }

    directions
}

/// True when two original queries can share one cached answer.
///
/// Conflicting conversion directions, an explicit conversion compared with
/// a query without one, and differing language identifiers all reject the
/// candidate. Ordinary paraphrases pass.
pub(crate) fn similarity_is_safe(query: &str, candidate: &str) -> bool {
    conversion_directions(query) == conversion_directions(candidate)
        && language_identifiers(query) == language_identifiers(candidate)
}

/// True when a stored row's original query has no identity conflict with
/// `query`. Rows without the original query cannot be verified and do not
/// match.
pub(crate) fn matches(query: &str, metadata: &HashMap<String, Value>) -> bool {
    metadata
        .get("query")
        .and_then(|v| v.as_str())
        .is_some_and(|candidate| similarity_is_safe(query, candidate))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reversed_conversions_conflict() {
        assert!(!similarity_is_safe(
            "convert JSON to YAML",
            "convert YAML to JSON"
        ));
        assert!(!similarity_is_safe("JSON -> YAML", "YAML -> JSON"));
    }

    #[test]
    fn same_direction_conversion_paraphrases_are_safe() {
        assert!(similarity_is_safe(
            "convert JSON to YAML",
            "JSON to YAML conversion"
        ));
        assert!(similarity_is_safe(
            "how to convert json to yaml",
            "convert json format to yaml format"
        ));
        assert!(similarity_is_safe("JSON to YAML", "convert JSON to YAML"));
    }

    #[test]
    fn conversion_without_direction_is_ambiguous() {
        assert!(!similarity_is_safe(
            "convert JSON to YAML",
            "json yaml conversion"
        ));
        assert!(!similarity_is_safe(
            "JSON to YAML converter",
            "convert JSON and YAML"
        ));
    }

    #[test]
    fn language_identifiers_must_agree() {
        assert!(!similarity_is_safe("C++ tutorial", "C# tutorial"));
        assert!(!similarity_is_safe("C tutorial", "C++ tutorial"));
        assert!(!similarity_is_safe("C tutorial", "C# tutorial"));
        assert!(similarity_is_safe("C++ tutorial", "cpp guide"));
        assert!(similarity_is_safe("C# tutorial", "c sharp guide"));
        assert!(similarity_is_safe("C++ tutorial", "C++ programming guide"));
    }

    #[test]
    fn ordinary_paraphrases_are_safe() {
        assert!(similarity_is_safe(
            "rust programming tutorial",
            "rust coding tutorial"
        ));
        assert!(similarity_is_safe("how to use python", "python tutorial"));
        assert!(similarity_is_safe("guide to rust", "rust guide"));
    }
}
