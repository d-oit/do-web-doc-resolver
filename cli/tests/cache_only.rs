//! Offline tests for `--cache-only` and `--skip-cache` startup behavior.
//!
//! Each test seeds a temporary cache or routing state and runs the compiled
//! binary from an empty working directory, so no live provider or network
//! access is involved.

#[cfg(feature = "semantic-cache")]
mod with_cache_feature {
    use do_wdr_lib::config::Config;
    use do_wdr_lib::resolver::Resolver;
    use do_wdr_lib::routing_memory::{Outcome, RoutingMemory};
    use do_wdr_lib::state_store::PersistedState;
    use do_wdr_lib::types::ResolvedResult;
    use std::path::Path;
    use std::process::{Command, Output};
    use tempfile::TempDir;

    const BIN: &str = env!("CARGO_BIN_EXE_do-wdr");
    const URL: &str = "https://example.org/docs/page";

    fn json_stdout(output: &Output) -> serde_json::Value {
        serde_json::from_str(&String::from_utf8_lossy(&output.stdout))
            .unwrap_or_else(|e| panic!("parseable JSON on stdout: {e}"))
    }

    async fn seed_cache(cache_dir: &Path, url: &str, content: &str) {
        let mut config = Config::default();
        config.semantic_cache.enabled = true;
        config.semantic_cache.path = cache_dir.to_string_lossy().into_owned();
        let resolver = Resolver::with_config(config).await;
        let cache = resolver.cache().expect("semantic cache must be enabled");
        cache
            .store(
                url,
                &[ResolvedResult::new(
                    url,
                    Some(content.to_string()),
                    "jina",
                    0.9,
                )],
                "jina",
            )
            .await
            .expect("store cached result");
    }

    fn seed_routing_state(cache_dir: &Path) {
        let mut memory = RoutingMemory::default();
        memory.record_outcome("127.0.0.1", "jina", Outcome::Success, 100, 0.9, true);
        let state = PersistedState {
            routing_memory: memory,
            ..PersistedState::default()
        };
        state
            .save(cache_dir.to_str().expect("utf8 cache path"))
            .expect("save routing state");
    }

    fn run(args: &[&str], cache_dir: &Path, envs: &[(&str, &str)]) -> Output {
        let mut command = Command::new(BIN);
        command
            .args(args)
            .current_dir(cache_dir)
            .env_remove("DO_WDR_CONFIG")
            .env("DO_WDR_LOG_LEVEL", "info")
            .env("DO_WDR_SEMANTIC_CACHE__PATH", cache_dir);
        for (key, value) in envs {
            command.env(key, value);
        }
        command.output().expect("run do-wdr")
    }

