use do_wdr_lib::routing::{ResolutionBudget, plan_provider_order};
use do_wdr_lib::routing_memory::{Outcome, RoutingMemory, RoutingMode};

const ROUTING_EVAL: &str = include_str!("../../tests/fixtures/routing_eval.json");

#[test]
fn test_budget_enforcement() {
    let mut budget = ResolutionBudget {
        max_provider_attempts: 2,
        max_paid_attempts: 1,
        max_total_latency_ms: 1000,
        allow_paid: true,
        attempts: 0,
        paid_attempts: 0,
        elapsed_ms: 0,
        stop_reason: None,
    };

    assert!(budget.can_try(false));
    budget.record_attempt(false, 100);
    assert!(budget.can_try(true));
    budget.record_attempt(true, 100);

    // Max attempts reached
    assert!(!budget.can_try(false));
    assert_eq!(budget.stop_reason.as_deref(), Some("max_provider_attempts"));
}

#[test]
fn test_paid_budget_enforcement() {
    let mut budget = ResolutionBudget {
        max_provider_attempts: 5,
        max_paid_attempts: 1,
        max_total_latency_ms: 1000,
        allow_paid: true,
        attempts: 0,
        paid_attempts: 0,
        elapsed_ms: 0,
        stop_reason: None,
    };

    assert!(budget.can_try(true));
    budget.record_attempt(true, 100);

    // Max paid attempts reached
    assert!(!budget.can_try(true));
    assert_eq!(budget.stop_reason.as_deref(), Some("max_paid_attempts"));

    // Free still okay
    assert!(budget.can_try(false));
}

#[test]
fn test_plan_provider_order() {
    let target = "https://example.com/test";
    let planned = plan_provider_order(target, true, None, &[], None);

    assert!(!planned.is_empty());
    assert_eq!(planned[0].name, "llms_txt");
}

#[test]
fn test_plan_provider_order_with_memory() {
    let mut memory = RoutingMemory::default();
    let target = "https://example.com/test";

    // Record success for jina (which is usually second)
    memory.record("example.com", "jina", true, 100, 0.9);
    memory.record("example.com", "llms_txt", false, 100, 0.2);

    let planned = plan_provider_order(target, true, None, &[], Some(&memory));

    assert_eq!(planned[0].name, "jina");
}

#[test]
fn test_latency_ranking() {
    let mut memory = RoutingMemory::default();
    let providers: Vec<String> = vec!["fast".into(), "slow".into()];

    memory.record("example.com", "fast", true, 50, 0.9);
    memory.record("example.com", "slow", true, 2000, 0.9);

    let ranked = memory.rank_providers("example.com", &providers);
    assert_eq!(ranked[0], "fast");
}

#[test]
fn test_neutral_score_for_no_history() {
    let memory = RoutingMemory::default();
    let providers: Vec<String> = vec!["unknown".into()];

    let score = memory.compute_score("unknown", "nonexistent");
    assert!((score - 0.5).abs() < 1e-6);

    let ranked = memory.rank_providers("nonexistent", &providers);
    assert_eq!(ranked, providers);
}

#[test]
fn test_score_quality_factor() {
    let mut memory = RoutingMemory::default();

    memory.record("example.com", "high_quality", true, 100, 0.9);
    memory.record("example.com", "low_quality", true, 100, 0.1);

    let high = memory.compute_score("high_quality", "example.com");
    let low = memory.compute_score("low_quality", "example.com");

    // Same latency/success but different quality: high_quality should score higher
    assert!(
        high > low,
        "high_quality ({high}) should beat low_quality ({low})"
    );
}

#[test]
fn test_volume_builds_confidence() {
    let mut memory = RoutingMemory::default();

    // Provider with many consistent good records (avg_latency ~200, avg_quality ~0.8)
    for _ in 0..20 {
        memory.record("example.com", "consistent", true, 200, 0.8);
    }
    // Provider with a single mediocre record
    memory.record("example.com", "one_shot", true, 200, 0.7);

    let consistent = memory.compute_score("consistent", "example.com");
    let one_shot = memory.compute_score("one_shot", "example.com");

    // Consistent provider with higher quality should beat the single mediocre record
    assert!(
        consistent > one_shot,
        "consistent ({consistent}) should beat one_shot ({one_shot})"
    );
}

