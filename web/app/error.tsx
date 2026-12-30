"use client";

import { useEffect } from "react";
import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { ERROR_PAGE_NODE } from "@/lib/sdui/descriptors/error-page";

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Unhandled error:", error);
  }, [error]);

  return (
    <SduiNodeRenderer
      node={ERROR_PAGE_NODE}
      components={COMPONENTS}
      runtime={{
        state: { message: error.message || "An unexpected error occurred." },
        actions: { reset },
      }}
    />
  );
}
