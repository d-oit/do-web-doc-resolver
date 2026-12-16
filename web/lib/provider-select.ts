import { scoreContent, type QualityScore } from "@/lib/quality";
import { sanitizeSourceLinks, type SourceLink } from "@/lib/results";

/** Minimum sample size for quality scoring, independent of display truncation. */
export const ASSESSMENT_MAX_CHARS = 8000;

export const FALLBACK_NOTICE =
  "> **Low-quality fallback:** No eligible provider returned content that passed quality checks.\n\n";

export interface ProviderCandidate {
  content: string;
  provider: string;
  quality: QualityScore;
  fallback: boolean;
  sources?: SourceLink[];
}

/** Ask providers for at least the assessment sample, even with a small display limit. */
export function assessmentLimit(maxChars: number): number {
  return Math.max(maxChars, ASSESSMENT_MAX_CHARS);
}

/** Score a candidate before it can stop a cascade. Query relevance applies only in query mode. */
export function scoreCandidate(content: string, query?: string): QualityScore {
  return scoreContent(content, undefined, query);
}

export function createCandidate(
  content: string,
  provider: string,
  query?: string,
  sources?: SourceLink[]
): ProviderCandidate {
  const normalizedSources = sanitizeSourceLinks(sources, provider);
  return {
    content,
    provider,
    quality: scoreCandidate(content, query),
    fallback: false,
    ...(normalizedSources.length > 0 ? { sources: normalizedSources } : {}),
  };
}

export function pickBetterRejected(
  current: ProviderCandidate | null,
  next: ProviderCandidate
): ProviderCandidate {
  if (!current) return next;
  if (next.quality.score > current.quality.score) return next;
  if (
    next.quality.score === current.quality.score &&
    next.content.length > current.content.length
  ) {
    return next;
  }
  return current;
}

/** Mark a rejected sample as a visible fallback; it must never be cached as an ordinary result. */
export function fallbackCandidate(best: ProviderCandidate): ProviderCandidate {
  return {
    ...best,
    content: `${FALLBACK_NOTICE}${best.content}`,
    fallback: true,
  };
}
