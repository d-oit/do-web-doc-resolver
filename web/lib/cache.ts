const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_MAX_SIZE = 1000;
// Keep one session below the global cap so it cannot evict everyone else.
const DEFAULT_MAX_PER_SESSION = Math.max(1, Math.floor(DEFAULT_MAX_SIZE / 10));

/**
 * Version for the resolution cache descriptor. Bump this when the descriptor
 * shape or the meaning of a field changes, so entries written by an older
 * build cannot satisfy a newer request.
 */
export const CACHE_DESCRIPTOR_VERSION = 1;

export type ResolutionMode = "url" | "query";

/**
 * One descriptor describes every request input that can change a resolution
 * result. Reads and writes must use the same descriptor.
 *
 * The descriptor deliberately excludes caller-supplied credentials: requests
 * that carry keys bypass the shared cache instead of partitioning it by a
 * secret. The cache key is a SHA-256 hash of the versioned JSON, so even the
 * session id and input are not stored as plain text in the key.
 */
export interface ResolutionCacheDescriptor {
  version: number;
  sessionId: string;
  input: string;
  mode: ResolutionMode;
  providers: string[];
  profile: string;
  deepResearch: boolean;
  maxChars: number;
}

function canonicalDescriptor(
  descriptor: ResolutionCacheDescriptor
): ResolutionCacheDescriptor {
  return {
    version: descriptor.version,
    sessionId: descriptor.sessionId,
    input: descriptor.input,
    mode: descriptor.mode,
    providers: [...descriptor.providers],
    profile: descriptor.profile,
    deepResearch: descriptor.deepResearch,
    maxChars: descriptor.maxChars,
  };
}

export function createResolutionDescriptor(
  descriptor: Omit<ResolutionCacheDescriptor, "version">
): ResolutionCacheDescriptor {
  return canonicalDescriptor({ ...descriptor, version: CACHE_DESCRIPTOR_VERSION });
}

interface CacheEntry {
  result: unknown;
  expiresAt: number;
  /** Verified session that owns this entry; absent for legacy generic keys. */
  sessionId?: string;
}

interface CacheStats {
  hits: number;
  misses: number;
  entries: number;
  hitRate: number;
  maxSize: number;
}

interface CacheConfig {
  maxSize: number;
  maxPerSession: number;
  defaultTtlMs: number;
}

let store = new Map<string, CacheEntry>();
let accessOrder: string[] = []; // Track access order for LRU eviction
let hits = 0;
let misses = 0;
let config: CacheConfig = {
  maxSize: DEFAULT_MAX_SIZE,
  maxPerSession: DEFAULT_MAX_PER_SESSION,
  defaultTtlMs: DEFAULT_TTL_MS,
};

async function makeKey(payload: string): Promise<string> {
  const data = new TextEncoder().encode(payload);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function makeDescriptorKey(descriptor: ResolutionCacheDescriptor): Promise<string> {
  return makeKey(JSON.stringify(canonicalDescriptor(descriptor)));
}

async function makeLegacyKey(input: string, source: string): Promise<string> {
  return makeKey(`${input}::${source}`);
}

function removeKey(key: string): void {
  store.delete(key);
  accessOrder = accessOrder.filter((k) => k !== key);
}

function evictExpired(): void {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) {
      removeKey(key);
    }
  }
}

function evictLRU(count: number): void {
  // Remove oldest entries (front of accessOrder)
  const toRemove = accessOrder.slice(0, count);
  for (const key of toRemove) {
    store.delete(key);
  }
  accessOrder = accessOrder.slice(count);
}

function touchKey(key: string): void {
  // Move key to end (most recently used)
  accessOrder = accessOrder.filter((k) => k !== key);
  accessOrder.push(key);
}

function sessionEntryLimit(): number {
  const limit = Math.floor(config.maxPerSession);
  return Number.isFinite(limit) && limit > 0 ? limit : 1;
}

function countSessionEntries(sessionId: string): number {
  let count = 0;
  for (const entry of store.values()) {
    if (entry.sessionId === sessionId) count++;
  }
  return count;
}

