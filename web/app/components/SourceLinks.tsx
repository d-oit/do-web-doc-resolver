"use client";

import { isSafeExternalUrl, type SourceLink } from "@/lib/results";

interface SourceLinksProps {
  sources: SourceLink[];
}

export function SourceLinks({ sources }: SourceLinksProps) {
  const safeSources = sources.filter((source) => isSafeExternalUrl(source.url));

  if (safeSources.length === 0) {
    return (
      <section
        aria-label="Sources"
        data-testid="source-links-empty"
        className="border-b-2 border-border-muted px-4 py-2 text-[11px] text-text-muted"
      >
        Sources: <span className="text-text-dim">No source links available.</span>
      </section>
    );
  }

  return (
    <section
      aria-label="Sources"
      data-testid="source-links"
      className="border-b-2 border-border-muted px-4 py-3 text-[11px]"
    >
      <h2 className="text-[10px] uppercase tracking-[0.1em] text-text-muted mb-2">Sources</h2>
      <ul className="flex flex-col gap-1">
        {safeSources.map((source) => (
          <li key={`${source.url}|${source.provider}`} className="flex flex-wrap items-baseline gap-2">
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="text-accent hover:underline break-all focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
            >
              {source.title}
              <span className="sr-only"> (opens in new tab)</span>
            </a>
            <span className="text-[10px] text-text-dim border border-border-muted px-1.5 py-0.5">
              {source.provider}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default SourceLinks;
