//! Mistral web search provider.
//!
//! Uses a Mistral agent with the web_search tool and requires structured
//! retrieval evidence (a web_search tool execution and tool_reference source
//! links) before returning a result.

use crate::error::{ResolverError, detect_error_type};
use crate::providers::mistral_evidence::{ConversationEvidence, ConversationResponse};
use crate::providers::shared_client::get_client;
use crate::types::ResolvedResult;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::env;
use std::result::Result;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// Mistral web search provider
pub struct MistralWebSearchProvider {
    api_key: Option<String>,
    rate_limited: Arc<AtomicBool>,
}

impl MistralWebSearchProvider {
    /// Create a new Mistral web search provider
    pub fn new() -> Self {
        let api_key = env::var("MISTRAL_API_KEY").ok();
        Self {
            api_key,
            rate_limited: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Check if rate limited
    pub fn is_rate_limited(&self) -> bool {
        self.rate_limited.load(Ordering::SeqCst)
    }

    /// Set rate limit
    pub fn set_rate_limited(&self, limited: bool) {
        self.rate_limited.store(limited, Ordering::SeqCst);
    }

    async fn delete_agent(&self, agent_id: &str, api_key: &str) -> Result<(), ResolverError> {
        get_client()
            .delete(format!("https://api.mistral.ai/v1/agents/{agent_id}"))
            .header("Authorization", format!("Bearer {api_key}"))
            .send()
            .await
            .map(|_| ())
            .map_err(|e| ResolverError::Network(e.to_string()))
    }
}

impl Default for MistralWebSearchProvider {
    fn default() -> Self {
        Self::new()
    }
}

fn search_results_from_evidence(
    query: &str,
    evidence: &ConversationEvidence,
) -> Vec<ResolvedResult> {
    if !evidence.has_search_evidence() {
        return Vec::new();
    }
    let references = evidence.retrieval_references();
    let content = format!("{}{}", evidence.text, evidence.format_sources(&references));
    let url = references.first().map_or_else(
        || format!("https://mistral.ai/search?q={}", urlencoding::encode(query)),
        |reference| reference.url.clone(),
    );
    let mut result = ResolvedResult::new(url, Some(content), "mistral-websearch", 0.8);
    result.validated_links = references
        .iter()
        .map(|reference| reference.url.clone())
        .collect();
    vec![result]
}

#[async_trait]
impl crate::providers::QueryProvider for MistralWebSearchProvider {
    fn name(&self) -> &str {
        "mistral_websearch"
    }

    fn is_available(&self) -> bool {
        self.api_key.is_some() && !self.is_rate_limited()
    }

    async fn search(
        &self,
        query: &str,
        _limit: usize,
    ) -> Result<Vec<ResolvedResult>, ResolverError> {
        let api_key = self
            .api_key
            .as_ref()
            .ok_or_else(|| ResolverError::Auth("MISTRAL_API_KEY not set".to_string()))?;

        if self.is_rate_limited() {
            return Err(ResolverError::RateLimit(
                "Mistral is rate limited".to_string(),
            ));
        }

        let client = get_client();
        let create_response = client
            .post("https://api.mistral.ai/v1/agents")
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .json(&CreateAgentRequest {
                model: "mistral-small-latest",
                name: "web-searcher",
                instructions: "Search the web and answer with concise markdown. Cite retrieved sources.",
                tools: vec![AgentTool {
                    tool_type: "web_search",
                }],
            })
            .send()
            .await
            .map_err(|e| ResolverError::Network(e.to_string()))?;

        if create_response.status() == 429 {
            self.set_rate_limited(true);
            return Err(ResolverError::RateLimit(
                "Mistral rate limit exceeded".to_string(),
            ));
        }
        if create_response.status() == 401 {
            return Err(ResolverError::Auth(
                "Mistral authentication failed".to_string(),
            ));
        }
        if !create_response.status().is_success() {
            let error_text = create_response.text().await.unwrap_or_default();
            return Err(detect_error_type(&error_text));
        }

        let agent: AgentResponse = create_response
            .json()
            .await
            .map_err(|e| ResolverError::Parse(e.to_string()))?;
        let agent_id = agent.id;

        let conv_response = client
            .post("https://api.mistral.ai/v1/conversations")
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .json(&StartConversationRequest {
                agent_id: agent_id.clone(),
                inputs: format!(
                    "Research this topic and provide comprehensive, well-sourced information as markdown: {query}"
                ),
            })
            .send()
            .await
            .map_err(|e| ResolverError::Network(e.to_string()))?;

        let result = if conv_response.status().is_success() {
            let conv: ConversationResponse = conv_response
                .json()
                .await
                .map_err(|e| ResolverError::Parse(e.to_string()))?;
            let evidence = conv.evidence();
            if !evidence.has_search_evidence() {
                tracing::debug!("Mistral web search returned no retrieval evidence");
            }
            Ok(search_results_from_evidence(query, &evidence))
        } else {
            if conv_response.status() == 429 {
                self.set_rate_limited(true);
            }
            let error_text = conv_response.text().await.unwrap_or_default();
            Err(detect_error_type(&error_text))
        };

        if let Err(e) = self.delete_agent(&agent_id, api_key).await {
            tracing::warn!("Failed to delete Mistral agent {}: {}", agent_id, e);
        }

        result
    }
}

#[derive(Debug, Serialize)]
struct CreateAgentRequest {
    model: &'static str,
    name: &'static str,
    instructions: &'static str,
    tools: Vec<AgentTool>,
}

#[derive(Debug, Serialize)]
struct AgentTool {
    #[serde(rename = "type")]
    tool_type: &'static str,
}

#[derive(Debug, Deserialize)]
struct AgentResponse {
    id: String,
}

#[derive(Debug, Serialize)]
struct StartConversationRequest {
    #[serde(rename = "agent_id")]
    agent_id: String,
    inputs: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::QueryProvider;
    use crate::providers::mistral_evidence::ConversationResponse;

    fn evidence(json: &str) -> ConversationEvidence {
        serde_json::from_str::<ConversationResponse>(json)
            .expect("fixture")
            .evidence()
    }

    #[test]
    fn test_provider_name() {
        let provider = MistralWebSearchProvider::new();
        assert_eq!(provider.name(), "mistral_websearch");
    }

    #[test]
    fn completion_without_evidence_cannot_win() {
        let evidence = evidence(
            r#"{"outputs": [{"type": "message.output", "content": [{
                "type": "text",
                "text": "Plausible answer with links https://docs.example.org/guide"
            }]}]}"#,
        );
        assert!(search_results_from_evidence("rust docs", &evidence).is_empty());
    }

    #[test]
    fn search_fixture_preserves_attribution() {
        let evidence = evidence(
            r#"{"outputs": [
                {"type": "tool.execution", "name": "web_search"},
                {"type": "message.output", "content": [
                    {"type": "text", "text": "Grounded answer about Tokio."},
                    {"type": "tool_reference", "tool": "web_search",
                     "title": "Tokio Docs", "url": "https://docs.rs/tokio"}
                ]}
            ]}"#,
        );
        let results = search_results_from_evidence("tokio", &evidence);
        assert_eq!(results.len(), 1);
        let result = &results[0];
        assert_eq!(result.url, "https://docs.rs/tokio");
        assert!(
            result
                .validated_links
                .contains(&"https://docs.rs/tokio".to_string())
        );
        let content = result.content.as_deref().unwrap_or("");
        assert!(content.contains("Grounded answer about Tokio."));
        assert!(content.contains("[Tokio Docs](https://docs.rs/tokio)"));
    }
}
