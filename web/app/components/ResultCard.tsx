"use client";

import { useState } from "react";
import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { RESULT_CARD_NODE } from "@/lib/sdui/descriptors/result-card";
import { isSafeExternalUrl, type ProviderResult } from "@/lib/results";

const PLACEHOLDER_REGEX = /^(n\/a|na|unknown|none|-|–)$/iu;

function cleanMeta(value: string | null | undefined): { has: boolean; value: string } {
  if (!value || PLACEHOLDER_REGEX.test(value.trim())) return { has: false, value: "" };
  return { has: true, value };
}

interface ResultCardProps {
  result: ProviderResult;
  onCopy: (value: string) => Promise<void> | void;
  onHelpfulToggle?: (id: string) => void;
  helpful?: boolean;
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export default function ResultCard({
  result,
  onCopy,
  onHelpfulToggle,
  helpful,
}: ResultCardProps) {
  const [copying, setCopying] = useState(false);
  const safeUrl = result.url && isSafeExternalUrl(result.url) ? result.url : null;
  const hnId = result.id ? `result-${result.id}` : "";
  const author = cleanMeta(result.author);
  const published = cleanMeta(result.published);

  const handleCopy = async () => {
    setCopying(true);
    await onCopy(result.raw);
    setTimeout(() => setCopying(false), 1000);
  };

  return (
    <SduiNodeRenderer
      node={RESULT_CARD_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          result,
          safeUrl,
          hnId,
          hasAuthor: author.has,
          author: author.value,
          hasPublished: published.has,
          published: published.value,
          copying,
          hasHelpfulToggle: Boolean(onHelpfulToggle),
          helpful: Boolean(helpful),
        },
        actions: {
          copy: handleCopy,
          openHelpful: () => onHelpfulToggle?.(result.id),
        },
      }}
    />
  );
}
