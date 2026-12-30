"use client";

import { SduiRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import type { SduiPage } from "@/lib/sdui/types";

/**
 * Renders a server-produced SDUI page descriptor with the shared component
 * registry. Server components import the descriptor and pass it as JSON props
 * so the page tree is authored on the server and only rendered on the client.
 */
export default function SduiPageView({
  page,
  components = BASE_COMPONENTS,
}: {
  page: SduiPage;
  components?: SduiComponentRegistry;
}) {
  return <SduiRenderer page={page} components={components} />;
}
