/**
 * Pure helper functions exposed to SDUI descriptors through `$call`.
 */

export function toBool(value: unknown): boolean {
  return Boolean(value);
}

export function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function hasItems(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

export function formatSeconds(value: unknown): string {
  const ms = typeof value === "number" ? value : 0;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatChars(value: unknown): string {
  const count = typeof value === "number" ? value : Number(value ?? 0);
  return `${count.toLocaleString()} chars`;
}

export function formatShortDate(value: unknown): string {
  if (typeof value !== "number" && typeof value !== "string") return "";
  return new Date(value).toLocaleDateString();
}

export function qualityClass(value: unknown): string {
  const score = typeof value === "number" ? value : 0;
  if (score >= 70) return "text-accent";
  if (score >= 40) return "text-[#ffaa00]";
  return "text-error";
}

export function providerLabelOf(
  providers: Array<{ id: string; label: string }>,
  provider: unknown
): string {
  if (provider === "exa_mcp_mistral") return "Exa MCP + Mistral";
  const normalized = provider === "mistral_websearch" ? "mistral" : provider;
  const fallback = provider === null || provider === undefined ? "" : String(provider);
  return providers.find((item) => item.id === normalized)?.label ?? fallback;
}

export function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined;
}

export function formatMs(value: unknown): string {
  return `${String(value)}ms`;
}
