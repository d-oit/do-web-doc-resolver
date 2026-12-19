// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Resolver route helpers are not Qwik $() scopes.
import { NextRequest, NextResponse } from "next/server";
import { ResolutionBudget, planProviderOrder, detectJsHeavy } from "@/lib/routing";
import type { QualityScore } from "@/lib/quality";
import type { ProviderCandidate } from "@/lib/provider-select";

import * as cache from "@/lib/cache";
import { save as saveRecord } from "@/lib/records";
import { Logger } from "@/lib/log";
import { isUrl, type ProviderKeys } from "@/lib/resolvers/index";
import { truncateChars } from "@/lib/text-limit";
import {
  withEnvKeys,
  normalizeQueryProviders,
  resolveUrl,
  resolveQuery,
  runProvidersParallel,
  runProvidersSequential,
  type CascadeObserver,
} from "@/lib/provider-runner";
import { validateResolveRequest, validateUrlForFetchAsync } from "@/lib/validation";
import { enforceRateLimit, getClientIdentifier } from "@/lib/rate-limit";
import { BodyTooLargeError, readJsonWithLimit } from "@/lib/body-limit";
import { applySessionCookie, resolveSession, type SessionResolution } from "@/lib/session";
import type { ResolveStreamEvent } from "@/lib/stream-events";
import { resolveSources, type SourceLink } from "@/lib/results";

// Allow up to 60 seconds for resolver operations
export const maxDuration = 60;

const DEFAULT_MAX_CHARS = parseInt(process.env.WEB_RESOLVER_MAX_CHARS || "8000");
const NDJSON_CONTENT_TYPE = "application/x-ndjson; charset=utf-8";

interface CachedResolution {
  markdown: string;
  provider: string;
  quality: QualityScore;
  sources?: SourceLink[];
}

function isCachedResolution(value: unknown): value is CachedResolution {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.markdown === "string" &&
    typeof record.provider === "string" &&
    !!record.quality &&
    typeof record.quality === "object"
  );
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function extractUserKeys(body: unknown): ProviderKeys {
  const bodyRecord = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const keys: ProviderKeys = {};

  const serper = readString(bodyRecord.serper_api_key);
  if (serper) keys.SERPER_API_KEY = serper;
  const brave = readString(bodyRecord.brave_api_key);
  if (brave) keys.BRAVE_API_KEY = brave;
  const mojeek = readString(bodyRecord.mojeek_api_key);
  if (mojeek) keys.MOJEEK_API_KEY = mojeek;
  const tavily = readString(bodyRecord.tavily_api_key);
  if (tavily) keys.TAVILY_API_KEY = tavily;
  const exa = readString(bodyRecord.exa_api_key);
  if (exa) keys.EXA_API_KEY = exa;
  const firecrawl = readString(bodyRecord.firecrawl_api_key);
  if (firecrawl) keys.FIRECRAWL_API_KEY = firecrawl;
  const mistral = readString(bodyRecord.mistral_api_key);
  if (mistral) keys.MISTRAL_API_KEY = mistral;

  return keys;
}

function hasCallerSuppliedKeys(keys: ProviderKeys): boolean {
  return Object.values(keys).some((value) => typeof value === "string" && value.length > 0);
}

function retryAfterSeconds(resetAt: number): string {
  return String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)));
}

function acceptsNdjson(request: NextRequest): boolean {
  return (request.headers.get("accept") || "").includes("application/x-ndjson");
}

function ndjsonResponse(stream: ReadableStream<Uint8Array>, session: SessionResolution): NextResponse {
  const response = new NextResponse(stream, {
    headers: {
      "Content-Type": NDJSON_CONTENT_TYPE,
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
  return applySessionCookie(response, session);
}

function singleEventStream(event: ResolveStreamEvent): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      controller.close();
    },
  });
}

interface ResolvePayload {
  markdown: string;
  provider: string;
  quality: QualityScore;
  sources: SourceLink[];
  budget: ReturnType<ResolutionBudget["getState"]>;
  cache_hit: boolean;
  fallback: boolean;
}

