import { comp, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * 404 page descriptor.
 *
 * Components: `Link`.
 */
export const NOT_FOUND_NODE: SduiNode = el(
  "main",
  {
    className:
      "min-h-screen bg-background text-foreground font-mono flex items-center justify-center p-8",
  },
  [
    el("div", { className: "max-w-md w-full space-y-4" }, [
      el("h1", { className: "text-[20px] font-bold" }, [text("404 — Not Found")]),
      el("p", { className: "text-[13px] text-text-muted" }, [
        text("The page you requested does not exist."),
      ]),
      comp(
        "Link",
        {
          href: "/",
          className:
            "inline-block bg-accent text-background px-4 py-2 text-[13px] font-bold hover:bg-[#00cc33] min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        [text("Go home")]
      ),
    ]),
  ]
);
