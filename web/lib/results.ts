// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Result and source helpers are not Qwik $() scopes.
export interface ProviderResult {
  id: string;
  title: string;
  url?: string;
  normalizedUrl?: string;
  author?: string;
  published?: string;
  snippet: string;
  raw: string;
}

export interface SourceLink {
  title: string;
  url: string;
  provider: string;
}

export interface ProviderOutput {
  markdown: string;
  sources?: SourceLink[];
}

export function isSafeExternalUrl(value: string): boolean {
  if (!value) return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const SPLIT_REGEX = /\n-{3,}\n+/g;
const PLACEHOLDER_VALUES = new Set(["n/a", "na", "unknown", "none", "-", "–", ""]);

const sanitizeMeta = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  return PLACEHOLDER_VALUES.has(trimmed.toLowerCase()) ? undefined : trimmed || undefined;
};

const extractFirstUrlCandidate = (input: string): string | undefined => {
  const urlMatch = input.match(/https?:\/\/[^)\s]+/u);
  if (urlMatch) return urlMatch[0];
  const trimmed = input.trim();
  return trimmed.startsWith("http") ? trimmed : undefined;
};

const canonicalizeUrl = (raw?: string): string | undefined => {
  if (!raw) return undefined;
  const candidate = extractFirstUrlCandidate(raw)?.trim();
  if (!candidate) return undefined;
  const normalizedCandidate = candidate.replace(/https?:\/([^/])/g, (match) => match.replace(/:\//, "://"));
  try {
    const url = new URL(normalizedCandidate);
    if (url.hostname === "nextjs.org") {
      url.pathname = url.pathname.replace("/docs/llm-digest", "/docs");
    }
    url.hash = "";
    const normalized = url.toString();
    return isSafeExternalUrl(normalized) ? normalized : undefined;
  } catch {
    return isSafeExternalUrl(normalizedCandidate) ? normalizedCandidate : undefined;
  }
};

const normalizeSnippet = (lines: string[]): string => {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
};

interface ParsedBlockMeta {
  title?: string;
  url?: string;
  author?: string;
  published?: string;
  snippetLines: string[];
  hasHighlights: boolean;
}

const parseFieldLine = (line: string, lower: string): Record<string, string | undefined> | null => {
  if (lower.startsWith("title:")) return { title: line.split(/title:/iu)[1]?.trim() };
  if (lower.startsWith("url:")) return { url: line.split(/url:/iu)[1]?.trim() };
  if (lower.startsWith("author:")) return { author: sanitizeMeta(line.split(/author:/iu)[1]) };
  if (lower.startsWith("published:")) return { published: sanitizeMeta(line.split(/published:/iu)[1]) };
  return null;
};

const processHighlightsLine = (line: string, meta: ParsedBlockMeta): boolean => {
  const lower = line.toLowerCase();
  if (!lower.startsWith("highlights:")) return false;

  meta.hasHighlights = true;
  const content = line.split(/highlights:/iu)[1]?.trim();
  if (content) meta.snippetLines.push(content);
  return true;
};

const parseBlockMetadata = (lines: string[]): ParsedBlockMeta => {
  const meta: ParsedBlockMeta = { snippetLines: [], hasHighlights: false };
  let inHighlights = false;

  for (const line of lines) {
    const lower = line.toLowerCase();

    if (!inHighlights && processHighlightsLine(line, meta)) {
      inHighlights = true;
    } else if (inHighlights) {
      meta.snippetLines.push(line);
    } else {
      const field = parseFieldLine(line, lower);
      if (field) Object.assign(meta, field);
    }
  }

  return meta;
};

const buildResultId = (index: number, title?: string, url?: string): string => {
  const base = title || url || Math.random().toString(36).slice(2);
  return `${index}-${base}`;
};

const withOptionalProps = (
  result: ProviderResult,
  meta: ParsedBlockMeta,
  normalizedUrl: string | undefined,
): ProviderResult => {
  const { url, author, published } = meta;
  if (url !== undefined && isSafeExternalUrl(url)) result.url = url;
  if (normalizedUrl !== undefined) result.normalizedUrl = normalizedUrl;
  if (author !== undefined) result.author = author;
  if (published !== undefined) result.published = published;
  return result;
};

const buildProviderResult = (
  meta: ParsedBlockMeta,
  index: number,
  block: string,
  snippetSource: string[],
): ProviderResult | null => {
  const snippet = normalizeSnippet(snippetSource);
  if (!meta.title && !snippet) return null;

  const normalizedUrl = canonicalizeUrl(meta.url);
  const result: ProviderResult = {
    id: buildResultId(index, meta.title, meta.url),
    title: meta.title || "Untitled Result",
    snippet: snippet || block.trim(),
    raw: block.trim(),
  };

  return withOptionalProps(result, meta, normalizedUrl);
};

const parseBlock = (block: string, index: number): ProviderResult | null => {
  const lines = block.trim().split(/\n+/);
  if (lines.length === 0) return null;
  const meta = parseBlockMetadata(lines);
  const snippetSource = meta.hasHighlights ? meta.snippetLines : lines.slice(1);
  return buildProviderResult(meta, index, block, snippetSource);
};

export const dedupeResults = (results: ProviderResult[]): ProviderResult[] => {
  const seen = new Map<string, ProviderResult>();
  for (const result of results) {
    const key = (result.normalizedUrl || result.title || result.raw).toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, result);
    }
  }
  return Array.from(seen.values());
};

