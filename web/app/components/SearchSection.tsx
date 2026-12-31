"use client";

import type { FormEvent, RefObject } from "react";
import {
  SduiNodeRenderer,
  type SduiComponentRegistry,
} from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { PROVIDERS } from "@/app/constants";
import { SEARCH_SECTION_NODE } from "@/lib/sdui/descriptors/search-section";
import { formatSeconds, hasText, providerLabelOf, toBool } from "@/lib/sdui/helpers";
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

export function providerLabel(provider: unknown): string {
  return providerLabelOf(PROVIDERS, provider);
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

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
  return (
    <SduiNodeRenderer
      node={SEARCH_SECTION_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          query,
          loading,
          error,
          hasResult,
          providerProgress,
          isUrl,
        },
        refs: { input: inputRef },
        helpers: {
          toBool,
          hasText,
          hasItems: (value: unknown) => Array.isArray(value) && value.length > 0,
          providerLabel,
          formatSeconds,
        },
        actions: {
          setQueryFromEvent: (event: unknown) => {
            const target = (event as { target?: { value?: string } } | undefined)?.target;
            setQuery(target?.value ?? "");
          },
          handleInputKeyDown: (event: unknown) => {
            const key = (event as { key?: string } | undefined)?.key;
            if (key === "Enter") handleSubmit();
          },
          clearQueryOnly: () => {
            setQuery("");
            inputRef.current?.focus();
          },
          submit: () => {
            handleSubmit();
          },
          clearAll: onClear,
        },
      }}
    />
  );
}

export default SearchSection;
