export type BudgetProfile = "free" | "fast" | "balanced" | "quality";

export interface BudgetConfig {
  maxProviderAttempts: number;
  maxPaidAttempts: number;
  maxTotalLatencyMs: number;
  allowPaid: boolean;
}

export const BUDGET_PROFILES: Record<BudgetProfile, BudgetConfig> = {
  free: { maxProviderAttempts: 3, maxPaidAttempts: 0, maxTotalLatencyMs: 6000, allowPaid: false },
  fast: { maxProviderAttempts: 2, maxPaidAttempts: 1, maxTotalLatencyMs: 4000, allowPaid: true },
  balanced: { maxProviderAttempts: 6, maxPaidAttempts: 2, maxTotalLatencyMs: 12000, allowPaid: true },
  quality: { maxProviderAttempts: 10, maxPaidAttempts: 5, maxTotalLatencyMs: 20000, allowPaid: true },
};

export interface BudgetState {
  attempts: number;
  paidAttempts: number;
  elapsedMs: number;
  stopReason: string | null;
}

export class ResolutionBudget {
  private config: BudgetConfig;
  private state: BudgetState;
  private startedAt: number | null = null;
  private deadlineAt: number | null = null;
  private providerLatencyMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller = new AbortController();

  constructor(profile: BudgetProfile = "balanced") {
    this.config = BUDGET_PROFILES[profile];
    this.state = { attempts: 0, paidAttempts: 0, elapsedMs: 0, stopReason: null };
  }

  private now(): number {
    return new Date().getTime();
  }

  private start(): void {
    if (this.startedAt !== null) return;
    this.startedAt = this.now();
    this.deadlineAt = this.startedAt + this.config.maxTotalLatencyMs;
    const timer = setTimeout(() => {
      this.timer = null;
      if (this.state.stopReason === null) {
        this.state.stopReason = "max_total_latency_ms";
      }
      this.controller.abort(new Error("Resolution deadline exceeded"));
    }, this.config.maxTotalLatencyMs);
    if (typeof timer === "object" && timer !== null) {
      (timer as { unref?: () => void }).unref?.();
    }
    this.timer = timer;
  }

  private syncElapsed(): void {
    if (this.startedAt === null) return;
    this.state.elapsedMs = Math.max(0, this.now() - this.startedAt);
  }

  /** Global exhaustion only. Sets stopReason when the request must stop. */
  hasCapacity(): boolean {
    this.syncElapsed();
    if (this.startedAt !== null && this.state.elapsedMs >= this.config.maxTotalLatencyMs) {
      this.state.stopReason = "max_total_latency_ms";
      return false;
    }
    if (this.state.attempts >= this.config.maxProviderAttempts) {
      this.state.stopReason = "max_provider_attempts";
      return false;
    }
    return true;
  }

  /** Paid-specific check. Never sets global stopReason; callers skip. */
  canAffordPaid(): boolean {
    if (!this.config.allowPaid) return false;
    return this.state.paidAttempts < this.config.maxPaidAttempts;
  }

  canTry(isPaid: boolean): boolean {
    if (!this.hasCapacity()) return false;
    if (isPaid && !this.canAffordPaid()) return false;
    return true;
  }

  /**
   * Reserve one dispatch slot synchronously before provider work starts.
   * The slot is counted even if the provider later fails or times out.
   */
  reserve(isPaid: boolean): boolean {
    if (!this.hasCapacity()) return false;
    if (isPaid && !this.canAffordPaid()) return false;
    this.start();
    this.state.attempts++;
    if (isPaid) this.state.paidAttempts++;
    return true;
  }

  /** Record provider timing without changing the reserved attempt counts. */
  complete(latencyMs: number): void {
    this.providerLatencyMs += Math.max(0, latencyMs);
  }

  /** Reserve and complete in one call for callers that do not pre-reserve. */
  recordAttempt(isPaid: boolean, latencyMs: number): void {
    this.reserve(isPaid);
    this.complete(latencyMs);
  }

  /** Sum of provider-reported latencies, kept separate from wall time. */
  getProviderLatencyMs(): number {
    return this.providerLatencyMs;
  }

  /** AbortSignal that fires when the shared wall-clock deadline expires. */
  getSignal(): AbortSignal {
    return this.controller.signal;
  }