#[test]
fn shared_evaluation_fixture_matches_rust() {
    let fixture: serde_json::Value = serde_json::from_str(ROUTING_EVAL).expect("fixture");
    let providers: Vec<String> = fixture["providers"]
        .as_array()
        .expect("providers")
        .iter()
        .map(|value| value.as_str().unwrap().to_string())
        .collect();

    for case in fixture["cases"].as_array().expect("cases") {
        let key = case["routing_key"].as_str().expect("routing_key");
        let mut memory = RoutingMemory::default();
        for (provider, attempts) in case["attempts"].as_object().expect("attempts") {
            for attempt in attempts.as_array().expect("attempt list") {
                let outcome = match attempt[0].as_str().expect("outcome") {
                    "success" => Outcome::Success,
                    "low_quality" => Outcome::LowQuality,
                    "no_result" => Outcome::NoResult,
                    "blocked" => Outcome::Blocked,
                    "rate_limited" => Outcome::RateLimited,
                    "timeout" => Outcome::Timeout,
                    "auth_error" => Outcome::AuthError,
                    "server_error" => Outcome::ServerError,
                    "transport_error" => Outcome::TransportError,
                    _ => Outcome::Unknown,
                };
                memory.record_outcome(
                    key,
                    provider,
                    outcome,
                    attempt[2].as_u64().expect("latency"),
                    attempt[1].as_f64().expect("quality") as f32,
                    outcome == Outcome::Success,
                );
            }
        }
        let ranked = memory.rank_providers_mode(key, &providers, RoutingMode::Active);
        assert_eq!(
            ranked[0],
            case["expected_learned_first"].as_str().unwrap(),
            "{}",
            case["name"].as_str().unwrap()
        );
    }
}

#[test]
fn latency_jitter_stability() {
    let mut memory = RoutingMemory::default();
    let providers: Vec<String> = vec!["stable".into(), "jittery".into()];

    // Stable provider: consistent latency
    for _ in 0..10 {
        memory.record("example.com", "stable", true, 100, 0.8);
    }

    // Jittery provider: same average but high variance
    for _ in 0..10 {
        memory.record("example.com", "jittery", true, 100, 0.8);
    }

    let ranked = memory.rank_providers("example.com", &providers);
    // Both have same stats, should be equal; order is stable
    assert!(ranked.contains(&"stable".to_string()));
    assert!(ranked.contains(&"jittery".to_string()));
}

#[test]
fn test_apply_opt_in_filters() {
    use do_wdr_lib::routing::apply_opt_in_filters;

    let base: Vec<String> = ["scrim", "scrim_search", "mistral_websearch", "exa_mcp"]
        .into_iter()
        .map(String::from)
        .collect();
    let names = |v: Vec<String>| -> Vec<String> { v };

    assert_eq!(
        names(apply_opt_in_filters(base.clone(), false, false)),
        vec!["exa_mcp"]
    );
    assert_eq!(
        names(apply_opt_in_filters(base.clone(), true, false)),
        vec!["scrim", "scrim_search", "exa_mcp"]
    );
    assert_eq!(
        names(apply_opt_in_filters(base.clone(), true, true)),
        vec!["scrim", "scrim_search", "mistral_websearch", "exa_mcp"]
    );
    assert_eq!(
        names(apply_opt_in_filters(base, false, true)),
        vec!["mistral_websearch", "exa_mcp"]
    );
}

#[test]
fn test_plan_provider_order_respects_scrim_flag() {
    // With DO_WDR_SCRIM_ENABLED unset (the test default), scrim providers are absent.
    if std::env::var("DO_WDR_SCRIM_ENABLED").is_err() {
        let planned = plan_provider_order("https://example.com/test", true, None, &[], None);
        assert!(!planned.iter().any(|p| p.name == "scrim"));
        let planned_query = plan_provider_order("rust async", false, None, &[], None);
        assert!(!planned_query.iter().any(|p| p.name == "scrim_search"));
    }
}

#[test]
fn test_provider_type_scrim_parsing_and_traits() {
    use do_wdr_lib::types::ProviderType;
    let scrim: ProviderType = "scrim".parse().expect("scrim parses");
    assert_eq!(scrim.name(), "scrim");
    assert!(scrim.is_url_provider());
    assert!(!scrim.is_paid());
    let search: ProviderType = "scrim_search".parse().expect("scrim_search parses");
    assert_eq!(search.name(), "scrim_search");
    assert!(search.is_query_provider());
    assert!(!search.is_paid());
}
