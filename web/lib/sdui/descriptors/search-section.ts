// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { action, bind, each, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

const CLEAR_QUERY_BUTTON: SduiNode = {
  when: { $call: "hasText", args: [bind("query")] },
  el: "button",
  props: {
    type: "button",
    onClick: action("clearQueryOnly"),
    className:
      "absolute right-0 top-1/2 -translate-y-1/2 p-2 text-text-dim hover:text-accent transition-colors focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
    "aria-label": "Clear query",
  },
  children: [el("span", { "aria-hidden": "true" }, [text("×")])],
};

const FETCH_BUTTON: SduiNode = {
  when: { $call: "hasText", args: [bind("query")] },
  el: "button",
  props: {
    onClick: action("submit"),
    disabled: bind("loading"),
    "aria-label": {
      $if: bind("loading"),
      then: "Fetching results...",
      else: "Fetch results",
    },
    title: "Fetch results",
    className:
      "bg-accent text-background px-4 py-2 text-[13px] font-bold hover:bg-[#00cc33] disabled:opacity-50 min-w-[60px] min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
  },
  children: [text({ $if: bind("loading"), then: "...", else: "Fetch" })],
};

const CLEAR_ALL_BUTTON: SduiNode = el(
  "button",
  {
    onClick: action("clearAll"),
    "aria-label": "Clear input and results",
    className:
      "bg-transparent text-text-dim px-4 py-2 text-[13px] border-2 border-border-muted hover:border-accent hover:text-accent min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
  },
  [text("Clear")]
);

const SEARCH_ACTIONS: SduiNode = {
  when: {
    $or: [
      { $call: "hasText", args: [bind("query")] },
      bind("hasResult"),
    ],
  },
  el: "div",
  props: { className: "flex items-center gap-2" },
  children: [FETCH_BUTTON, CLEAR_ALL_BUTTON],
};

const QUERY_INPUT: SduiNode = el(
  "div",
  { className: "flex-1 relative" },
  [
    el("input", {
      id: "search-input",
      refName: "input",
      type: "text",
      value: bind("query"),
      onChange: action("setQueryFromEvent"),
      onKeyDown: action("handleInputKeyDown"),
      placeholder: "URL or search query...",
      "aria-invalid": { $call: "toBool", args: [bind("error")] },
      "aria-errormessage": {
        $if: { $call: "toBool", args: [bind("error")] },
        then: "search-error",
        else: null,
      },
      enterKeyHint: "search",
      className:
        "w-full bg-transparent text-[20px] sm:text-[24px] text-foreground placeholder:text-text-dim tracking-tight pr-10 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
    }),
    CLEAR_QUERY_BUTTON,
  ]
);

const PROGRESS_LIST: SduiNode = {
  when: { $call: "hasItems", args: [bind("providerProgress")] },
  el: "ul",
  props: {
    "aria-label": "Provider progress",
    "aria-live": "polite",
    className: "flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[11px]",
  },
  children: [
    each(
      bind("providerProgress"),
      [
        el(
          "li",
          {
            "data-testid": { $concat: ["provider-progress-", bind("item.provider")] },
            "data-status": bind("item.status"),
            className: {
              $if: { $eq: bind("item.status"), to: "running" },
              then: "text-accent animate-pulse",
              else: {
                $if: { $eq: bind("item.status"), to: "done" },
                then: "text-accent",
                else: "text-text-muted",
              },
            },
          },
          [
            text({
              $if: { $eq: bind("item.status"), to: "running" },
              then: {
                $concat: [
                  "Trying ",
                  { $call: "providerLabel", args: [bind("item.provider")] },
                  "…",
                ],
              },
              else: {
                $concat: [
                  { $call: "providerLabel", args: [bind("item.provider")] },
                  " ",
                  { $call: "formatSeconds", args: [bind("item.latencyMs")] },
                  " ",
                  { $if: { $eq: bind("item.status"), to: "done" }, then: "✓", else: "✗" },
                ],
              },
            }),
          ]
        ),
      ],
      "item"
    ),
  ],
};

const SEARCH_STATUS: SduiNode = {
  when: {
    $or: [
      { $call: "hasText", args: [bind("query")] },
      { $call: "hasItems", args: [bind("providerProgress")] },
    ],
  },
  fragment: [
    {
      when: { $call: "hasText", args: [bind("query")] },
      el: "div",
      props: { className: "text-[11px] text-text-muted mt-2 uppercase tracking-wider" },
      children: [text({ $if: bind("isUrl"), then: "Resolving as URL", else: "Searching" })],
    },
    PROGRESS_LIST,
  ],
};

/**
 * SearchSection descriptor.
 *
 * Runtime state: `query`, `loading`, `error`, `hasResult`, `providerProgress`,
 * `isUrl`; refs: `input`.
 * Actions: `setQueryFromEvent`, `handleInputKeyDown`, `clearQueryOnly`,
 * `submit`, `clearAll`.
 * Helpers: `toBool`, `hasText`, `hasItems`, `providerLabel`, `formatSeconds`.
 */
export const SEARCH_SECTION_NODE: SduiNode = el(
  "section",
  { className: "border-b-2 border-border-muted p-4" },
  [
    el("div", { className: "flex items-center gap-4" }, [
      el("label", { htmlFor: "search-input", className: "sr-only" }, [
        text("URL or search query"),
      ]),
      QUERY_INPUT,
      SEARCH_ACTIONS,
    ]),
    SEARCH_STATUS,
  ]
);
