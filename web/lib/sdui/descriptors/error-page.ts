import { action, bind, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * Route error boundary descriptor.
 *
 * Runtime state: `message`.
 * Actions: `reset`.
 */
export const ERROR_PAGE_NODE: SduiNode = el(
  "main",
  {
    className:
      "min-h-screen bg-background text-foreground font-mono flex items-center justify-center p-8",
  },
  [
    el("div", { className: "max-w-md w-full space-y-4" }, [
      el("h1", { className: "text-[20px] font-bold" }, [text("Something went wrong")]),
      el("p", { className: "text-[13px] text-text-muted" }, [text(bind("message"))]),
      el(
        "button",
        {
          onClick: action("reset"),
          className:
            "bg-accent text-background px-4 py-2 text-[13px] font-bold hover:bg-[#00cc33] min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        [text("Try again")]
      ),
    ]),
  ]
);
