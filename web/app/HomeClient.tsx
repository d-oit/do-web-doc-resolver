// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Home handlers are not Qwik $() scopes.
"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { loadApiKeys, saveApiKeys, ApiKeys, resolveKeySource } from "@/lib/keys";
import { loadUIState, saveUIState, type UIState } from "@/lib/ui-state";
import { HistoryEntry } from "@/app/components/History";
import { useCachePrewarm, useKeyboardShortcuts } from "@/app/hooks/use-home-effects";
import {
  parseProviderResults,
  extractNormalizedUrls,
  resolveSources,
  formatMarkdownWithSources,
  type ProviderResult,
  type SourceLink,
} from "@/lib/results";
import { PROVIDERS, PROFILES, ProfileId, UiProvider, toApiProviderId } from "@/app/constants";
import Sidebar from "@/app/components/Sidebar";
import MainContent from "@/app/components/MainContent";
import { KeyboardShortcutsModal } from "@/app/components/KeyboardShortcutsModal";
import { SduiRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import type { SduiPage } from "@/lib/sdui/types";
import { isUrl } from "@/lib/is-url";
import { requestResolve } from "@/lib/resolve-client";
import type { ProviderProgress } from "@/lib/stream-events";

export default function HomeClient({ descriptor }: { descriptor: SduiPage }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [apiKeys, setApiKeys] = useState<ApiKeys>(() => (typeof window !== "undefined" ? loadApiKeys() : {}));
  const [serverKeyStatus, setServerKeyStatus] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);
  const [copiedWithSources, setCopiedWithSources] = useState(false);
  const [sources, setSources] = useState<SourceLink[]>([]);
  const [providerProgress, setProviderProgress] = useState<ProviderProgress[]>([]);
  const [resolveTime, setResolveTime] = useState<number | null>(null);
  const [sourceProvider, setSourceProvider] = useState<string | null>(null);
  const [qualityScore, setQualityScore] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [apiKeysOpen, setApiKeysOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // CLI parity options
  const [profile, setProfile] = useState<ProfileId>("free");
  const [selectedProviders, setSelectedProviders] = useState<string[]>([]);
  const [maxChars, setMaxChars] = useState(8000);
  const [skipCache, setSkipCache] = useState(false);
  const [deepResearch, setDeepResearch] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [parsedResults, setParsedResults] = useState<ProviderResult[]>([]);
  const [viewRaw, setViewRaw] = useState(false);
  const [helpfulIds, setHelpfulIds] = useState<Set<string>>(new Set());

  const inputRef = useRef<HTMLInputElement>(null);

  const keySource = useMemo(() => resolveKeySource(apiKeys, serverKeyStatus), [apiKeys, serverKeyStatus]);

  const SEARCH_STORAGE_KEY = "wdr-search-state";

  useKeyboardShortcuts(inputRef, showShortcuts, setShowShortcuts, setQuery);

  useEffect(() => {
    fetch("/api/key-status")
      .then((r) => r.json())
      .then((status) => {
        setServerKeyStatus(status);
      })
      .catch(() => {});

    // Load UI state from server with localStorage fallback
    loadUIState()
      .then((ui) => {
        setSidebarOpen(!ui.sidebarCollapsed);
        setApiKeysOpen(ui.showApiKeys);
        setShowAdvanced(ui.showAdvanced);
        const savedProfile = PROFILES.some((p) => p.id === ui.activeProfile) ? (ui.activeProfile as ProfileId) : "free";
        setProfile(savedProfile);
        setSelectedProviders(ui.selectedProviders || []);
        setMaxChars(ui.maxChars || 8000);
        setSkipCache(Boolean(ui.skipCache));
        setDeepResearch(Boolean(ui.deepResearch));

        // Load search state from localStorage
        const savedSearch = localStorage.getItem(SEARCH_STORAGE_KEY);
        if (savedSearch) {
          try {
            const search = JSON.parse(savedSearch);
            if (search.query) setQuery(search.query);
            if (search.result) {
              setResult(search.result);
              setParsedResults(parseProviderResults(search.result));
              setSources(resolveSources(search.sources, search.result, search.sourceProvider));
            }
            if (search.error) setError(search.error);
            if (search.resolveTime) setResolveTime(search.resolveTime);
            if (search.sourceProvider) setSourceProvider(search.sourceProvider);
            if (search.qualityScore) setQualityScore(search.qualityScore);
            if (Array.isArray(search.helpfulIds)) {
              setHelpfulIds(new Set(search.helpfulIds));
            }
          } catch (e) {
            console.error("Failed to parse saved search state", e);
          }
        }

        setLoaded(true);
        inputRef.current?.focus();
      })
      .catch(() => {
        // Fallback: just use defaults
        setLoaded(true);
        inputRef.current?.focus();
      });
  }, []);

  // Persist UI state changes (skip before first load)
  useEffect(() => {
    if (!loaded) return;
    const state: Partial<UIState> = {
      sidebarCollapsed: !sidebarOpen,
      showApiKeys: apiKeysOpen,
      showAdvanced: showAdvanced,
      activeProfile: profile,
      selectedProviders,
      maxChars,
      skipCache,
      deepResearch,
    };
    // Preferences go to localStorage + server; keys stay in memory only.
    saveUIState(state);
    saveApiKeys(apiKeys);
  }, [loaded, sidebarOpen, apiKeysOpen, showAdvanced, profile, selectedProviders, maxChars, skipCache, deepResearch, apiKeys]);

  // Persist search state changes
  useEffect(() => {
    if (!loaded) return;
    const searchState = {
      query,
      result,
      error,
      resolveTime,
      sourceProvider,
      qualityScore,
      helpfulIds: Array.from(helpfulIds),
      sources,
    };
    localStorage.setItem(SEARCH_STORAGE_KEY, JSON.stringify(searchState));
  }, [loaded, query, result, error, resolveTime, sourceProvider, qualityScore, helpfulIds, sources]);

    useCachePrewarm();

  const handleProviderToggle = (providerId: string) => {
    setProfile("custom");
    setSelectedProviders((prev) => {
      const profileDefaults = PROFILES.find((p) => p.id === profile)?.providers || [];
      const base = prev.length > 0 ? prev : profileDefaults;
      return base.includes(providerId)
        ? base.filter((p) => p !== providerId)
        : [...base, providerId];
    });
  };

  const isUrlMode = isUrl(query);
  const mistralActive = keySource["mistral"] === "local" || keySource["mistral"] === "server";

  const isProviderAvailable = useCallback((providerId: string): boolean => {
    if (providerId === "duckduckgo" && mistralActive) return false;
    const provider = PROVIDERS.find((p) => p.id === providerId);
    if (!provider) return false;
    if (provider.free) return true;
    const sourceId = provider.sourceKey || provider.id;
    const source = Object.prototype.hasOwnProperty.call(keySource, sourceId)
      ? keySource[sourceId]
      : undefined;
    return source === "local" || source === "server";
  }, [keySource, mistralActive]);

  // Providers from current profile (used as visual default when no manual selection)
  const profileProviders = useMemo(() => PROFILES.find(p => p.id === profile)?.providers || [], [profile]);
  const baseProviders = useMemo(() => profile === "custom" ? selectedProviders : selectedProviders.length > 0 ? selectedProviders : profileProviders, [profile, selectedProviders, profileProviders]);
  const activeProviders = useMemo(() => baseProviders.filter((id) => isProviderAvailable(id)), [baseProviders, isProviderAvailable]);
  const requestProviders = useMemo(() => activeProviders.map((id) => toApiProviderId(id)), [activeProviders]);
  const isCustomSelection = selectedProviders.length > 0;

  const saveToHistory = useCallback(async (data: {
    query: string;
    result: string;
    provider: string;
    charCount: number;
    resolveTime: number;
    url: string | null;
    profile: ProfileId;
    flags: { skipCache: boolean; deepResearch: boolean };
    providers: string[];
    normalizedUrlHashes: string[];
    sources: SourceLink[];
  }) => {
    try {
      await fetch("/api/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
    } catch {
      // Silent fail
    }
  }, []);

  const handleSubmit = useCallback(async (
    e?: React.FormEvent,
    override?: {
      query?: string;
      profile?: ProfileId | undefined;
      providers?: string[] | undefined;
      deepResearch?: boolean | undefined;
      maxChars?: number | undefined;
      skipCache?: boolean | undefined;
    }
  ) => {
    e?.preventDefault();
    const activeQuery = override?.query ?? query;
    if (!activeQuery.trim() || loading) return;

    setLoading(true);
    setError("");
    setParsedResults([]);
    setSources([]);
    setCopiedWithSources(false);
    setResult("");
    setProviderProgress([]);
    const startTime = performance.now();

    try {
      const effectiveProfile = (override?.profile ?? profile) === "custom" ? "balanced" : (override?.profile ?? profile);
      const resolved = await requestResolve(
        {
          query: activeQuery.trim(),
          ...apiKeys,
          providers: override?.providers ?? requestProviders,
          profile: effectiveProfile,
          deepResearch: override?.deepResearch ?? deepResearch,
          maxChars: override?.maxChars ?? maxChars,
          skipCache: override?.skipCache ?? skipCache,
        },
        {
          onProgress: (progress) => {
            setProviderProgress(progress);
          },
          onContent: (markdown, source) => {
            setResult(markdown);
            setParsedResults(parseProviderResults(markdown));
            setSourceProvider(source);
            setSources(resolveSources(undefined, markdown, source));
          },
        }
      );

      const markdown = resolved.markdown;
      const parsed = parseProviderResults(markdown);
      const normalizedUrlHashes = extractNormalizedUrls(parsed);
      const resolvedSources = resolveSources(resolved.sources, markdown, resolved.provider);

      setResult(markdown);
      setParsedResults(parsed);
      setSourceProvider(resolved.provider);
      setSources(resolvedSources);
      setQualityScore(resolved.quality?.score ?? null);
      const endTime = performance.now();
      const timeTaken = Math.round(endTime - startTime);
      setResolveTime(timeTaken);

      // If we're overriding providers, they might be different from activeProviders state
      const overrideProviders = override?.providers;
      const historyProviders = overrideProviders
        ? PROVIDERS.filter(p => overrideProviders.includes(toApiProviderId(p.id))).map(p => p.id)
        : activeProviders;

      void saveToHistory({
        query: activeQuery.trim(),
        result: markdown,
        provider: resolved.provider,
        charCount: markdown.length,
        resolveTime: timeTaken,
        url: activeQuery.trim().startsWith("http") ? activeQuery.trim() : null,
        profile: override?.profile ?? profile,
        flags: {
          skipCache: override?.skipCache ?? skipCache,
          deepResearch: override?.deepResearch ?? deepResearch,
        },
        providers: historyProviders,
        normalizedUrlHashes,
        sources: resolvedSources,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setLoading(false);
    }
  }, [query, apiKeys, requestProviders, deepResearch, maxChars, skipCache, profile, activeProviders, saveToHistory, loading]);

  const handleHistoryLoad = (entry: HistoryEntry) => {
    setQuery(entry.query);
    setResult(entry.result);
    setSourceProvider(entry.provider);
    setResolveTime(entry.resolveTime);
    setParsedResults(parseProviderResults(entry.result));
    setSources(resolveSources(entry.sources, entry.result, entry.provider));
    setError("");

    // Restore associated settings or reset to defaults
    const restoredProfile = (entry.profile && PROFILES.some((p) => p.id === entry.profile))
      ? (entry.profile as ProfileId)
      : "free";
    setProfile(restoredProfile);

    const restoredProviders = entry.providers ?? [];
    setSelectedProviders(restoredProviders);

    const restoredSkipCache = Boolean(entry.flags?.skipCache);
    const restoredDeepResearch = Boolean(entry.flags?.deepResearch);
    setSkipCache(restoredSkipCache);
    setDeepResearch(restoredDeepResearch);
    setMobileMenuOpen(false);

    // Show the stored snapshot; never silently re-run. An implicit re-run
    // could hit a provider outage and clobber the stored result with an
    // error while the stale output stayed on screen. Re-running is explicit:
    // the user presses Resolve (or Enter) after inspecting the entry.
    setQuery(entry.query);
    setProviderProgress([]);
    setQualityScore(null);

    inputRef.current?.focus();
  };

  const handleKeyChange = (key: keyof ApiKeys, value: string) => {
    setApiKeys((prev) => ({ ...prev, [key]: value || undefined }));
  };

  const handleCopyResult = async () => {
    try {
      await navigator.clipboard.writeText(result);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const handleCopyWithSources = async () => {
    try {
      await navigator.clipboard.writeText(formatMarkdownWithSources(result, sources, sourceProvider ?? undefined));
      setCopiedWithSources(true);
      setTimeout(() => {
        setCopiedWithSources(false);
      }, 2000);
    } catch (err) {
      console.error("Failed to copy with sources:", err);
    }
  };

  const handleCardCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const toggleHelpful = (id: string) => {
    setHelpfulIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const components: SduiComponentRegistry = {
    ...BASE_COMPONENTS,
    Sidebar,
    MainContent,
    KeyboardShortcutsModal,
  };

  return (
    <SduiRenderer
      page={descriptor}
      components={components}
      runtime={{
        state: {
          loaded,
          sidebarOpen,
          mobileMenuOpen,
          showShortcuts,
          profile,
          selectedProviders,
          maxChars,
          skipCache,
          deepResearch,
          apiKeysOpen,
          apiKeys,
          activeProviders,
          mistralActive,
          keySource,
          isCustomSelection,
          query,
          loading,
          error,
          result,
          providerProgress,
          sourceProvider,
          resolveTime,
          qualityScore,
          parsedResults,
          sources,
          viewRaw,
          helpfulIds,
          copied,
          copiedWithSources,
          isUrl: isUrlMode,
        },
        refs: {
          inputRef,
          isProviderAvailable,
        },
        actions: {
          closeMobileMenu: () => {
            setMobileMenuOpen(false);
          },
          closeShortcuts: () => {
            setShowShortcuts(false);
          },
          showShortcuts: () => {
            setShowShortcuts(true);
          },
          setSidebarOpen: (value: unknown) => {
            setSidebarOpen(Boolean(value));
          },
          setMobileMenuOpen: (value: unknown) => {
            setMobileMenuOpen(Boolean(value));
          },
          setProfile: (value: unknown) => {
            setProfile(value as ProfileId);
          },
          setSelectedProviders: (value: unknown) => {
            setSelectedProviders(value as string[]);
          },
          setMaxChars: (value: unknown) => {
            setMaxChars(Number(value));
          },
          setSkipCache: (value: unknown) => {
            setSkipCache(Boolean(value));
          },
          setDeepResearch: (value: unknown) => {
            setDeepResearch(Boolean(value));
          },
          setApiKeysOpen: (value: unknown) => {
            setApiKeysOpen(Boolean(value));
          },
          setQuery: (value: unknown) => {
            setQuery(String(value ?? ""));
          },
          setResult: (value: unknown) => {
            setResult(String(value ?? ""));
          },
          setError: (value: unknown) => {
            setError(String(value ?? ""));
          },
          setProviderProgress: (value: unknown) => {
            setProviderProgress(value as ProviderProgress[]);
          },
          setSourceProvider: (value: unknown) => {
            setSourceProvider(value === null || value === undefined ? null : String(value));
          },
          setResolveTime: (value: unknown) => {
            setResolveTime(value === null || value === undefined ? null : Number(value));
          },
          setQualityScore: (value: unknown) => {
            setQualityScore(value === null || value === undefined ? null : Number(value));
          },
          setParsedResults: (value: unknown) => {
            setParsedResults(value as ProviderResult[]);
          },
          setSources: (value: unknown) => {
            setSources(value as SourceLink[]);
          },
          setViewRaw: (value: unknown) => {
            setViewRaw(Boolean(value));
          },
          handleKeyChange: (key: unknown, value: unknown) => {
            handleKeyChange(key as keyof ApiKeys, String(value ?? ""));
          },
          handleProviderToggle: (providerId: unknown) => {
            handleProviderToggle(String(providerId));
          },
          handleHistoryLoad: (entry: unknown) => {
            handleHistoryLoad(entry as HistoryEntry);
          },
          handleSubmit: (event?: unknown) => {
            handleSubmit(event as React.FormEvent | undefined);
          },
          toggleHelpful: (id: unknown) => {
            toggleHelpful(String(id));
          },
          handleCopyResult: () => {
            handleCopyResult();
          },
          handleCopyWithSources: () => {
            handleCopyWithSources();
          },
          handleCardCopy: (value: unknown) => {
            handleCardCopy(String(value ?? ""));
          },
        },
      }}
    />
  );
}
