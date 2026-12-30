//! Web Documentation Resolver CLI - Main Entry Point
//!
//! This binary provides a command-line interface for resolving web URLs
//! and queries into documentation content.

use anyhow::Result;
use std::process::ExitCode;
use std::sync::Arc;
use tracing_subscriber::{EnvFilter, fmt};

use do_wdr_lib::{
    cli::Cli,
    config::{Config, routing_profile_defaults},
    output::{ConfigOutput, JsonOutput, ProviderList},
    resolver::Resolver,
    types::ProviderType,
};

/// Initialize logging based on verbosity level and config log level
fn init_logging(verbose: u8, log_level: &str) {
    let filter = match verbose {
        1 => EnvFilter::new("do_wdr=debug,do_wdr_lib=debug"),
        _ if verbose >= 2 => EnvFilter::new("do_wdr=trace,do_wdr_lib=trace"),
        _ => {
            let lvl = log_level.trim().to_lowercase();
            match lvl.as_str() {
                "info" => EnvFilter::new("do_wdr=info,do_wdr_lib=info"),
                "trace" | "debug" | "warn" | "error" | "off" => {
                    EnvFilter::new(format!("do_wdr={lvl},do_wdr_lib={lvl}"))
                }
                _ => EnvFilter::try_from_default_env()
                    .unwrap_or_else(|_| EnvFilter::new("do_wdr=info,do_wdr_lib=info")),
            }
        }
    };

    fmt()
        .with_env_filter(filter)
        .with_target(true)
        .with_thread_ids(true)
        .with_file(true)
        .with_line_number(true)
        .with_writer(std::io::stderr)
        .init();
}

/// Build config from CLI args
#[allow(clippy::too_many_arguments)]
fn build_config(
    skip: Option<String>,
    providers_order: Option<String>,
    max_chars: Option<usize>,
    min_chars: Option<usize>,
    profile: Option<String>,
    quality_threshold: Option<f32>,
    max_provider_attempts: Option<usize>,
    max_paid_attempts: Option<usize>,
    max_total_latency_ms: Option<u64>,
    disable_routing_memory: bool,
) -> Config {
    let mut config = Config::load();

    if let Some(s) = skip {
        config.skip_providers = s.split(',').map(|p| p.trim().to_string()).collect();
    }

    if let Some(p) = providers_order {
        config.providers_order = p.split(',').map(|p| p.trim().to_string()).collect();
    }

    if let Some(m) = max_chars {
        config.max_chars = m;
    }

    if let Some(m) = min_chars {
        config.min_chars = m;
    }

    if let Some(ref p) = profile {
        if let Ok(prof) = p.parse() {
            config.profile = prof;
            let defaults = routing_profile_defaults(p);
            if quality_threshold.is_none() {
                config.quality_threshold = Some(defaults.quality_threshold);
            }
            if max_provider_attempts.is_none() {
                config.max_provider_attempts = Some(defaults.max_provider_attempts);
            }
            if max_paid_attempts.is_none() {
                config.max_paid_attempts = Some(defaults.max_paid_attempts);
            }
            if max_total_latency_ms.is_none() {
                config.max_total_latency_ms = Some(defaults.max_total_latency_ms);
            }
        }
    }

    if let Some(v) = quality_threshold {
        config.quality_threshold = Some(v);
    }
    if let Some(v) = max_provider_attempts {
        config.max_provider_attempts = Some(v);
    }
    if let Some(v) = max_paid_attempts {
        config.max_paid_attempts = Some(v);
    }
    if let Some(v) = max_total_latency_ms {
        config.max_total_latency_ms = Some(v);
    }
    if disable_routing_memory {
        config.disable_routing_memory = true;
    }

    config
}

/// Write a resolved result to the configured outputs.
fn emit_result(
    res: &do_wdr_lib::types::ResolvedResult,
    output: Option<&str>,
    json: bool,
    metrics_json: bool,
    metrics_file: Option<String>,
) -> Result<()> {
    if let Some(metrics) = &res.metrics {
        if metrics_json {
            println!("{}", serde_json::to_string_pretty(metrics)?);
        }
        if let Some(path) = metrics_file {
            std::fs::write(path, serde_json::to_string_pretty(metrics)?)?;
        }
    }

    if json {
        let json_output = JsonOutput::from_result(res);
        if let Some(out_path) = output {
            let json_str = serde_json::to_string_pretty(&json_output)?;
            std::fs::write(out_path, &json_str)?;
        } else {
            json_output.print();
        }
    } else {
        let content = res.content.as_deref().unwrap_or_default();
        if let Some(out_path) = output {
            std::fs::write(out_path, content)?;
        } else {
            println!("{content}");
        }
    }
    Ok(())
}