    #[tokio::test]
    async fn cache_only_hit_compacts_output_and_reports_hit_metrics() {
        let dir = TempDir::new().expect("temp dir");
        seed_cache(
            dir.path(),
            URL,
            "First section\nCookie Policy\nSecond section\n",
        )
        .await;
        seed_routing_state(dir.path());

        let output = run(
            &[
                "resolve",
                URL,
                "--cache-only",
                "--json",
                "--max-chars",
                "1000",
            ],
            dir.path(),
            &[],
        );
        assert!(
            output.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8_lossy(&output.stdout);
        let payload: serde_json::Value = serde_json::from_str(&stdout).expect("parseable JSON");
        assert_eq!(payload["source"], "jina");
        assert_eq!(payload["url"], URL);
        assert_eq!(payload["content"], "First section\nSecond section");
        assert!(payload.get("error").is_none(), "payload: {payload}");
        assert!(payload.get("error_code").is_none(), "payload: {payload}");
        assert_eq!(payload["metrics"]["cache_hit"], true);
        assert_eq!(
            payload["metrics"]["provider_metrics"],
            serde_json::json!([])
        );
        assert!(
            payload["metrics"]["total_latency_ms"].as_u64().unwrap_or(0) >= 1,
            "latency: {}",
            payload["metrics"]["total_latency_ms"]
        );

        // The resolver never starts, so prewarming never runs.
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!stderr.contains("Pre-warming cache"), "stderr: {stderr}");
        assert!(!stderr.contains("Pre-warm failed"), "stderr: {stderr}");

        let truncated = run(
            &["resolve", URL, "--cache-only", "--max-chars", "5"],
            dir.path(),
            &[],
        );
        assert!(
            truncated.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&truncated.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&truncated.stdout).trim(), "First");
    }

    #[tokio::test]
    async fn cache_only_canonicalizes_url_spellings_instead_of_using_query_keys() {
        let dir = TempDir::new().expect("temp dir");
        seed_cache(dir.path(), URL, "URL BODY").await;
        // The same token sorted text in the query namespace must never answer
        // an uppercase or whitespace-padded URL request.
        seed_cache(dir.path(), "docs example https org page", "QUERY BODY").await;

        for spelling in [
            "HTTPS://EXAMPLE.ORG/docs/page",
            "  HTTPS://Example.Org/docs/page  ",
        ] {
            let output = run(
                &["resolve", spelling, "--cache-only", "--json"],
                dir.path(),
                &[],
            );
            assert!(
                output.status.success(),
                "spelling {spelling:?} stderr: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            let payload: serde_json::Value =
                serde_json::from_str(&String::from_utf8_lossy(&output.stdout)).expect("json");
            assert_eq!(payload["content"], "URL BODY", "spelling {spelling:?}");
        }
    }

    #[tokio::test]
    async fn cache_only_miss_is_distinct_from_cache_unavailable() {
        let dir = TempDir::new().expect("temp dir");
        seed_cache(dir.path(), "https://example.org/a/b", "cached body").await;

        // `/b/a` sorts to the same tokens as `/a/b` but is a different URL.
        let output = run(
            &[
                "resolve",
                "https://example.org/b/a",
                "--cache-only",
                "--json",
            ],
            dir.path(),
            &[],
        );
        assert!(!output.status.success());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains("cache-only miss"), "stderr: {stderr}");
        assert!(!stderr.contains("Pre-warming cache"), "stderr: {stderr}");
        let payload = json_stdout(&output);
        assert_eq!(payload["error_code"], "cache_miss", "payload: {payload}");
        assert!(
            payload["error"]
                .as_str()
                .is_some_and(|message| !message.is_empty()),
            "payload: {payload}"
        );
    }

    #[tokio::test]
    async fn cache_only_reports_disabled_and_unusable_cache() {
        let dir = TempDir::new().expect("temp dir");

        let disabled = run(
            &["resolve", URL, "--cache-only"],
            dir.path(),
            &[("DO_WDR_SEMANTIC_CACHE__ENABLED", "false")],
        );
        assert!(!disabled.status.success());
        let stderr = String::from_utf8_lossy(&disabled.stderr);
        assert!(
            stderr.contains("semantic cache is disabled"),
            "stderr: {stderr}"
        );

        let blocker = dir.path().join("not-a-directory");
        std::fs::write(&blocker, "x").expect("write blocker");
        let unusable = run(
            &["resolve", URL, "--cache-only"],
            dir.path(),
            &[(
                "DO_WDR_SEMANTIC_CACHE__PATH",
                blocker.to_str().expect("utf8 blocker path"),
            )],
        );
        assert!(!unusable.status.success());
        let stderr = String::from_utf8_lossy(&unusable.stderr);
        assert!(
            stderr.contains("cannot open the semantic cache"),
            "stderr: {stderr}"
        );

        let disabled_json = run(
            &["resolve", URL, "--cache-only", "--json"],
            dir.path(),
            &[("DO_WDR_SEMANTIC_CACHE__ENABLED", "false")],
        );
        assert!(!disabled_json.status.success());
        let payload = json_stdout(&disabled_json);
        assert_eq!(
            payload["error_code"], "cache_disabled",
            "payload: {payload}"
        );
        assert!(payload["error"].as_str().is_some_and(|m| !m.is_empty()));

        let unusable_json = run(
            &["resolve", URL, "--cache-only", "--json"],
            dir.path(),
            &[(
                "DO_WDR_SEMANTIC_CACHE__PATH",
                blocker.to_str().expect("utf8 blocker path"),
            )],
        );
        assert!(!unusable_json.status.success());
        let payload = json_stdout(&unusable_json);
        assert_eq!(
            payload["error_code"], "cache_unavailable",
            "payload: {payload}"
        );
        assert!(payload["error"].as_str().is_some_and(|m| !m.is_empty()));
    }

    #[test]
    fn cache_only_json_reports_invalid_and_blocked_url_codes() {
        let dir = TempDir::new().expect("temp dir");

        let invalid = run(
            &["resolve", "free text query", "--cache-only", "--json"],
            dir.path(),
            &[],
        );
        assert!(!invalid.status.success());
        let payload = json_stdout(&invalid);
        assert_eq!(payload["error_code"], "invalid_url", "payload: {payload}");
        assert!(payload["error"].as_str().is_some_and(|m| !m.is_empty()));

        let blocked = run(
            &["resolve", "http://localhost/page", "--cache-only", "--json"],
            dir.path(),
            &[],
        );
        assert!(!blocked.status.success());
        let payload = json_stdout(&blocked);
        assert_eq!(payload["error_code"], "blocked_url", "payload: {payload}");
        assert!(payload["error"].as_str().is_some_and(|m| !m.is_empty()));
    }

    #[test]
    fn cache_only_rejects_free_text_and_conflicting_flags() {
        let dir = TempDir::new().expect("temp dir");

        let output = run(
            &["resolve", "free text query", "--cache-only"],
            dir.path(),
            &[],
        );
        assert!(!output.status.success());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains("needs an http(s) URL"), "stderr: {stderr}");

        for extra in [
            &["--provider", "exa"][..],
            &["--synthesize"][..],
            &["--skip-cache"][..],
        ] {
            let mut args = vec!["resolve", URL, "--cache-only"];
            args.extend_from_slice(extra);
            let output = run(&args, dir.path(), &[]);
            assert_eq!(output.status.code(), Some(2), "args: {args:?}");
            let stderr = String::from_utf8_lossy(&output.stderr);
            assert!(stderr.contains("cannot be used with"), "stderr: {stderr}");
        }
    }

    #[tokio::test]
    async fn skip_cache_skips_prewarm_but_ordinary_runs_keep_it() {
        let dir = TempDir::new().expect("temp dir");
        seed_routing_state(dir.path());
        // `http://localhost` is rejected by the SSRF guard, so neither run
        // touches the network.
        let blocked = "http://localhost/page";

        let skipped = run(&["resolve", blocked, "--skip-cache"], dir.path(), &[]);
        assert!(!skipped.status.success());
        let skipped_stderr = String::from_utf8_lossy(&skipped.stderr);
        assert!(
            !skipped_stderr.contains("Pre-warming cache"),
            "stderr: {skipped_stderr}"
        );
        assert!(
            !skipped_stderr.contains("Pre-warm failed for domain"),
            "stderr: {skipped_stderr}"
        );

        let ordinary = run(&["resolve", blocked], dir.path(), &[]);
        assert!(!ordinary.status.success());
        let ordinary_stderr = String::from_utf8_lossy(&ordinary.stderr);
        assert!(
            ordinary_stderr.contains("Pre-warming cache for 1 domains"),
            "stderr: {ordinary_stderr}"
        );
        assert!(
            ordinary_stderr.contains("Pre-warm failed for domain 127.0.0.1"),
            "stderr: {ordinary_stderr}"
        );
    }
}

