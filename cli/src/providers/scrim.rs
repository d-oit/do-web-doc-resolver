//! Scrim provider: local JavaScript rendering and search through the sandbox.
//!
//! Scrim (https://github.com/d-oit/scrim) is a pure-local Rust headless browser with no LLM or
//! API keys. It runs only inside the fail-closed sandbox in `scripts/sandbox` (ADR-019) via
//! `docker compose run --rm -T scrim ...`, never on the host. The provider is opt-in through
//! `DO_WDR_SCRIM_ENABLED=1`; when disabled it is unavailable and skipped by the cascade.

use crate::error::ResolverError;
use crate::types::ResolvedResult;
use async_trait::async_trait;
use std::result::Result;
use std::time::Duration;

const SCRIM_TIMEOUT_SECS: u64 = 60;
const SCRIM_MAX_OUTPUT_BYTES: usize = 5 * 1024 * 1024;

/// Search engines tried in order for `ScrimSearchProvider`.
const SEARCH_ENGINES: [&str; 2] = [
    "https://html.duckduckgo.com/html/?q={query}",
    "https://lite.duckduckgo.com/lite/?q={query}",
];

/// Whether the Scrim provider is explicitly enabled.
pub fn scrim_enabled() -> bool {
    std::env::var("DO_WDR_SCRIM_ENABLED")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// Whether LLM-backed Mistral web search is explicitly enabled.
pub fn mistral_llm_enabled() -> bool {
    std::env::var("DO_WDR_MISTRAL_ENABLED")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// The argv that runs Scrim in the sandbox (mirrors `scripts/sandbox/runner.py`).
fn sandbox_argv(args: &[&str]) -> Vec<String> {
    let compose = std::path::Path::new("scripts/sandbox/compose.yaml");
    let mut argv: Vec<String> = ["docker", "compose", "-f"]
        .into_iter()
        .map(String::from)
        .collect();
    argv.push(compose.to_string_lossy().into_owned());
    argv.extend(["run", "--rm", "-T", "scrim"].into_iter().map(String::from));
    argv.extend(args.iter().map(|s| (*s).to_string()));
    argv
}

/// Run Scrim in the sandbox and return stdout.
async fn run_scrim(args: &[&str]) -> Result<String, ResolverError> {
    if !scrim_enabled() {
        return Err(ResolverError::Provider(
            "scrim disabled (set DO_WDR_SCRIM_ENABLED=1)".to_string(),
        ));
    }
    let argv = sandbox_argv(args);
    let mut command = tokio::process::Command::new(&argv[0]);
    command
        .args(&argv[1..])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    // Only the variables docker itself needs reach the child.
    command.env_clear();
    for name in [
        "PATH",
        "HOME",
        "DOCKER_HOST",
        "DOCKER_CONFIG",
        "DOCKER_CONTEXT",
        "XDG_RUNTIME_DIR",
    ] {
        if let Ok(value) = std::env::var(name) {
            command.env(name, value);
        }
    }

    let output = tokio::time::timeout(Duration::from_secs(SCRIM_TIMEOUT_SECS), command.output())
        .await
        .map_err(|_| ResolverError::Network("scrim sandbox timed out".to_string()))?
        .map_err(|e| ResolverError::Provider(format!("scrim sandbox unavailable: {e}")))?;

    if output.stdout.len() > SCRIM_MAX_OUTPUT_BYTES {
        return Err(ResolverError::Provider(format!(
            "scrim output exceeds {SCRIM_MAX_OUTPUT_BYTES} bytes"
        )));
    }
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(ResolverError::Provider(format!(
            "scrim sandbox exited {}: {}",
            output.status.code().unwrap_or(-1),
            detail.trim().chars().take(500).collect::<String>()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// URL provider: render a page with Scrim and return its Markdown.
pub struct ScrimProvider;

impl ScrimProvider {
    pub fn new() -> Self {
        Self
    }
}

impl Default for ScrimProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl crate::providers::UrlProvider for ScrimProvider {
    fn name(&self) -> &str {
        "scrim"
    }

    fn is_available(&self) -> bool {
        scrim_enabled()
    }

    async fn extract(&self, url: &str) -> Result<ResolvedResult, ResolverError> {
        if !crate::resolver::cascade::is_safe_url(url) {
            return Err(ResolverError::Auth(format!("URL blocked (SSRF): {url}")));
        }
        let output = run_scrim(&["fetch", url, "--dump", "markdown"]).await?;
        let content = output.trim().to_string();
        if content.len() < crate::config::Config::default().min_chars {
            return Err(ResolverError::Provider(format!(
                "scrim returned insufficient content ({} chars)",
                content.len()
            )));
        }
        Ok(ResolvedResult::new(url, Some(content), "scrim", 0.9))
    }
}

/// Query provider: render DuckDuckGo's HTML results page with Scrim and extract results.
pub struct ScrimSearchProvider;

impl ScrimSearchProvider {
    pub fn new() -> Self {
        Self
    }
}

impl Default for ScrimSearchProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl crate::providers::QueryProvider for ScrimSearchProvider {
    fn name(&self) -> &str {
        "scrim_search"
    }

    fn is_available(&self) -> bool {
        scrim_enabled()
    }

    async fn search(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<ResolvedResult>, ResolverError> {
        let mut last_error: Option<ResolverError> = None;
        for template in SEARCH_ENGINES {
            let url = template.replace("{query}", &urlencoding::encode(query));
            match run_scrim(&["fetch", &url, "--dump", "html"]).await {
                Ok(html) => {
                    let results = parse_ddg_html(&html, limit);
                    if !results.is_empty() {
                        return Ok(results);
                    }
                }
                Err(err) => {
                    last_error = Some(err);
                }
            }
        }
        Err(last_error.unwrap_or_else(|| {
            ResolverError::Provider(format!("scrim_search returned no results for: {query}"))
        }))
    }
}

/// Extract DuckDuckGo HTML/Lite results from rendered HTML.
///
/// Kept deliberately small: it scans for `result__a` / `result-link` anchors and the matching
/// `result__snippet` / `result-snippet` snippets, mirroring `scripts/providers/scrim_search.py`.
pub fn parse_ddg_html(html: &str, limit: usize) -> Vec<ResolvedResult> {
    let mut results = Vec::new();
    let anchors = extract_anchors(html);
    let snippets = extract_snippets(html);

    for (index, (href, title)) in anchors.into_iter().enumerate() {
        if results.len() >= limit {
            break;
        }
        let url = decode_ddg_url(&href);
        if url.is_empty() || title.trim().is_empty() {
            continue;
        }
        let snippet = snippets.get(index).cloned().unwrap_or_default();
        let content = if snippet.trim().is_empty() {
            title.trim().to_string()
        } else {
            snippet.trim().to_string()
        };
        results.push(ResolvedResult::new(
            url,
            Some(content),
            "scrim_search",
            0.75,
        ));
    }
    results
}

fn extract_anchors(html: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(start) = rest.find("<a") {
        let after_start = &rest[start..];
        let Some(end) = after_start.find('>') else {
            break;
        };
        let open_tag = &after_start[..=end];
        let is_result = open_tag.contains("result__a") || open_tag.contains("result-link");
        if is_result {
            if let Some(href) = extract_attr(open_tag, "href") {
                let after_tag = &after_start[end + 1..];
                let (inner, consumed) = match after_tag.find("</a>") {
                    Some(pos) => (&after_tag[..pos], end + 1 + pos + 4),
                    None => (after_tag, after_start.len()),
                };
                out.push((href, decode_entities(&strip_tags(inner))));
                rest = &after_start[consumed..];
                continue;
            }
        }
        rest = &after_start[end + 1..];
    }
    out
}

fn extract_snippets(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(pos) = rest
        .find("result__snippet")
        .or_else(|| rest.find("result-snippet"))
    {
        let Some(tag_end) = rest[pos..].find('>') else {
            break;
        };
        let start = pos + tag_end + 1;
        let Some(end_rel) = rest[start..]
            .find("</td>")
            .or_else(|| rest[start..].find("</a>"))
        else {
            rest = &rest[start..];
            continue;
        };
        let inner = &rest[start..start + end_rel];
        out.push(decode_entities(&strip_tags(inner)));
        rest = &rest[start + end_rel..];
    }
    out
}

fn extract_attr(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let end = tag[start..].find('"')?;
    Some(tag[start..start + end].to_string())
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_entities(input: &str) -> String {
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

/// Decode a DuckDuckGo redirect link (`/l/?uddg=...`) to the destination URL.
pub fn decode_ddg_url(raw: &str) -> String {
    let raw = raw.trim();
    if raw.starts_with("http://") || raw.starts_with("https://") {
        if let Ok(parsed) = url::Url::parse(raw) {
            if parsed
                .host_str()
                .map(|h| h.ends_with("duckduckgo.com"))
                .unwrap_or(false)
                && parsed.path().starts_with("/l/")
            {
                if let Some((_, uddg)) = parsed.query_pairs().find(|(k, _)| k == "uddg") {
                    return uddg.into_owned();
                }
                return String::new();
            }
        }
        return raw.to_string();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::QueryProvider;
    use crate::providers::UrlProvider;

    #[test]
    fn test_provider_names() {
        assert_eq!(ScrimProvider::new().name(), "scrim");
        assert_eq!(ScrimSearchProvider::new().name(), "scrim_search");
    }

    #[test]
    fn test_disabled_by_default() {
        // Only meaningful when the env var is unset in the test environment.
        if std::env::var("DO_WDR_SCRIM_ENABLED").is_err() {
            assert!(!ScrimProvider::new().is_available());
            assert!(!ScrimSearchProvider::new().is_available());
        }
    }

    #[test]
    fn test_sandbox_argv_uses_docker_compose() {
        let argv = sandbox_argv(&["fetch", "https://example.com", "--dump", "markdown"]);
        assert_eq!(argv[0], "docker");
        assert_eq!(argv[1], "compose");
        assert_eq!(argv[2], "-f");
        assert!(argv[3].ends_with("scripts/sandbox/compose.yaml"));
        assert_eq!(&argv[4..8], &["run", "--rm", "-T", "scrim"]);
        assert_eq!(
            &argv[8..],
            &["fetch", "https://example.com", "--dump", "markdown"]
        );
    }

    #[test]
    fn test_decode_ddg_url() {
        assert_eq!(
            decode_ddg_url("https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com&rut=abc"),
            "https://example.com"
        );
        assert_eq!(
            decode_ddg_url("https://example.com/docs"),
            "https://example.com/docs"
        );
        assert_eq!(decode_ddg_url("/relative"), "");
    }

    #[test]
    fn test_mistral_llm_enabled_defaults_false() {
        if std::env::var("DO_WDR_MISTRAL_ENABLED").is_err() {
            assert!(!mistral_llm_enabled());
        }
    }

    #[test]
    fn test_parse_ddg_html_extracts_results() {
        let html = r#"
            <a rel="nofollow" class="result__a" href="https://docs.python.org/3/library/asyncio.html">asyncio docs</a>
            <a class="result__snippet" href="https://docs.python.org/3/library/asyncio.html">Asynchronous I/O in Python</a>
            <a rel="nofollow" class="result-link" href="https://realpython.com/async-io-python/">Real Python</a>
            <td class="result-snippet">Hands-on walkthrough</td>
        "#;
        let results = parse_ddg_html(html, 5);
        assert_eq!(results.len(), 2);
        assert_eq!(
            results[0].url,
            "https://docs.python.org/3/library/asyncio.html"
        );
        assert_eq!(results[0].source, "scrim_search");
        assert!(
            results[0]
                .content
                .as_deref()
                .unwrap_or("")
                .contains("Asynchronous I/O")
        );
        assert_eq!(results[1].url, "https://realpython.com/async-io-python/");
    }

    #[test]
    fn test_parse_ddg_html_handles_non_ascii_markup() {
        let html = "<p>日本語のテキスト — déjà vu</p><a class=\"result__a\" href=\"https://example.com\">Example</a><a class=\"result__snippet\">ñandú</a>";
        let results = parse_ddg_html(html, 5);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].url, "https://example.com");
    }

    #[test]
    fn test_decode_ddg_url_decodes_percent_escapes_once() {
        // "https://example.com/a%20b?x=1%2520y" percent-encoded inside uddg.
        assert_eq!(
            decode_ddg_url(
                "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%2520b%3Fx%3D1%252520y"
            ),
            "https://example.com/a%20b?x=1%2520y"
        );
        assert_eq!(
            decode_ddg_url("https://duckduckgo.com.evil.com/l/?uddg=https%3A%2F%2Fexample.com"),
            "https://duckduckgo.com.evil.com/l/?uddg=https%3A%2F%2Fexample.com"
        );
    }
}