  /** Remaining wall-clock time before the shared deadline (ms). */
  remainingMs(): number {
    if (this.deadlineAt === null) return this.config.maxTotalLatencyMs;
    return Math.max(0, this.deadlineAt - this.now());
  }

  /** Stop the deadline timer once the request is complete. */
  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  getState(): Readonly<BudgetState> {
    this.syncElapsed();
    return this.state;
  }
}

const QUERY_CASCADE = ["scrim_search", "exa_mcp", "exa", "tavily", "serper", "mistral_websearch", "brave", "mojeek", "wikipedia", "duckduckgo"] as const;

const URL_DEFAULT = ["jina", "scrim", "firecrawl", "direct_fetch", "mistral_browser"];
const URL_JS_HEAVY = ["firecrawl", "scrim", "mistral_browser", "jina", "direct_fetch"];

const PAID_PROVIDERS = new Set(["exa", "serper", "brave", "mojeek", "tavily", "firecrawl", "mistral_websearch", "mistral_browser", "exa_mcp_mistral"]);

export function isPaidProvider(provider: string): boolean {
  return PAID_PROVIDERS.has(provider);
}

const PROVIDER_KEY_FIELD: Record<string, string> = {
  exa: "EXA_API_KEY",
  serper: "SERPER_API_KEY",
  brave: "BRAVE_API_KEY",
  mojeek: "MOJEEK_API_KEY",
  tavily: "TAVILY_API_KEY",
  firecrawl: "FIRECRAWL_API_KEY",
  mistral_websearch: "MISTRAL_API_KEY",
  mistral_browser: "MISTRAL_API_KEY",
  exa_mcp_mistral: "MISTRAL_API_KEY",
};

/** Mistral web search (LLM) is opt-in, so it stays out of default orders unless enabled. */
export function mistralLlmEnabled(): boolean {
  return process.env.DO_WDR_MISTRAL_ENABLED === "1";
}

/** Scrim-backed search is opt-in via DO_WDR_SCRIM_ENABLED=1. */
export function scrimEnabled(): boolean {
  return process.env.DO_WDR_SCRIM_ENABLED === "1";
}

export function providerRequiresKey(provider: string): boolean {
  return PROVIDER_KEY_FIELD[provider] !== undefined;
}

export function hasProviderKey(
  provider: string,
  keys?: Record<string, string | undefined>
): boolean {
  const field = PROVIDER_KEY_FIELD[provider];
  if (!field) return true;
  const value = keys?.[field];
  return typeof value === "string" && value.trim().length > 0;
}

export function planProviderOrder(opts: {
  isUrl: boolean;
  jsHeavy?: boolean;
  customOrder?: string[];
  skipProviders?: Set<string>;
  keys?: { MISTRAL_API_KEY?: string; mistral_api_key?: string };
}): string[] {
  let base: string[];
  if (opts.customOrder?.length) {
    base = [...opts.customOrder];
  } else if (opts.isUrl) {
    base = opts.jsHeavy ? [...URL_JS_HEAVY] : [...URL_DEFAULT];
  } else {
    base = [...QUERY_CASCADE];
    if (mistralLlmEnabled()) {
      // Opt-in LLM search: run it first but keep DuckDuckGo as a free fallback
      // when the paid provider is later skipped (free profile, quota, no key).
      const mistralIdx = base.indexOf("mistral_websearch");
      if (mistralIdx > -1 && opts.keys && (opts.keys.MISTRAL_API_KEY || opts.keys.mistral_api_key)) {
        const mistral = base.splice(mistralIdx, 1)[0];
        if (mistral) base.unshift(mistral);
      }
    } else {
      base = base.filter((p) => p !== "mistral_websearch");
    }
  }
  if (!scrimEnabled()) {
    base = base.filter((p) => p !== "scrim" && p !== "scrim_search");
  }
  if (opts.skipProviders?.size) {
    base = base.filter((p) => !opts.skipProviders!.has(p));
  }
  return base;
}

export function detectJsHeavy(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host.includes("notion.") || host.includes("confluence") || host.endsWith(".atlassian.net")) return true;
    return false;
  } catch {
    return false;
  }
}
