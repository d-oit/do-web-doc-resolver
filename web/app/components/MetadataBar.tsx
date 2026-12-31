"use client";

import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { METADATA_BAR_NODE } from "@/lib/sdui/descriptors/metadata-bar";
import { formatChars, formatMs, hasValue, qualityClass, toBool } from "@/lib/sdui/helpers";

interface MetadataBarProps {
  sourceProvider: string | null;
  resolveTime: number | null;
  charCount: number;
  qualityScore: number | null;
  viewRaw: boolean;
  setViewRaw(view: boolean): void;
  handleCopyResult(): void;
  handleCopyWithSources(): void;
  copied: boolean;
  copiedWithSources: boolean;
  hasSources: boolean;
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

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
  return (
    <SduiNodeRenderer
      node={METADATA_BAR_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          sourceProvider,
          resolveTime,
          charCount,
          qualityScore,
          viewRaw,
          copied,
          copiedWithSources,
          hasSources,
        },
        helpers: { formatMs, formatChars, qualityClass, toBool, hasValue },
        actions: {
          setCards: () => {
            setViewRaw(false);
          },
          setRaw: () => {
            setViewRaw(true);
          },
          copyResult: handleCopyResult,
          copyWithSources: handleCopyWithSources,
        },
      }}
    />
  );
}
