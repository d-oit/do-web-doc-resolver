"use client";

import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { MainHeader } from "@/app/components/MainHeader";
import { SearchSection } from "@/app/components/SearchSection";
import { MetadataBar } from "@/app/components/MetadataBar";
import { SourceLinks } from "@/app/components/SourceLinks";
import ResultCard from "@/app/components/ResultCard";
import { MAIN_CONTENT_NODE } from "@/lib/sdui/descriptors/main-content";
import { hasText } from "@/lib/sdui/helpers";
import type { ProviderResult, SourceLink } from "@/lib/results";
import type { ProviderProgress } from "@/lib/stream-events";

interface MainContentProps {
  mobileMenuOpen: boolean;
  setMobileMenuOpen(open: boolean): void;
  query: string;
  setQuery(query: string): void;
  handleSubmit(e?: React.FormEvent): void;
  loading: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  error: string;
  result: string;
  setResult(result: string): void;
  setError(error: string): void;
  providerProgress: ProviderProgress[];
  setProviderProgress(progress: ProviderProgress[]): void;
  sourceProvider: string | null;
  setSourceProvider(provider: string | null): void;
  resolveTime: number | null;
  setResolveTime(time: number | null): void;
  qualityScore: number | null;
  setQualityScore(score: number | null): void;
  parsedResults: ProviderResult[];
  setParsedResults(results: ProviderResult[]): void;
  sources: SourceLink[];
  setSources: (sources: SourceLink[]) => void;
  viewRaw: boolean;
  setViewRaw(view: boolean): void;
  helpfulIds: Set<string>;
  toggleHelpful(id: string): void;
  handleCopyResult(): void;
  handleCopyWithSources(): void;
  handleCardCopy(value: string): void;
  copied: boolean;
  copiedWithSources: boolean;
  isUrl: boolean;
  onShowShortcuts: () => void;
}

export function MainContent(props: MainContentProps) {
  const {
    mobileMenuOpen,
    setMobileMenuOpen,
    query,
    setQuery,
    handleSubmit,
    loading,
    inputRef,
    error,
    result,
    setResult,
    setError,
    providerProgress,
    setProviderProgress,
    sourceProvider,
    setSourceProvider,
    resolveTime,
    setResolveTime,
    qualityScore,
    setQualityScore,
    parsedResults,
    setParsedResults,
    sources,
    setSources,
    viewRaw,
    setViewRaw,
    helpfulIds,
    toggleHelpful,
    handleCopyResult,
    handleCopyWithSources,
    handleCardCopy,
    copied,
    copiedWithSources,
    isUrl,
    onShowShortcuts,
  } = props;

  function handleClear() {
    setQuery("");
    setResult("");
    setError("");
    setProviderProgress([]);
    setResolveTime(null);
    setSourceProvider(null);
    setQualityScore(null);
    setParsedResults([]);
    setSources([]);
    setViewRaw(false);
    inputRef.current?.focus();
  }

  const components: SduiComponentRegistry = {
    MainHeader,
    SearchSection,
    MetadataBar,
    SourceLinks,
    ResultCard,
  };

  return (
    <SduiNodeRenderer
      node={MAIN_CONTENT_NODE}
      components={components}
      runtime={{
        state: {
          mobileMenuOpen,
          query,
          loading,
          error,
          result,
          resultLength: result.length,
          hasResult: Boolean(result),
          providerProgress,
          sourceProvider,
          resolveTime,
          qualityScore,
          viewRaw,
          copied,
          copiedWithSources,
          sources,
          hasSources: sources.length > 0,
          parsedResults,
          parsedCount: parsedResults.length,
          helpfulIds,
          isUrl,
        },
        refs: { inputRef },
        helpers: {
          hasText,
          isHelpful: (id: unknown) => helpfulIds.has(String(id)),
        },
        actions: {
          setMobileMenuOpen: (open: unknown) => {
            setMobileMenuOpen(Boolean(open));
          },
          onShowShortcuts: () => {
            onShowShortcuts();
          },
          setQuery: (value: unknown) => {
            setQuery(String(value ?? ""));
          },
          handleSubmit: (event?: unknown) => {
            handleSubmit(event as React.FormEvent | undefined);
          },
          handleClear,
          setViewRaw: (value: unknown) => {
            setViewRaw(Boolean(value));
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
          toggleHelpful: (id: unknown) => {
            toggleHelpful(String(id));
          },
        },
      }}
    />
  );
}

export default MainContent;