export const parseProviderResults = (markdown: string): ProviderResult[] => {
  if (!markdown) return [];
  const blocks = markdown.split(SPLIT_REGEX).map((block) => block.trim()).filter(Boolean);
  const parsed: ProviderResult[] = [];
  blocks.forEach((block, index) => {
    const result = parseBlock(block, index);
    if (result) parsed.push(result);
  });
  return dedupeResults(parsed);
};

export const extractNormalizedUrls = (results: ProviderResult[]): string[] => {
  return Array.from(new Set(results.map((r) => r.normalizedUrl).filter(Boolean))) as string[];
};

const MAX_SOURCE_LINKS = 50;
const MAX_SOURCE_TITLE = 200;
const UNKNOWN_PROVIDER = "unknown";

const cleanText = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
};

export const normalizeSourceUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/[.,;:!?]+$/u, "");
  if (!trimmed || !isSafeExternalUrl(trimmed)) return undefined;
  return trimmed;
};

const titleFromUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, "") || url;
  } catch {
    return url;
  }
};

const sourceTitle = (title: unknown, url: string): string => {
  const cleaned = cleanText(title, MAX_SOURCE_TITLE);
  if (!cleaned) return titleFromUrl(url);
  return cleaned;
};

const providerName = (provider: unknown, fallback?: string): string => {
  return cleanText(provider, 120) || cleanText(fallback, 120) || UNKNOWN_PROVIDER;
};

