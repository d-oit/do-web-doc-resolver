// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { action, bind, each, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * History sidebar panel descriptor.
 *
 * Runtime state: `entries`, `isOpen`, `search`, `loading`, `confirmDeleteId`.
 * Actions: `toggle`, `setSearchFromEvent`, `clearSearch`, `loadEntry`, `deleteEntry`.
 * Helpers: `formatShortDate`, `formatChars`, `firstThree`, `extraCount`.
 * Refs: `searchInput`.
 */
export const HISTORY_NODE: SduiNode = el(
  "div",
  { className: "border-t-2 border-border-muted" },
  [
    el(
      "button",
      {
        onClick: action("toggle"),
        className:
          "w-full p-4 flex items-center justify-between hover:bg-[#141414] transition-colors text-[11px] text-text-muted min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        "aria-expanded": bind("isOpen"),
        "aria-controls": "history-panel",
      },
      [
        el("span", { className: "uppercase tracking-[0.1em]" }, [
          text({ $concat: ["History (", bind("entryCount"), ")"] }),
        ]),
        el("span", { "aria-hidden": "true" }, [
          text({ $if: bind("isOpen"), then: "▼", else: "▶" }),
        ]),
      ]
    ),
    {
      when: bind("isOpen"),
      el: "div",
      props: { id: "history-panel", className: "px-4 pb-4" },
      children: [
        el("div", { className: "relative mb-2" }, [
          el("input", {
            refName: "searchInput",
            type: "text",
            value: bind("search"),
            onChange: action("setSearchFromEvent"),
            placeholder: "Search history...",
            className:
              "w-full bg-[#141414] border-2 border-border-muted px-2 py-2 text-[11px] text-foreground placeholder:text-text-dim focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 min-h-[44px] pr-10",
          }),
          {
            when: { $call: "hasText", args: [bind("search")] },
            el: "button",
            props: {
              onClick: action("clearSearch"),
              className:
                "absolute right-0 top-0 h-full px-3 text-text-dim hover:text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
              "aria-label": "Clear search",
            },
            children: [el("span", { "aria-hidden": "true" }, [text("×")])],
          },
        ]),
        el("div", { className: "max-h-[320px] overflow-y-auto flex flex-col gap-2" }, [
          {
            when: bind("loading"),
            el: "div",
            props: { className: "text-[10px] text-text-muted py-2" },
            children: [text("Loading...")],
          },
          {
            when: { $and: [{ $not: bind("loading") }, { $eq: bind("entryCount"), to: 0 }] },
            el: "div",
            props: { className: "text-[10px] text-text-muted py-2" },
            children: [text("No history yet")],
          },
          {
            when: { $and: [{ $not: bind("loading") }, { $gt: bind("entryCount"), to: 0 }] },
            fragment: [
              each(
                bind("entries"),
                [
                  el(
                    "div",
                    { className: "border border-[#222] p-3 bg-[#101010] group" },
                    [
                      el("div", { className: "flex items-start justify-between gap-2" }, [
                        el(
                          "button",
                          {
                            onClick: action("loadEntry", [bind("entry")]),
                            className:
                              "text-left text-[11px] text-foreground hover:text-accent flex-1 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                          },
                          [text(bind("entry.query"))]
                        ),
                        el(
                          "button",
                          {
                            onClick: action("deleteEntry", [bind("entry.id")]),
                            className: {
                              $concat: [
                                "text-[10px] min-h-[32px] min-w-[32px] flex items-center justify-center transition-all focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ",
                                {
                                  $if: { $eq: bind("entry.id"), to: bind("confirmDeleteId") },
                                  then: "text-[#ff4444] font-bold",
                                  else:
                                    "text-text-muted hover:text-[#ff4444] opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                                },
                              ],
                            },
                            "aria-label": {
                              $if: { $eq: bind("entry.id"), to: bind("confirmDeleteId") },
                              then: { $concat: ["Confirm delete ", bind("entry.query")] },
                              else: { $concat: ["Delete ", bind("entry.query")] },
                            },
                          },
                          [
                            {
                              when: { $eq: bind("entry.id"), to: bind("confirmDeleteId") },
                              text: "CONFIRM",
                            },
                            {
                              when: { $not: { $eq: bind("entry.id"), to: bind("confirmDeleteId") } },
                              el: "span",
                              props: { "aria-hidden": "true" },
                              children: [text("×")],
                            },
                          ]
                        ),
                      ]),
                      el(
                        "div",
                        { className: "text-[9px] text-text-dim mt-1 flex flex-wrap gap-2" },
                        [
                          el("span", {}, [text(bind("entry.provider"))]),
                          el("span", {}, [
                            text({ $call: "formatChars", args: [bind("entry.charCount")] }),
                          ]),
                          el("span", {}, [
                            text({ $concat: [bind("entry.resolveTime"), "ms"] }),
                          ]),
                          el("span", {}, [
                            text({ $call: "formatShortDate", args: [bind("entry.timestamp")] }),
                          ]),
                        ]
                      ),
                      el("div", { className: "flex flex-wrap gap-2 mt-2" }, [
                        {
                          when: bind("entry.profile"),
                          el: "span",
                          props: {
                            className:
                              "text-[9px] uppercase tracking-wide border border-border-muted px-2 py-1 text-text-muted",
                          },
                          children: [text(bind("entry.profile"))],
                        },
                        {
                          when: bind("entry.flags.deepResearch"),
                          el: "span",
                          props: {
                            className:
                              "text-[9px] border border-border-muted px-2 py-1 text-text-muted",
                          },
                          children: [text("Deep research")],
                        },
                        {
                          when: bind("entry.flags.skipCache"),
                          el: "span",
                          props: {
                            className:
                              "text-[9px] border border-border-muted px-2 py-1 text-text-muted",
                          },
                          children: [text("Skip cache")],
                        },
                        each(
                          { $call: "firstThree", args: [bind("entry.providers")] },
                          [
                            el(
                              "span",
                              {
                                className:
                                  "text-[9px] border border-[#222] px-2 py-1 text-text-dim",
                              },
                              [text(bind("provider"))]
                            ),
                          ],
                          "provider"
                        ),
                        {
                          when: { $gt: { $call: "extraCount", args: [bind("entry.providers")] }, to: 0 },
                          el: "span",
                          props: { className: "text-[9px] text-text-dim font-bold" },
                          children: [
                            text({
                              $concat: [
                                "+",
                                { $call: "extraCount", args: [bind("entry.providers")] },
                              ],
                            }),
                          ],
                        },
                      ]),
                    ]
                  ),
                ],
                "entry"
              ),
            ],
          },
        ]),
      ],
    },
  ]
);
