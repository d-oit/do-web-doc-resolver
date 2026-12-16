"use client";

import { RefObject, FormEvent, ChangeEvent, KeyboardEvent } from "react";
import { PROVIDERS } from "@/app/constants";
import type { ProviderProgress } from "@/lib/stream-events";

interface SearchSectionProps {
  query: string;
  setQuery(query: string): void;
  handleSubmit(e?: FormEvent): void;
  loading: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  error: string;
  hasResult: boolean;
  onClear(): void;
  providerProgress: ProviderProgress[];
  isUrl: boolean;
}

function providerLabel(provider: string): string {
  if (provider === "exa_mcp_mistral") return "Exa MCP + Mistral";
  const normalized = provider === "mistral_websearch" ? "mistral" : provider;
  return PROVIDERS.find((item) => item.id === normalized)?.label ?? provider;
}

const SearchActions = ({
  query,
  loading,
  hasResult,
  onFetch,
  onClear
}: {
  query: string;
  loading: boolean;
  hasResult: boolean;
  onFetch: () => void;
  onClear: () => void;
}) => {
  if (!query.trim() && !hasResult) return null;

  return (
    <div className="flex items-center gap-2">
      {query.trim() && (
        <button
          onClick={onFetch}
          disabled={loading}
          aria-label={loading ? "Fetching results..." : "Fetch results"}
          title="Fetch results"
          className="bg-accent text-background px-4 py-2 text-[13px] font-bold hover:bg-[#00cc33] disabled:opacity-50 min-w-[60px] min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >
          {loading ? "..." : "Fetch"}
        </button>
      )}
      <button
        onClick={onClear}
        aria-label="Clear input and results"
        className="bg-transparent text-text-dim px-4 py-2 text-[13px] border-2 border-border-muted hover:border-accent hover:text-accent min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
      >
        Clear
      </button>
    </div>
  );
};

const ProviderProgressList = ({ progress }: { progress: ProviderProgress[] }) => {
  if (progress.length === 0) return null;

  return (
    <ul
      aria-label="Provider progress"
      aria-live="polite"
      className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[11px]"
    >
      {progress.map((item) => (
        <li
          key={item.provider}
          data-testid={`provider-progress-${item.provider}`}
          data-status={item.status}
          className={
            item.status === "running"
              ? "text-accent animate-pulse"
              : item.status === "done"
                ? "text-accent"
                : "text-text-muted"
          }
        >
          {item.status === "running"
            ? `Trying ${providerLabel(item.provider)}…`
            : `${providerLabel(item.provider)} ${((item.latencyMs ?? 0) / 1000).toFixed(1)}s ${item.status === "done" ? "✓" : "✗"}`}
        </li>
      ))}
    </ul>
  );
};

const SearchStatus = ({
  isUrl,
  query,
  providerProgress,
}: {
  isUrl: boolean;
  query: string;
  providerProgress: ProviderProgress[];
}) => {
  if (!query.trim() && providerProgress.length === 0) return null;

  return (
    <>
      {query.trim() && (
        <div className="text-[11px] text-text-muted mt-2 uppercase tracking-wider">
          {isUrl ? "Resolving as URL" : "Searching"}
        </div>
      )}
      <ProviderProgressList progress={providerProgress} />
    </>
  );
};

export function SearchSection({
  query,
  setQuery,
  handleSubmit,
  loading,
  inputRef,
  error,
  hasResult,
  onClear,
  providerProgress,
  isUrl,
}: SearchSectionProps) {
  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      handleSubmit();
    }
  };

  const handleClearQuery = () => {
    setQuery("");
    inputRef.current?.focus();
  };

  const handleFetchClick = () => {
    handleSubmit();
  };

  return (
    <section className="border-b-2 border-border-muted p-4">
      <div className="flex items-center gap-4">
        <label htmlFor="search-input" className="sr-only">
          URL or search query
        </label>
        <div className="flex-1 relative">
          <input
            id="search-input"
            ref={inputRef}
            type="text"
            value={query}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder="URL or search query..."
            aria-invalid={Boolean(error)}
            aria-errormessage={error ? "search-error" : undefined}
            enterKeyHint="search"
            className="w-full bg-transparent text-[20px] sm:text-[24px] text-foreground placeholder:text-text-dim tracking-tight pr-10 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
          />
          {query && (
            <button
              type="button"
              onClick={handleClearQuery}
              className="absolute right-0 top-1/2 -translate-y-1/2 p-2 text-text-dim hover:text-accent transition-colors focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
              aria-label="Clear query"
            >
              <span aria-hidden="true">&times;</span>
            </button>
          )}
        </div>
        <SearchActions
          query={query}
          loading={loading}
          hasResult={hasResult}
          onFetch={handleFetchClick}
          onClear={onClear}
        />
      </div>
      <SearchStatus isUrl={isUrl} query={query} providerProgress={providerProgress} />
    </section>
  );
}
