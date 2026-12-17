import type { SourceLink } from "./results";

export interface StoredRecord {
  id: string;
  query: string;
  url: string | null;
  content: string;
  source: string;
  score: number;
  timestamp: number;
  sources?: SourceLink[];
}

interface RecordsConfig {
  maxEntries: number;
  ttlMs: number;
}

/**
 * Per-session partition: every store operation is scoped to the verified
 * session id from lib/session, so one principal can never read, search or
 * delete another principal's records.
 */
interface SessionStore {
  records: Map<string, StoredRecord>;
  order: string[]; // Track insertion order for FIFO eviction
}

const stores = new Map<string, SessionStore>();

const DEFAULT_MAX_ENTRIES = parseInt(process.env.RECORDS_MAX_SIZE || "100", 10);
const DEFAULT_TTL_DAYS = parseInt(process.env.RECORDS_TTL_DAYS || "30", 10);
const DEFAULT_TTL_MS = DEFAULT_TTL_DAYS * 24 * 60 * 60 * 1000;

let config: RecordsConfig = {
  maxEntries: DEFAULT_MAX_ENTRIES,
  ttlMs: DEFAULT_TTL_MS,
};

function getStore(sessionId: string): SessionStore {
  let store = stores.get(sessionId);
  if (!store) {
    store = { records: new Map(), order: [] };
    stores.set(sessionId, store);
  }
  return store;
}

/**
 * Read-only lookup: never creates a store, so anonymous read, search and
 * clear calls cannot grow the process-global `stores` map.
 */
function peekStore(sessionId: string): SessionStore {
  return stores.get(sessionId) ?? { records: new Map(), order: [] };
}

/**
 * Check if a record has expired based on TTL
 */
function isExpired(record: StoredRecord): boolean {
  const age = Date.now() - record.timestamp;
  return age > config.ttlMs;
}

/**
 * Clean up expired records from a session's store
 */
function cleanupExpired(session: SessionStore): void {
  const now = Date.now();
  const expiredIds: string[] = [];

  for (const [id, record] of session.records.entries()) {
    if (now - record.timestamp > config.ttlMs) {
      expiredIds.push(id);
    }
  }

  for (const id of expiredIds) {
    session.records.delete(id);
    const idx = session.order.indexOf(id);
    if (idx > -1) session.order.splice(idx, 1);
  }
}

function evictOldest(session: SessionStore, count: number): void {
  const toRemove = session.order.slice(0, count);
  for (const id of toRemove) {
    session.records.delete(id);
  }
  session.order.splice(0, count);
}

export function configure(newConfig: Partial<RecordsConfig>): void {
  config = { ...config, ...newConfig };
}

export function save(
  sessionId: string,
  record: Omit<StoredRecord, "id" | "timestamp">
): StoredRecord {
  const session = getStore(sessionId);

  // Clean up expired records periodically
  cleanupExpired(session);

  // Check if we need to evict
  if (session.records.size >= config.maxEntries) {
    // Evict 10% of entries
    const evictCount = Math.max(1, Math.floor(config.maxEntries * 0.1));
    evictOldest(session, evictCount);
  }

  const id = crypto.randomUUID();
  const full: StoredRecord = { ...record, id, timestamp: Date.now() };
  session.records.set(id, full);
  session.order.push(id);
  return full;
}

export function get(sessionId: string, id: string): StoredRecord | undefined {
  const session = peekStore(sessionId);
  const record = session.records.get(id);
  if (record && isExpired(record)) {
    // Remove expired record on access
    session.records.delete(id);
    const idx = session.order.indexOf(id);
    if (idx > -1) session.order.splice(idx, 1);
    return undefined;
  }
  return record;
}

export function list(sessionId: string, limit = 50): StoredRecord[] {
  const session = peekStore(sessionId);
  cleanupExpired(session);
  return Array.from(session.records.values())
    .filter((r) => !isExpired(r))
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, limit);
}

export function remove(sessionId: string, id: string): boolean {
  const session = peekStore(sessionId);
  const existed = session.records.delete(id);
  if (existed) {
    const idx = session.order.indexOf(id);
    if (idx > -1) session.order.splice(idx, 1);
  }
  return existed;
}

export function clear(sessionId: string): number {
  const session = peekStore(sessionId);
  const count = session.records.size;
  session.records.clear();
  session.order.length = 0;
  stores.delete(sessionId);
  return count;
}

export function search(sessionId: string, query: string, limit = 50): StoredRecord[] {
  const q = query.toLowerCase();
  return list(sessionId, limit).filter(
    (r) =>
      r.query.toLowerCase().includes(q) ||
      r.content.toLowerCase().includes(q) ||
      (r.url && r.url.toLowerCase().includes(q))
  );
}

export function size(sessionId: string): number {
  const session = peekStore(sessionId);
  cleanupExpired(session);
  return session.records.size;
}

export function maxSize(): number {
  return config.maxEntries;
}

/**
 * Get analytics statistics about a session's records
 */
export function getAnalytics(sessionId: string): {
  totalRecords: number;
  maxRecords: number;
  providerUsage: { [key: string]: number };
  averageScore: number;
  oldestRecord: number | null;
  newestRecord: number | null;
  ttlDays: number;
} {
  const session = peekStore(sessionId);
  cleanupExpired(session);
  const records = Array.from(session.records.values());

  // Provider usage stats
  const providerUsage: { [key: string]: number } = {};
  records.forEach((r) => {
    providerUsage[r.source] = (providerUsage[r.source] || 0) + 1;
  });

  // Average score
  const avgScore = records.length > 0
    ? records.reduce((sum, r) => sum + r.score, 0) / records.length
    : 0;

  // Oldest and newest timestamps
  const timestamps = records.map((r) => r.timestamp);
  const oldestRecord = timestamps.length > 0 ? Math.min(...timestamps) : null;
  const newestRecord = timestamps.length > 0 ? Math.max(...timestamps) : null;

  return {
    totalRecords: records.length,
    maxRecords: config.maxEntries,
    providerUsage,
    averageScore: Math.round(avgScore * 100) / 100,
    oldestRecord,
    newestRecord,
    ttlDays: config.ttlMs / (24 * 60 * 60 * 1000),
  };
}

/**
 * Get the top N most frequently used domains from history entries.
 * Reads from the /api/history endpoint, ranks by frequency, and returns unique hostnames.
 */
export async function getTopDomains(n: number): Promise<string[]> {
  try {
    const res = await fetch("/api/history?limit=100");
    if (!res.ok) return [];
    const data = await res.json();
    const entries: { query?: string; url?: string | null }[] = data.entries || [];

    const freq = new Map<string, number>();
    for (const entry of entries) {
      const sources = [
        entry.url,
        entry.query,
      ].filter(Boolean) as string[];

      for (const src of sources) {
        try {
          const hostname = new URL(src).hostname.toLowerCase();
          if (hostname) {
            freq.set(hostname, (freq.get(hostname) || 0) + 1);
          }
        } catch {
          // Not a valid URL — skip
        }
      }
    }

    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([domain]) => domain);
  } catch {
    return [];
  }
}