function evictOldestSessionEntry(sessionId: string): boolean {
  for (const key of accessOrder) {
    const entry = store.get(key);
    if (entry?.sessionId === sessionId) {
      removeKey(key);
      return true;
    }
  }
  return false;
}

function enforceSessionCap(sessionId: string): void {
  const limit = sessionEntryLimit();
  let count = countSessionEntries(sessionId);
  while (count >= limit && evictOldestSessionEntry(sessionId)) {
    count--;
  }
}

function readKey(key: string): unknown | null {
  const entry = store.get(key);
  if (!entry) {
    misses++;
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    removeKey(key);
    misses++;
    return null;
  }
  hits++;
  touchKey(key);
  return entry.result;
}

function writeKey(key: string, result: unknown, ttlMs: number, sessionId?: string): void {
  evictExpired();

  // A session at its cap evicts its own oldest entry before the global LRU.
  if (sessionId !== undefined && !store.has(key)) {
    enforceSessionCap(sessionId);
  }

  // Check if we need to evict
  if (store.size >= config.maxSize && !store.has(key)) {
    // Evict 10% of entries
    const evictCount = Math.max(1, Math.floor(config.maxSize * 0.1));
    evictLRU(evictCount);
  }

  store.set(key, {
    result,
    expiresAt: Date.now() + ttlMs,
    ...(sessionId !== undefined ? { sessionId } : {}),
  });
  touchKey(key);
}

export function configure(newConfig: Partial<CacheConfig>): void {
  config = { ...config, ...newConfig };
}

/**
 * Read a cached value.
 *
 * Pass a resolution descriptor for request-scoped entries, or the legacy
 * `(input, source)` pair for generic entries. Both forms share the same LRU
 * store and statistics.
 */
export async function get(
  descriptorOrInput: ResolutionCacheDescriptor | string,
  source?: string
): Promise<unknown | null> {
  const key =
    typeof descriptorOrInput === "string"
      ? await makeLegacyKey(descriptorOrInput, source ?? "")
      : await makeDescriptorKey(descriptorOrInput);
  return readKey(key);
}

/**
 * Store a cached value.
 *
 * Pass a resolution descriptor for request-scoped entries, or the legacy
 * `(input, source, result)` form for generic entries.
 */
export async function set(
  descriptorOrInput: ResolutionCacheDescriptor | string,
  sourceOrResult: unknown,
  resultOrTtl?: unknown,
  ttlMs?: number
): Promise<void> {
  let key: string;
  let result: unknown;
  let ttl: number;
  let sessionId: string | undefined;

  if (typeof descriptorOrInput === "string") {
    key = await makeLegacyKey(
      descriptorOrInput,
      typeof sourceOrResult === "string" ? sourceOrResult : ""
    );
    result = resultOrTtl;
    ttl = ttlMs ?? config.defaultTtlMs;
  } else {
    key = await makeDescriptorKey(descriptorOrInput);
    result = sourceOrResult;
    ttl = typeof resultOrTtl === "number" ? resultOrTtl : config.defaultTtlMs;
    sessionId = descriptorOrInput.sessionId;
  }

  writeKey(key, result, ttl, sessionId);
}

export function clear(): void {
  store = new Map();
  accessOrder = [];
  hits = 0;
  misses = 0;
}

/**
 * Remove only the cached resolutions owned by one verified session.
 * Generic legacy entries have no session owner and are left untouched.
 * Returns the number of removed entries.
 */
export function clearSession(sessionId: string): number {
  if (!sessionId) return 0;

  let removed = 0;
  for (const [key, entry] of store) {
    if (entry.sessionId === sessionId) {
      store.delete(key);
      removed++;
    }
  }
  if (removed > 0) {
    accessOrder = accessOrder.filter((key) => store.has(key));
  }
  return removed;
}

export function stats(): CacheStats {
  evictExpired();
  const total = hits + misses;
  return {
    hits,
    misses,
    entries: store.size,
    hitRate: total > 0 ? hits / total : 0,
    maxSize: config.maxSize,
  };
}

export function size(): number {
  return store.size;
}
