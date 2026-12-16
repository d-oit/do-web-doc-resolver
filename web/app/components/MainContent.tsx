"use client";

import { MainHeader } from "@/app/components/MainHeader";
import { SearchSection } from "@/app/components/SearchSection";
import { MetadataBar } from "@/app/components/MetadataBar";
import ResultCard from "@/app/components/ResultCard";
import type { ProviderResult, SourceLink } from "@/lib/results";
import { SourceLinks } from "@/app/components/SourceLinks";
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
  handleCopyWithSources: () => void;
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

  return (
    <div id="main-content" className="flex-1 flex flex-col min-h-0" tabIndex={-1}>
      <MainHeader setMobileMenuOpen={setMobileMenuOpen} mobileMenuOpen={mobileMenuOpen} onShowShortcuts={onShowShortcuts} />

      <SearchSection
        query={query}
        setQuery={setQuery}
        handleSubmit={handleSubmit}
        loading={loading}
        inputRef={inputRef}
        error={error}
        hasResult={Boolean(result)}
        onClear={handleClear}
        providerProgress={providerProgress}
        isUrl={isUrl}
      />

      {error && (
        <div id="search-error" role="alert" className="p-4 border-b-2 border-border-muted text-error text-[13px]">
          {error}
        </div>
      )}

      <div className="flex-1 flex flex-col min-h-0">
        {result ? (
          <>
            <MetadataBar
              sourceProvider={sourceProvider}
              resolveTime={resolveTime}
              charCount={result.length}
              qualityScore={qualityScore}
              viewRaw={viewRaw}
              setViewRaw={setViewRaw}
              handleCopyResult={handleCopyResult}
              handleCopyWithSources={handleCopyWithSources}
              copied={copied}
              copiedWithSources={copiedWithSources}
              hasSources={sources.length > 0}
            />
            <SourceLinks sources={sources} />
            {viewRaw || parsedResults.length === 0 ? (
              <textarea
                readOnly
                value={result}
                aria-label="Raw markdown result"
                className="flex-1 bg-[#141414] p-4 text-[13px] text-foreground font-mono resize-none whitespace-pre-wrap overflow-auto min-h-[200px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
              />
            ) : (
              <div className="flex-1 overflow-auto bg-background p-4 space-y-4">
                {parsedResults.map((parsed) => (
                  <ResultCard
                    key={parsed.id}
                    result={parsed}
                    onCopy={handleCardCopy}
                    onHelpfulToggle={toggleHelpful}
                    helpful={helpfulIds.has(parsed.id)}
                  />
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-text-dim text-[13px] p-4 text-center">
            Paste a URL or enter a search query
          </div>
        )}
      </div>
    </div>
  );
}

export default MainContent;
