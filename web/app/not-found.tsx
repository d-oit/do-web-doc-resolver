"use client";

import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { NOT_FOUND_NODE } from "@/lib/sdui/descriptors/not-found-page";

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export default function NotFound() {
  return <SduiNodeRenderer node={NOT_FOUND_NODE} components={COMPONENTS} />;
}
