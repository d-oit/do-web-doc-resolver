//! Retrieval evidence helpers for Mistral Conversations responses.
//!
//! A grounded answer must include a web_search tool execution and structured
//! `tool_reference` chunks with source URLs. Links inside generated text do not
//! count as retrieval evidence.

use serde::Deserialize;
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SourceReference {
    pub title: String,
    pub url: String,
    pub tool: Option<String>,
}

#[derive(Debug, Default, Clone)]
pub(crate) struct ConversationEvidence {
    pub text: String,
    pub references: Vec<SourceReference>,
    pub search_executed: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ConversationResponse {
    #[serde(default)]
    pub outputs: Vec<ConversationOutput>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ConversationOutput {
    #[serde(rename = "type", default)]
    pub entry_type: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub content: Option<ConversationContent>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(crate) enum ConversationContent {
    Text(String),
    Parts(Vec<ContentPart>),
}

#[derive(Debug, Deserialize)]
pub(crate) struct ContentPart {
    #[serde(rename = "type", default)]
    pub part_type: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub tool: Option<String>,
}

fn is_web_search_name(name: &str) -> bool {
    name.to_lowercase().starts_with("web_search")
}

fn is_http_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn is_retrieval_reference(reference: &SourceReference) -> bool {
    reference.tool.as_deref().is_none_or(is_web_search_name)
}

/// Page identity ignores scheme, `www.`, a trailing slash, and fragments so a
/// redirect or citation formatting difference still matches the same page.
pub(crate) fn page_identity(raw: &str) -> Option<String> {
    let parsed = url::Url::parse(raw).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let port = parsed
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let path = parsed.path().trim_end_matches('/');
    let path = if path.is_empty() { "/" } else { path };
    Some(format!("{host}{port}{path}"))
}

impl ConversationResponse {
    pub(crate) fn evidence(&self) -> ConversationEvidence {
        let mut text_parts = Vec::new();
        let mut references = Vec::new();
        let mut seen = HashSet::new();
        let mut search_executed = false;

        for output in &self.outputs {
            match output.entry_type.as_deref() {
                Some("tool.execution") => {
                    if output.name.as_deref().is_some_and(is_web_search_name) {
                        search_executed = true;
                    }
                    continue;
                }
                None | Some("message.output") => {}
                Some(_) => continue,
            }
            match &output.content {
                Some(ConversationContent::Text(text)) => text_parts.push(text.clone()),
                Some(ConversationContent::Parts(parts)) => {
                    for part in parts {
                        match part.part_type.as_deref() {
                            Some("tool_reference") => {
                                if let Some(url) =
                                    part.url.as_deref().filter(|url| is_http_url(url))
                                {
                                    if seen.insert(url.to_string()) {
                                        let title = part
                                            .title
                                            .clone()
                                            .filter(|title| !title.is_empty())
                                            .unwrap_or_else(|| url.to_string());
                                        references.push(SourceReference {
                                            title,
                                            url: url.to_string(),
                                            tool: part.tool.clone(),
                                        });
                                    }
                                }
                            }
                            None | Some("text") => {
                                if let Some(text) = &part.text {
                                    text_parts.push(text.clone());
                                }
                            }
                            Some(_) => {}
                        }
                    }
                }
                None => {}
            }
        }

        ConversationEvidence {
            text: text_parts.join("\n").trim().to_string(),
            references,
            search_executed,
        }
    }
}

impl ConversationEvidence {
    pub(crate) fn retrieval_references(&self) -> Vec<&SourceReference> {
        self.references
            .iter()
            .filter(|reference| is_retrieval_reference(reference))
            .collect()
    }

    pub(crate) fn has_search_evidence(&self) -> bool {
        self.search_executed
            && !self.text.is_empty()
            && self.references.iter().any(is_retrieval_reference)
    }

    pub(crate) fn matching_references(&self, url: &str) -> Vec<&SourceReference> {
        let Some(target) = page_identity(url) else {
            return Vec::new();
        };
        self.references
            .iter()
            .filter(|reference| {
                is_retrieval_reference(reference)
                    && page_identity(&reference.url).as_deref() == Some(target.as_str())
            })
            .collect()
    }

    pub(crate) fn has_page_evidence(&self, url: &str) -> bool {
        self.search_executed && !self.text.is_empty() && !self.matching_references(url).is_empty()
    }

    pub(crate) fn format_sources(&self, references: &[&SourceReference]) -> String {
        if references.is_empty() {
            return String::new();
        }
        let lines: Vec<String> = references
            .iter()
            .map(|reference| {
                let title = reference.title.replace(']', "\\]");
                format!("- [{title}]({})", reference.url)
            })
            .collect();
        format!("\n\nSources:\n{}", lines.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn evidence_from(json: &str) -> ConversationEvidence {
        serde_json::from_str::<ConversationResponse>(json)
            .expect("valid conversation fixture")
            .evidence()
    }

    #[test]
    fn generated_links_are_not_retrieval_evidence() {
        let evidence = evidence_from(
            r#"{
                "outputs": [{
                    "type": "message.output",
                    "content": [{
                        "type": "text",
                        "text": "Plausible docs answer https://docs.example.org/guide"
                    }]
                }]
            }"#,
        );
        assert!(!evidence.search_executed);
        assert!(evidence.references.is_empty());
        assert!(!evidence.has_search_evidence());
    }

    #[test]
    fn search_fixture_keeps_attribution() {
        let evidence = evidence_from(
            r#"{
                "outputs": [
                    {"type": "tool.execution", "name": "web_search"},
                    {"type": "message.output", "content": [
                        {"type": "text", "text": "Grounded documentation answer."},
                        {"type": "tool_reference", "tool": "web_search",
                         "title": "Example Docs", "url": "https://docs.example.org/guide"}
                    ]}
                ]
            }"#,
        );
        assert!(evidence.search_executed);
        assert!(evidence.has_search_evidence());
        assert_eq!(evidence.text, "Grounded documentation answer.");
        let refs = evidence.retrieval_references();
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].title, "Example Docs");
        assert_eq!(refs[0].url, "https://docs.example.org/guide");
        let sources = evidence.format_sources(&refs);
        assert!(sources.contains("[Example Docs](https://docs.example.org/guide)"));
    }

    #[test]
    fn references_without_tool_execution_are_not_evidence() {
        let evidence = evidence_from(
            r#"{
                "outputs": [{
                    "type": "message.output",
                    "content": [
                        {"type": "text", "text": "Answer text."},
                        {"type": "tool_reference", "tool": "web_search",
                         "title": "Example", "url": "https://example.org/"}
                    ]
                }]
            }"#,
        );
        assert!(!evidence.search_executed);
        assert!(!evidence.has_search_evidence());
    }

