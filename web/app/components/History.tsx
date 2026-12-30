"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { HISTORY_NODE } from "@/lib/sdui/descriptors/history";
import { formatChars, formatShortDate, hasText } from "@/lib/sdui/helpers";
import type { SourceLink } from "@/lib/results";

export interface HistoryEntry {
  id: string;
  query: string;
  url: string | null;
  result: string;
  provider: string;
  timestamp: number;
  charCount: number;
  resolveTime: number;
  profile?: string;
  flags?: {
    skipCache?: boolean;
    deepResearch?: boolean;
  };
  providers?: string[];
  normalizedUrlHashes?: string[];
  sources?: SourceLink[];
}

interface HistoryProps {
  onLoad: (entry: HistoryEntry) => void;
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

function firstThree(providers: unknown): string[] {
  return Array.isArray(providers) ? providers.slice(0, 3) : [];
}

function extraCount(providers: unknown): number {
  return Array.isArray(providers) && providers.length > 3 ? providers.length - 3 : 0;
}

export default function History({ onLoad }: HistoryProps) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const deleteTimeoutRef = useRef<number | NodeJS.Timeout | undefined>(undefined);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      searchInputRef.current?.focus();
    }
  }, [isOpen]);

  const fetchHistory = useCallback(async (ignore?: boolean) => {
    setLoading(true);
    try {
      const params = search ? `?q=${encodeURIComponent(search)}` : "";
      const res = await fetch(`/api/history${params}`);
      if (res.ok && !ignore) {
        const data = await res.json();
        setEntries(data.entries || []);
      }
    } catch {
      // Silent fail
    } finally {
      if (!ignore) setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    let ignore = false;
    // Always fetch history on mount to ensure count is accurate
    // Wrapped in Promise.resolve().then() to avoid synchronous setState during render
    void Promise.resolve().then(() => fetchHistory(ignore));
    return () => {
      ignore = true;
    };
  }, [fetchHistory]);

  useEffect(() => {
    return () => {
      clearTimeout(deleteTimeoutRef.current);
    };
  }, []);

  const handleDelete = async (id: string) => {
    if (confirmDeleteId !== id) {
      clearTimeout(deleteTimeoutRef.current);
      setConfirmDeleteId(id);
      deleteTimeoutRef.current = setTimeout(() => {
        setConfirmDeleteId(null);
        deleteTimeoutRef.current = undefined;
      }, 3000);
      return;
    }

    try {
      clearTimeout(deleteTimeoutRef.current);
      const res = await fetch(`/api/history?id=${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Delete failed");
      setEntries((prev) => prev.filter((e) => e.id !== id));
      setConfirmDeleteId(null);
      deleteTimeoutRef.current = undefined;
    } catch {
      setConfirmDeleteId(null);
      deleteTimeoutRef.current = undefined;
    }
  };

  const handleLoad = (entry: HistoryEntry) => {
    onLoad(entry);
    setIsOpen(false);
  };

  return (
    <SduiNodeRenderer
      node={HISTORY_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          entries,
          entryCount: entries.length,
          isOpen,
          search,
          loading,
          confirmDeleteId,
        },
        refs: { searchInput: searchInputRef },
        helpers: {
          hasText,
          formatChars,
          formatShortDate,
          firstThree,
          extraCount,
        },
        actions: {
          toggle: () => {
            setIsOpen(!isOpen);
          },
          setSearchFromEvent: (event: unknown) => {
            const target = (event as { target?: { value?: string } } | undefined)?.target;
            setSearch(target?.value ?? "");
          },
          clearSearch: () => {
            setSearch("");
            searchInputRef.current?.focus();
          },
          loadEntry: (entry: unknown) => {
            handleLoad(entry as HistoryEntry);
          },
          deleteEntry: (id: unknown) => handleDelete(String(id)),
        },
      }}
    />
  );
}
