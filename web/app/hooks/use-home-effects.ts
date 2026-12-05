"use client";

import { useEffect, type RefObject } from "react";
import { getTopDomains } from "@/lib/records";

export function useKeyboardShortcuts(
  inputRef: RefObject<HTMLInputElement | null>,
  showShortcuts: boolean,
  setShowShortcuts: (v: boolean | ((prev: boolean) => boolean)) => void,
  setQuery: (v: string) => void,
) {
  // biome-ignore lint/correctness/useQwikValidLexicalScope: React/Next.js hook, not Qwik. This rule (Biome Qwik domain, port of eslint-plugin-qwik valid-lexical-scope) only applies inside Qwik $-scopes (component$, useTask$); standard React useEffect capture is serializable-safe here and the repo has no Qwik code.
  useEffect(() => {
    // biome-ignore lint/correctness/useQwikValidLexicalScope: React/Next.js hook, not Qwik. This rule (Biome Qwik domain, port of eslint-plugin-qwik valid-lexical-scope) only applies inside Qwik $-scopes (component$, useTask$); a plain React event-handler const needs no $() wrapper and the repo has no Qwik code.
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setShowShortcuts((prev) => !prev);
      }
      if (e.key === "Escape") {
        if (showShortcuts) {
          setShowShortcuts(false);
        } else if (document.activeElement === inputRef.current) {
          setQuery("");
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    // Braces: @typescript-eslint/no-confusing-void-expression forbids
    // returning a void expression from an arrow-function shorthand.
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showShortcuts, inputRef, setQuery, setShowShortcuts]);
}

export function useCachePrewarm() {
  useEffect(() => {
    const PREWARM_STORAGE_KEY = "wdr-prewarm-last-run";
    const PREWARM_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

    async function prewarmCache() {
      try {
        const lastRun = localStorage.getItem(PREWARM_STORAGE_KEY);
        if (lastRun) {
          // eslint-disable-next-line no-restricted-syntax -- epoch timestamp for localStorage persistence
          const elapsed = Date.now() - parseInt(lastRun, 10);
          if (elapsed < PREWARM_INTERVAL_MS) return;
        }

        const domains = await getTopDomains(5);
        if (domains.length === 0) return;

        for (const domain of domains) {
          try {
            await fetch("/api/resolve", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ query: `https://${domain}`, skipCache: false }),
            });
          } catch {
            // Individual domain failure is non-fatal
          }
          await new Promise((r) => setTimeout(r, 100));
        }

        // eslint-disable-next-line no-restricted-syntax -- epoch timestamp for localStorage persistence
        localStorage.setItem(PREWARM_STORAGE_KEY, String(Date.now()));
      } catch (err) {
        console.debug("Cache pre-warm skipped:", err);
      }
    }

    void prewarmCache();
  }, []);
}
