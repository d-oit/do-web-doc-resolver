"use client";

interface MetadataBarProps {
  sourceProvider: string | null;
  resolveTime: number | null;
  charCount: number;
  qualityScore: number | null;
  viewRaw: boolean;
  setViewRaw(view: boolean): void;
  handleCopyResult(): void;
  handleCopyWithSources: () => void;
  copied: boolean;
  copiedWithSources: boolean;
  hasSources: boolean;
}

export function MetadataBar({
  sourceProvider,
  resolveTime,
  charCount,
  qualityScore,
  viewRaw,
  setViewRaw,
  handleCopyResult,
  handleCopyWithSources,
  copied,
  copiedWithSources,
  hasSources,
}: MetadataBarProps) {
  const handleCardsClick = () => {
    setViewRaw(false);
  }

  const handleRawClick = () => {
    setViewRaw(true);
  }

  return (
    <div className="flex items-center justify-between flex-wrap gap-3 px-4 py-2 border-b-2 border-border-muted text-[11px] text-text-muted">
      <div className="flex items-center gap-4 flex-wrap">
        <span>
          Source: <span className="text-accent">{sourceProvider}</span>
        </span>
        {resolveTime && <span>{resolveTime}ms</span>}
        <span>{charCount.toLocaleString()} chars</span>
        {qualityScore !== null && (
          <span title="Quality score (0-100)">
            Quality:{" "}
            <span
              className={
                qualityScore >= 70 ? "text-accent" : qualityScore >= 40 ? "text-[#ffaa00]" : "text-error"
              }
            >
              {qualityScore}
            </span>
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={handleCardsClick}
          className={`px-3 py-1 border border-border-muted focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ${!viewRaw ? "text-accent border-accent" : "text-text-muted"}`}
          aria-pressed={!viewRaw}
          title="View results as individual structured cards"
        >
          Cards
        </button>
        <button
          onClick={handleRawClick}
          className={`px-3 py-1 border border-border-muted focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ${viewRaw ? "text-accent border-accent" : "text-text-muted"}`}
          aria-pressed={viewRaw}
          title="View results as raw markdown text"
        >
          Raw
        </button>
        <button
          onClick={handleCopyResult}
          aria-label={copied ? "Copied to clipboard" : "Copy to clipboard"}
          aria-live="polite"
          className="hover:text-foreground transition-colors min-h-[36px] px-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button
          onClick={handleCopyWithSources}
          disabled={!hasSources}
          aria-label={copiedWithSources ? "Copied Markdown with sources" : "Copy Markdown with sources"}
          title={hasSources ? "Copy Markdown with the source list" : "No source links available"}
          aria-live="polite"
          data-testid="copy-with-sources"
          className="border border-border-muted px-2 min-h-[36px] hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
        >
          {copiedWithSources ? "Copied sources" : "Copy Markdown with sources"}
        </button>
      </div>
    </div>
  );
}