export const sanitizeSourceLinks = (value: unknown, fallbackProvider?: string): SourceLink[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const links: SourceLink[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const url = normalizeSourceUrl(record.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({
      title: sourceTitle(record.title, url),
      url,
      provider: providerName(record.provider, fallbackProvider),
    });
    if (links.length >= MAX_SOURCE_LINKS) break;
  }
  return links;
};

interface MarkdownLinkMatch {
  label: string;
  url: string;
  start: number;
  end: number;
}

const findMarkdownLinks = (line: string): MarkdownLinkMatch[] => {
  const matches: MarkdownLinkMatch[] = [];
  let searchFrom = 0;
  while (searchFrom < line.length) {
    const open = line.indexOf("[", searchFrom);
    if (open === -1) break;
    const labelEnd = line.indexOf("]", open + 1);
    if (labelEnd === -1) break;
    if (line.charAt(labelEnd + 1) !== "(") {
      searchFrom = open + 1;
      continue;
    }
    let cursor = labelEnd + 2;
    let depth = 1;
    while (cursor < line.length && depth > 0) {
      const char = line.charAt(cursor);
      if (/\s/.test(char)) break;
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) {
      searchFrom = open + 1;
      continue;
    }
    const url = line.slice(labelEnd + 2, cursor - 1);
    if (url) {
      matches.push({
        label: line.slice(open + 1, labelEnd),
        url,
        start: open,
        end: cursor,
      });
    }
    searchFrom = cursor;
  }
  return matches;
};

const stripMatchedLinks = (line: string, matches: MarkdownLinkMatch[]): string => {
  if (matches.length === 0) return line;
  let result = "";
  let cursor = 0;
  for (const match of matches) {
    result += `${line.slice(cursor, match.start)} `;
    cursor = match.end;
  }
  return result + line.slice(cursor);
};

const trimBareUrl = (raw: string): string => {
  let url = raw.replace(/[.,;:!?]+$/u, "");
  while (url.endsWith(")")) {
    const opens = (url.match(/\(/g) || []).length;
    const closes = (url.match(/\)/g) || []).length;
    if (opens >= closes) break;
    url = url.slice(0, -1).replace(/[.,;:!?]+$/u, "");
  }
  return url;
};

const extractMarkdownLinks = (
  line: string,
  currentProvider: string,
  currentTitle: string | undefined
): SourceLink[] => {
  const links: SourceLink[] = [];
  const add = (title: unknown, rawUrl: string) => {
    const url = normalizeSourceUrl(rawUrl);
    if (!url) return;
    links.push({
      title: sourceTitle(title, url),
      url,
      provider: currentProvider,
    });
  };

  const matches = findMarkdownLinks(line);
  for (const match of matches) {
    const label = match.label.trim();
    const title = label && !isSafeExternalUrl(label) ? label : currentTitle;
    add(title, match.url);
  }

  const withoutLinks = stripMatchedLinks(line, matches);
  for (const match of withoutLinks.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    add(currentTitle, trimBareUrl(match[0]));
  }
  return links;
};

export const extractSourcesFromMarkdown = (markdown: string, fallbackProvider?: string): SourceLink[] => {
  if (!markdown) return [];
  const raw: SourceLink[] = [];
  let currentProvider = providerName(undefined, fallbackProvider);
  let currentTitle: string | undefined;

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    const section = line.match(/^##\s+Results from\s+(.+?)\s*$/i);
    if (section) {
      currentProvider = providerName(section[1], fallbackProvider);
      currentTitle = undefined;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) {
      currentTitle = heading[1]?.replace(/[#*`_]/g, "").trim() || undefined;
      continue;
    }
    const titleLine = line.match(/^Title:\s*(.+?)\s*$/i);
    if (titleLine) {
      currentTitle = titleLine[1]?.trim() || currentTitle;
      continue;
    }
    raw.push(...extractMarkdownLinks(line, currentProvider, currentTitle));
  }
  return sanitizeSourceLinks(raw, fallbackProvider);
};

export const resolveSources = (
  structured: unknown,
  markdown: string,
  fallbackProvider?: string
): SourceLink[] => {
  const links = sanitizeSourceLinks(structured, fallbackProvider);
  if (links.length > 0) return links;
  return extractSourcesFromMarkdown(markdown, fallbackProvider);
};

export const sourceFromUrl = (url: string, provider: string, markdown?: string): SourceLink | null => {
  const normalized = normalizeSourceUrl(url);
  if (!normalized) return null;
  const heading = markdown?.match(/^#{1,3}\s+(.+?)\s*$/m)?.[1]?.replace(/[#*`_]/g, "").trim();
  return {
    title: sourceTitle(heading, normalized),
    url: normalized,
    provider: providerName(provider),
  };
};

export const ensureUrlSource = (
  sources: SourceLink[] | undefined,
  url: string,
  provider: string,
  markdown: string
): SourceLink[] => {
  const origin = sourceFromUrl(url, provider, markdown);
  return sanitizeSourceLinks([...(origin ? [origin] : []), ...(sources ?? [])], provider);
};

export const formatMarkdownWithSources = (markdown: string, sources: unknown, fallbackProvider?: string): string => {
  const links = sanitizeSourceLinks(sources, fallbackProvider);
  if (links.length === 0) return markdown;
  const lines = links.map((source) => {
    const title = source.title
      .replace(/\\/g, "\\\\")
      .replace(/[\[\]]/g, "\\$&")
      .replace(/\s+/g, " ");
    return `- [${title}](${source.url}) — ${source.provider}`;
  });
  const body = markdown.replace(/\s+$/u, "");
  const heading = body ? `${body}\n\n## Sources\n\n` : "## Sources\n\n";
  return `${heading}${lines.join("\n")}`;
};

export const normalizeProviderOutput = (value: unknown, provider: string): ProviderOutput | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    return value.length > 0 ? { markdown: value } : null;
  }
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.markdown !== "string" || record.markdown.length === 0) return null;
  const sources = sanitizeSourceLinks(record.sources, provider);
  return sources.length > 0
    ? { markdown: record.markdown, sources }
    : { markdown: record.markdown };
};
