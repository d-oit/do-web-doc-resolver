//! Mistral browser provider.
//!
//! Uses a Mistral agent with the web_search tool to extract URL content and
//! requires tool_reference evidence for the requested page before returning.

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

/// Mistral browser provider
pub struct MistralBrowserProvider {
    api_key: Option<String>,
    rate_limited: Arc<AtomicBool>,
}

impl MistralBrowserProvider {
    /// Create a new Mistral browser provider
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
}

impl Default for MistralBrowserProvider {
    fn default() -> Self {
        Self::new()
    }
}

fn browser_result_from_evidence(
    url: &str,
    evidence: &ConversationEvidence,
) -> Result<ResolvedResult, ResolverError> {
    if !evidence.has_page_evidence(url) {
        return Err(ResolverError::Provider(
            "Mistral browser returned no evidence for the requested URL".to_string(),
        ));
    }
    let matching = evidence.matching_references(url);
    let content = format!("{}{}", evidence.text, evidence.format_sources(&matching));
    let mut result = ResolvedResult::new(url, Some(content), "mistral_browser", 0.85);
    result.validated_links = matching
        .iter()
        .map(|reference| reference.url.clone())
        .collect();
    Ok(result)
}

#[async_trait]
impl crate::providers::UrlProvider for MistralBrowserProvider {
    fn name(&self) -> &str {
        "mistral_browser"
    }

    fn is_available(&self) -> bool {
        self.api_key.is_some() && !self.is_rate_limited()
    }

    async fn extract(&self, url: &str) -> Result<ResolvedResult, ResolverError> {
        let api_key = self
            .api_key
            .as_ref()
            .ok_or_else(|| ResolverError::Auth("MISTRAL_API_KEY not set".to_string()))?;

        if self.is_rate_limited() {
            return Err(ResolverError::RateLimit(
                "Mistral is rate limited".to_string(),
            ));
        }

        // Step 1: Create an agent with web_search tool
        let client = get_client();
        let create_response = client
            .post("https://api.mistral.ai/v1/agents")
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .json(&CreateAgentRequest {
                model: "mistral-small-latest",
                name: "url-extractor",
                instructions: "Extract and summarize content from web pages. Return clean markdown.",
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

        // Step 2: Start a conversation to extract the URL
        let conv_response = client
            .post("https://api.mistral.ai/v1/conversations")
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .json(&StartConversationRequest {
                agent_id: agent_id.clone(),
                inputs: format!(
                    "Extract the main content from this URL and return it as markdown: {url}"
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
            browser_result_from_evidence(url, &conv.evidence())
        } else {
            if conv_response.status() == 429 {
                self.set_rate_limited(true);
            }
            let error_text = conv_response.text().await.unwrap_or_default();
            Err(detect_error_type(&error_text))
        };

        // Step 3: Cleanup - delete the agent
        if let Err(e) = self.delete_agent(&agent_id, api_key).await {
            tracing::warn!("Failed to delete Mistral agent {}: {}", agent_id, e);
        }

        result
    }
}

impl MistralBrowserProvider {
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
    use crate::providers::UrlProvider;
    use crate::providers::mistral_evidence::ConversationResponse;

    fn evidence(json: &str) -> ConversationEvidence {
        serde_json::from_str::<ConversationResponse>(json)
            .expect("fixture")
            .evidence()
    }

    #[test]
    fn test_provider_name() {
        let provider = MistralBrowserProvider::new();
        assert_eq!(provider.name(), "mistral_browser");
    }

    #[test]
    fn unrelated_page_evidence_is_rejected() {
        let evidence = evidence(
            r#"{"outputs": [
                {"type": "tool.execution", "name": "web_search"},
                {"type": "message.output", "content": [
                    {"type": "text", "text": "Content from another page."},
                    {"type": "tool_reference", "tool": "web_search",
                     "title": "Other", "url": "https://other.example.org/page"}
                ]}
            ]}"#,
        );
        assert!(browser_result_from_evidence("https://docs.example.org/guide", &evidence).is_err());
    }

    #[test]
    fn matching_page_evidence_is_accepted() {
        let evidence = evidence(
            r#"{"outputs": [
                {"type": "tool.execution", "name": "web_search"},
                {"type": "message.output", "content": [
                    {"type": "text", "text": "Extracted page content."},
                    {"type": "tool_reference", "tool": "web_search",
                     "title": "Guide", "url": "https://docs.example.org/guide/"}
                ]}
            ]}"#,
        );
        let result = browser_result_from_evidence("https://docs.example.org/guide", &evidence)
            .expect("matching evidence must be accepted");
        assert_eq!(result.source, "mistral_browser");
        assert!(
            result
                .validated_links
                .contains(&"https://docs.example.org/guide/".to_string())
        );
        assert!(
            result
                .content
                .as_deref()
                .unwrap_or("")
                .contains("Extracted page content.")
        );
    }

    #[test]
    fn completion_without_tool_evidence_is_rejected() {
        let evidence = evidence(
            r#"{"outputs": [{"type": "message.output", "content": [
                {"type": "text", "text": "Plausible page content for https://docs.example.org/guide"}
            ]}]}"#,
        );
        assert!(browser_result_from_evidence("https://docs.example.org/guide", &evidence).is_err());
    }
}
