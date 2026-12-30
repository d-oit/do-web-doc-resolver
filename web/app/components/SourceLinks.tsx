"use client";

import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { SOURCE_LINKS_NODE } from "@/lib/sdui/descriptors/source-links";
import { isSafeExternalUrl, type SourceLink } from "@/lib/results";

interface SourceLinksProps {
  sources: SourceLink[];
}

const SOURCE_LINK_COMPONENTS: SduiComponentRegistry = {};

export function SourceLinks({ sources }: SourceLinksProps) {
  const safeSources = sources.filter((source) => isSafeExternalUrl(source.url));
  return (
    <SduiNodeRenderer
      node={SOURCE_LINKS_NODE}
      components={SOURCE_LINK_COMPONENTS}
      runtime={{
        state: {
          safeSources,
          count: safeSources.length,
        },
      }}
    />
  );
}

export default SourceLinks;
