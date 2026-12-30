// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { bind, each, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * SourceLinks descriptor.
 *
 * Runtime state:
 * - `safeSources`: SourceLink[] with safe http(s) URLs only
 * - `count`: safeSources.length
 */
export const SOURCE_LINKS_NODE: SduiNode = {
  el: "section",
  props: {
    "aria-label": "Sources",
    "data-testid": {
      $if: { $gt: bind("count"), to: 0 },
      then: "source-links",
      else: "source-links-empty",
    },
    className: {
      $if: { $gt: bind("count"), to: 0 },
      then: "border-b-2 border-border-muted px-4 py-3 text-[11px]",
      else: "border-b-2 border-border-muted px-4 py-2 text-[11px] text-text-muted",
    },
  },
  children: [
    {
      when: { $gt: bind("count"), to: 0 },
      fragment: [
        el(
          "h2",
          { className: "text-[10px] uppercase tracking-[0.1em] text-text-muted mb-2" },
          [text("Sources")]
        ),
        el(
          "ul",
          { className: "flex flex-col gap-1" },
          [
            each(
              bind("safeSources"),
              [
                el(
                  "li",
                  { className: "flex flex-wrap items-baseline gap-2" },
                  [
                    el(
                      "a",
                      {
                        href: bind("source.url"),
                        target: "_blank",
                        rel: "noreferrer",
                        className:
                          "text-accent hover:underline break-all focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                      },
                      [
                        text(bind("source.title")),
                        el("span", { className: "sr-only" }, [text(" (opens in new tab)")]),
                      ]
                    ),
                    el(
                      "span",
                      {
                        className:
                          "text-[10px] text-text-dim border border-border-muted px-1.5 py-0.5",
                      },
                      [text(bind("source.provider"))]
                    ),
                  ]
                ),
              ],
              "source"
            ),
          ]
        ),
      ],
    },
    {
      when: { $eq: bind("count"), to: 0 },
      fragment: [
        text("Sources: "),
        el("span", { className: "text-text-dim" }, [text("No source links available.")]),
      ],
    },
  ],
};