    #[test]
    fn page_evidence_matches_the_requested_page_only() {
        let evidence = evidence_from(
            r#"{
                "outputs": [
                    {"type": "tool.execution", "name": "web_search"},
                    {"type": "message.output", "content": [
                        {"type": "text", "text": "Extracted page content."},
                        {"type": "tool_reference", "tool": "web_search",
                         "title": "Docs", "url": "https://docs.example.org/guide/"}
                    ]}
                ]
            }"#,
        );
        assert!(evidence.has_page_evidence("https://docs.example.org/guide"));
        assert!(evidence.has_page_evidence("https://www.docs.example.org/guide"));
        assert!(evidence.has_page_evidence("https://docs.example.org/guide#section"));
        assert!(!evidence.has_page_evidence("https://docs.example.org/other"));
        assert!(!evidence.has_page_evidence("https://unrelated.example.org/guide"));
    }

    #[test]
    fn non_search_tool_references_are_not_retrieval_evidence() {
        let evidence = evidence_from(
            r#"{
                "outputs": [
                    {"type": "tool.execution", "name": "web_search"},
                    {"type": "message.output", "content": [
                        {"type": "text", "text": "Answer text."},
                        {"type": "tool_reference", "tool": "document_library",
                         "title": "Doc", "url": "https://docs.example.org/guide"}
                    ]}
                ]
            }"#,
        );
        assert!(evidence.search_executed);
        assert!(!evidence.has_search_evidence());
    }
}