/// Handle the resolve command
#[allow(clippy::too_many_arguments)]
async fn handle_resolve(
    input: &str,
    output: Option<&str>,
    provider: Option<&str>,
    config: Config,
    json: bool,
    metrics_json: bool,
    metrics_file: Option<String>,
    skip_cache: bool,
    synthesize: bool,
    cache_only: bool,
) -> Result<()> {
    tracing::info!("Resolving: {}", input);

    let mut config = config;
    if skip_cache {
        config.semantic_cache.enabled = false;
    }

    // Cache-only runs straight to a local lookup: no resolver, no prewarming
    // and no provider fallback.
    if cache_only {
        return match do_wdr_lib::cache_only::resolve_cached_url(input, &config).await {
            Ok(res) => emit_result(&res, output, json, metrics_json, metrics_file),
            Err(e) => {
                if json {
                    JsonOutput::error_with_code(&e.to_string(), e.code()).print();
                }
                Err(anyhow::anyhow!("{e}"))
            }
        };
    }

    let resolver = Arc::new(Resolver::with_config(config.clone()).await);

    if skip_cache {
        tracing::debug!("Skipping cache pre-warming because --skip-cache is set");
    } else if let Err(e) = do_wdr_lib::startup::prewarm_cache(resolver.clone(), &config).await {
        tracing::warn!("Cache pre-warming failed: {}", e);
    }

    let result = if synthesize {
        resolver.resolve_aggregated(input).await
    } else if let Some(p) = provider {
        let provider_type: ProviderType = p
            .parse()
            .map_err(|e| anyhow::anyhow!("Invalid provider: {e}"))?;
        resolver.resolve_direct(input, provider_type).await
    } else {
        resolver.resolve(input).await
    };

    // Best-effort: keep routing memory / negative cache / breakers across
    // invocations (Plan 22 B4). Never fails the command.
    resolver.persist_state().await;

    match result {
        Ok(res) => emit_result(&res, output, json, metrics_json, metrics_file),
        Err(e) => {
            if json {
                let err_msg = e.to_string();
                let json_output = JsonOutput::error(&err_msg);
                json_output.print();
            }
            Err(anyhow::anyhow!("{e}"))
        }
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse_args();

    // Initialize logging
    init_logging(cli.verbose, &Config::load().log_level);

    // Run the appropriate command
    let result = match cli.command {
        do_wdr_lib::cli::Commands::Resolve(args) => {
            let config = build_config(
                args.skip.clone(),
                args.providers_order.clone(),
                args.max_chars,
                args.min_chars,
                args.profile.clone(),
                args.quality_threshold,
                args.max_provider_attempts,
                args.max_paid_attempts,
                args.max_total_latency_ms,
                args.disable_routing_memory,
            );
            tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(handle_resolve(
                    &args.input,
                    args.output.as_deref(),
                    args.provider.as_deref(),
                    config,
                    args.json,
                    args.metrics_json,
                    args.metrics_file.clone(),
                    args.skip_cache,
                    args.synthesize,
                    args.cache_only,
                ))
        }
        do_wdr_lib::cli::Commands::Providers => {
            ProviderList::print();
            Ok(())
        }
        do_wdr_lib::cli::Commands::Config => {
            let config = Config::load();
            ConfigOutput::print(&config);
            Ok(())
        }
        do_wdr_lib::cli::Commands::CacheStats => {
            #[cfg(feature = "semantic-cache")]
            {
                let config = Config::load();
                tokio::runtime::Runtime::new().unwrap().block_on(async {
                    if let Some(cache) = do_wdr_lib::SemanticCache::new(&config).await? {
                        let stats = cache.stats().await?;
                        do_wdr_lib::output::CacheStatsOutput::print(&stats);
                        Ok(())
                    } else {
                        eprintln!("Info: Semantic cache is disabled");
                        Ok(())
                    }
                })
            }
            #[cfg(not(feature = "semantic-cache"))]
            {
                eprintln!("Info: Semantic cache feature not enabled");
                Ok(())
            }
        }
    };

    match result {
        Ok(_) => ExitCode::SUCCESS,
        Err(e) => {
            tracing::error!("Error: {}", e);
            ExitCode::FAILURE
        }
    }
}