#[cfg(not(feature = "semantic-cache"))]
mod without_cache_feature {
    use do_wdr_lib::cache_only::{CacheOnlyError, resolve_cached_url};
    use do_wdr_lib::config::Config;
    use std::process::Command;

    const BIN: &str = env!("CARGO_BIN_EXE_do-wdr");
    const URL: &str = "https://example.org/docs/page";

    #[tokio::test]
    async fn cache_only_reports_unsupported_build() {
        let config = Config::default();
        let result = resolve_cached_url(URL, &config).await;
        assert!(matches!(result, Err(CacheOnlyError::Unsupported)));
        let error = result.expect_err("unsupported");
        assert_eq!(error.code(), "cache_unsupported");
        let message = error.to_string();
        assert!(message.contains("semantic-cache feature"), "{message}");
    }

    #[test]
    fn cache_only_cli_json_reports_unsupported_code() {
        let dir = tempfile::TempDir::new().expect("temp dir");
        let output = Command::new(BIN)
            .args(["resolve", URL, "--cache-only", "--json"])
            .current_dir(dir.path())
            .env_remove("DO_WDR_CONFIG")
            .env("DO_WDR_LOG_LEVEL", "info")
            .output()
            .expect("run do-wdr");
        assert!(!output.status.success());
        let payload: serde_json::Value =
            serde_json::from_slice(&output.stdout).expect("json error on stdout");
        assert_eq!(
            payload["error_code"], "cache_unsupported",
            "payload: {payload}"
        );
        assert!(
            payload["error"].as_str().is_some_and(|m| !m.is_empty()),
            "payload: {payload}"
        );
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!stderr.contains("Pre-warming cache"), "stderr: {stderr}");
    }
}
