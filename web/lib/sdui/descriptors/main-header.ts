import { action, bind, comp, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * Main header descriptor.
 *
 * Runtime state: `mobileMenuOpen`, `appVersion`.
 * Actions: `openMobileMenu`, `showShortcuts`.
 */
export const MAIN_HEADER_NODE: SduiNode = el(
  "header",
  { className: "border-b-2 border-border-muted p-2 flex items-center justify-between min-h-[44px]" },
  [
    el("div", { className: "flex items-center gap-2" }, [
      el(
        "button",
        {
          onClick: action("openMobileMenu"),
          className:
            "lg:hidden p-2 text-text-muted hover:text-foreground min-h-[44px] min-w-[44px] flex items-center justify-center focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
          "aria-label": "Open menu",
          "aria-expanded": bind("mobileMenuOpen"),
          "aria-controls": "sidebar-navigation",
        },
        [
          el(
            "svg",
            { className: "w-5 h-5", fill: "none", stroke: "currentColor", viewBox: "0 0 24 24" },
            [
              el("path", {
                strokeLinecap: "round",
                strokeLinejoin: "round",
                strokeWidth: 2,
                d: "M4 6h16M4 12h16M4 18h16",
              }),
            ]
          ),
        ]
      ),
      el("span", { className: "text-[11px] text-text-muted" }, [text("do-web-doc-resolver")]),
      el(
        "span",
        {
          className: "text-[10px] text-text-dim border border-border-muted px-1 leading-4",
          "data-testid": "app-version",
          title: { $concat: ["do-web-doc-resolver v", bind("appVersion")] },
        },
        [text({ $concat: ["v", bind("appVersion")] })]
      ),
    ]),
    el("div", { className: "flex items-center gap-2" }, [
      el(
        "button",
        {
          onClick: action("showShortcuts"),
          className:
            "text-[11px] text-text-muted hover:text-accent min-h-[44px] flex items-center px-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
          "aria-label": "Show keyboard shortcuts",
        },
        [text("Shortcuts")]
      ),
      comp(
        "Link",
        {
          href: "/help",
          className:
            "text-[11px] text-text-muted hover:text-accent min-h-[44px] flex items-center px-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        [text("Help")]
      ),
    ]),
  ]
);
