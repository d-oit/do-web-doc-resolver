"use client";

import Link from "next/link";
import type { SduiComponentRegistry } from "@/app/components/SduiRenderer";

/**
 * Components shared by every SDUI page/component tree.
 *
 * `Link` maps the descriptor component name `Link` to Next.js's client-side
 * link, so descriptors keep client navigation without depending on React.
 */
export const BASE_COMPONENTS: SduiComponentRegistry = {
  Link,
};

export default BASE_COMPONENTS;