export async function POST(request: NextRequest) {
  const log = new Logger();
  const session = resolveSession(request);
  try {
    let body: unknown;
    try {
      body = await readJsonWithLimit(request);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return NextResponse.json(
          { error: `Request body exceeds ${error.limit} bytes` },
          { status: 413 }
        );
      }
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const validation = validateResolveRequest(body);
    if (!validation.success || !validation.data) {
      return NextResponse.json({ error: validation.error || "Invalid request" }, { status: 400 });
    }

    const data = validation.data;

    // Authoritative cost enforcement at the public route handler: the edge
    // proxy gate is a cheap pre-filter, not the security boundary. This uses
    // its own counter (resolve_route) plus a stricter budget for deep
    // research and a shared global provider ceiling.
    const identifier = getClientIdentifier(request);
    try {
      const clientLimit = await enforceRateLimit(
        identifier,
        data.deepResearch ? "resolve_deep" : "resolve_route"
      );
      if (!clientLimit.allowed) {
        return NextResponse.json(
          { error: "Rate limit exceeded. Try again later." },
          { status: 429, headers: { "Retry-After": retryAfterSeconds(clientLimit.resetAt) } }
        );
      }
      const globalLimit = await enforceRateLimit(identifier, "global_provider");
      if (!globalLimit.allowed) {
        return NextResponse.json(
          { error: "Provider capacity reached. Try again later." },
          { status: 429, headers: { "Retry-After": retryAfterSeconds(globalLimit.resetAt) } }
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Rate limit backend unavailable" },
        { status: 503, headers: { "Retry-After": "30" } }
      );
    }

    const rawInput = (data.query || data.url || "").trim();
    if (!rawInput) {
      return NextResponse.json({ error: "No query or URL provided" }, { status: 400 });
    }

    const maxChars = data.maxChars || DEFAULT_MAX_CHARS;
    const profile = data.profile || "balanced";
    const skipCache = data.skipCache || false;
    const deepResearch = data.deepResearch || false;
    const providers = data.providers || [];
    const streamRequested = data.stream === true || acceptsNdjson(request);

    const urlMode = isUrl(rawInput);
    const source = urlMode ? "url" : "query";

    // SSRF protection: validate URL before fetching
    if (urlMode) {
      const urlCheck = await validateUrlForFetchAsync(rawInput);
      if (!urlCheck.valid) {
        return NextResponse.json({ error: urlCheck.error || "URL not allowed" }, { status: 400 });
      }
    }

    // Extract caller keys before the cache lookup: a request that carries
    // credentials must never read or write the shared cache. The keys are
    // never part of the descriptor, so they cannot leak into keys or logs.
    const userKeys = extractUserKeys(body);
    const effectiveKeys = withEnvKeys(userKeys);
    const callerSuppliedKeys = hasCallerSuppliedKeys(userKeys);

    // Resolve the effective provider order once. The cache descriptor and the
    // execution path must use the same order, or a hit could return content
    // from a provider the caller did not request.
    //
    // The budget belongs to this request, not to the cached result. A hit
    // therefore reports zero new attempts instead of replaying the original
    // execution counters. It is created before normalization because whether
    // paid providers are affordable decides which of them survive.
    const budget = new ResolutionBudget(profile);
    const normalizedProviders = urlMode
      ? []
      : normalizeQueryProviders(providers, effectiveKeys, budget.canAffordPaid());
    if (!urlMode && providers.length > 0 && normalizedProviders.length === 0) {
      return NextResponse.json(
        { error: "No eligible query providers selected" },
        { status: 400 }
      );
    }
    const providerOrder = urlMode
      ? planProviderOrder({ isUrl: true, jsHeavy: detectJsHeavy(rawInput) })
      : normalizedProviders.length > 0
        ? normalizedProviders
        : planProviderOrder({ isUrl: false, keys: effectiveKeys });

    const descriptor = cache.createResolutionDescriptor({
      sessionId: session.sessionId,
      input: rawInput,
      mode: source,
      providers: providerOrder,
      profile,
      deepResearch,
      maxChars,
    });

    // skipCache means "refresh": bypass the read, still write the fresh
    // result. Caller-supplied credentials bypass both directions because no
    // explicit isolation option exists.
    const cacheReadEnabled = !callerSuppliedKeys && !skipCache;
    const cacheWriteEnabled = !callerSuppliedKeys;

    if (cacheReadEnabled) {
      const cached = await cache.get(descriptor);
      if (isCachedResolution(cached)) {
        const markdown = truncateChars(cached.markdown, maxChars);
        const payload: ResolvePayload = {
          markdown,
          provider: cached.provider,
          quality: cached.quality,
          sources: resolveSources(cached.sources, markdown, cached.provider),
          budget: budget.getState(),
          cache_hit: true,
          fallback: false,
        };
        if (streamRequested) {
          return ndjsonResponse(singleEventStream({ event: "final", ...payload }), session);
        }
        return applySessionCookie(NextResponse.json(payload), session);
      }
    }

    const finalize = async (candidate: ProviderCandidate): Promise<ResolvePayload> => {
      // Enforce the requested output limit for every mode, including parallel
      // fan-out where each provider already truncated but the combined result
      // can exceed the limit. Quality was assessed on the larger sample before
      // this display truncation, so a small output budget does not cause retries.
      const finalMarkdown = truncateChars(candidate.content, maxChars);
      const quality = candidate.quality;
      const provider = candidate.provider;
      const sources = resolveSources(candidate.sources, finalMarkdown, provider);

      // Store provenance only. Budget counters describe this execution, not the
      // cached result, so they must not be replayed on a later hit. A marked
      // low-quality fallback is never written as an ordinary cache entry.
      if (cacheWriteEnabled && !candidate.fallback) {
        await cache.set(descriptor, { markdown: finalMarkdown, provider, quality, sources });
      }

      // Auto-save as a record in the caller's session partition
      saveRecord(session.sessionId, {
        query: rawInput,
        url: urlMode ? rawInput : null,
        content: finalMarkdown,
        source: provider,
        score: quality.score,
        sources,
      });

      return {
        markdown: finalMarkdown,
        provider,
        quality,
        sources,
        budget: budget.getState(),
        cache_hit: false,
        fallback: candidate.fallback,
      };
    };

    const executeCascade = async (observer?: CascadeObserver): Promise<ProviderCandidate> => {
      try {
        if (urlMode) {
          const candidate = await resolveUrl(
            rawInput,
            effectiveKeys,
            maxChars,
            budget,
            log,
            providerOrder,
            observer
          );
          return candidate;
        }
        if (normalizedProviders.length === 0) {
          const candidate = await resolveQuery(
            rawInput,
            effectiveKeys,
            maxChars,
            budget,
            log,
            providerOrder,
            observer
          );
          return candidate;
        }
        if (deepResearch) {
          const candidate = await runProvidersParallel(
            rawInput,
            effectiveKeys,
            providerOrder,
            maxChars,
            budget,
            log,
            observer
          );
          return candidate;
        }
        const candidate = await runProvidersSequential(
          rawInput,
          effectiveKeys,
          providerOrder,
          maxChars,
          budget,
          log,
          observer
        );
        return candidate;
      } finally {
        budget.dispose();
      }
    };

    if (streamRequested) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (event: ResolveStreamEvent) => {
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            } catch {
              // Client disconnected; the stream is already closed.
            }
          };
          const observer: CascadeObserver = {
            onProviderStart: (provider, paid) => emit({ event: "provider_start", provider, paid }),
            onProviderResult: (provider, ok, latencyMs, paid) =>
              emit({ event: "provider_result", provider, ok, latencyMs, paid }),
            onContent: (provider, content) => emit({ event: "content", provider, markdown: content }),
          };
          try {
            const candidate = await executeCascade(observer);
            const payload = await finalize(candidate);
            emit({ event: "final", ...payload });
          } catch (err) {
            const message = err instanceof Error ? err.message : "Internal error";
            log.error("resolve failed", undefined, { error: message });
            emit({ event: "error", error: message });
          } finally {
            controller.close();
          }
        },
      });
      return ndjsonResponse(stream, session);
    }

    const candidate = await executeCascade();
    const payload = await finalize(candidate);
    return applySessionCookie(NextResponse.json(payload), session);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Internal error";
    log.error("resolve failed", undefined, { error: message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
