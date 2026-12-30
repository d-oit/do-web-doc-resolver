import { comp, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

const ERROR_ALERT: SduiNode = {
  when: { $call: "hasText", args: [{ $bind: "error" }] },
  el: "div",
  props: {
    id: "search-error",
    role: "alert",
    className: "p-4 border-b-2 border-border-muted text-error text-[13px]",
  },
  children: [text({ $bind: "error" })],
};

/**
 * MainContent descriptor.
 *
 * Runtime state: `mobileMenuOpen`, `query`, `loading`, `error`, `result`,
 * `resultLength`, `hasResult`, `providerProgress`, `sourceProvider`,
 * `resolveTime`, `qualityScore`, `viewRaw`, `copied`, `copiedWithSources`,
 * `sources`, `hasSources`, `parsedResults`, `parsedCount`, `helpfulIds`,
 * `isUrl`; refs: `inputRef`.
 * Actions: `setMobileMenuOpen`, `onShowShortcuts`, `setQuery`, `handleSubmit`,
 * `handleClear`, `setViewRaw`, `handleCopyResult`, `handleCopyWithSources`,
 * `handleCardCopy`, `toggleHelpful`.
 * Helpers: `hasText`.
 */
export const MAIN_CONTENT_NODE: SduiNode = el(
  "div",
  {
    id: "main-content",
    className: "flex-1 flex flex-col min-h-0",
    tabIndex: -1,
  },
  [
    comp("MainHeader", {
      setMobileMenuOpen: { $action: "setMobileMenuOpen" },
      mobileMenuOpen: { $bind: "mobileMenuOpen" },
      onShowShortcuts: { $action: "onShowShortcuts" },
    }),
    comp("SearchSection", {
      query: { $bind: "query" },
      setQuery: { $action: "setQuery" },
      handleSubmit: { $action: "handleSubmit" },
      loading: { $bind: "loading" },
      inputRef: { $ref: "inputRef" },
      error: { $bind: "error" },
      hasResult: { $bind: "hasResult" },
      onClear: { $action: "handleClear" },
      providerProgress: { $bind: "providerProgress" },
      isUrl: { $bind: "isUrl" },
    }),
    ERROR_ALERT,
    el("div", { className: "flex-1 flex flex-col min-h-0" }, [
      {
        when: { $bind: "hasResult" },
        fragment: [
          comp("MetadataBar", {
            sourceProvider: { $bind: "sourceProvider" },
            resolveTime: { $bind: "resolveTime" },
            charCount: { $bind: "resultLength" },
            qualityScore: { $bind: "qualityScore" },
            viewRaw: { $bind: "viewRaw" },
            setViewRaw: { $action: "setViewRaw" },
            handleCopyResult: { $action: "handleCopyResult" },
            handleCopyWithSources: { $action: "handleCopyWithSources" },
            copied: { $bind: "copied" },
            copiedWithSources: { $bind: "copiedWithSources" },
            hasSources: { $bind: "hasSources" },
          }),
          comp("SourceLinks", { sources: { $bind: "sources" } }),
          {
            when: {
              $or: [{ $bind: "viewRaw" }, { $eq: { $bind: "parsedCount" }, to: 0 }],
            },
            el: "textarea",
            props: {
              readOnly: true,
              value: { $bind: "result" },
              "aria-label": "Raw markdown result",
              className:
                "flex-1 bg-[#141414] p-4 text-[13px] text-foreground font-mono resize-none whitespace-pre-wrap overflow-auto min-h-[200px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
            },
          },
          {
            when: {
              $and: [
                { $not: { $bind: "viewRaw" } },
                { $gt: { $bind: "parsedCount" }, to: 0 },
              ],
            },
            el: "div",
            props: { className: "flex-1 overflow-auto bg-background p-4 space-y-4" },
            children: [
              {
                each: { $bind: "parsedResults" },
                as: "parsed",
                children: [
                  comp("ResultCard", {
                    result: { $bind: "parsed" },
                    onCopy: { $action: "handleCardCopy" },
                    onHelpfulToggle: { $action: "toggleHelpful" },
                    helpful: { $call: "isHelpful", args: [{ $bind: "parsed.id" }] },
                  }),
                ],
              },
            ],
          },
        ],
      },
      {
        when: { $not: { $bind: "hasResult" } },
        el: "div",
        props: {
          className:
            "flex-1 flex items-center justify-center text-text-dim text-[13px] p-4 text-center",
        },
        children: [text("Paste a URL or enter a search query")],
      },
    ]),
  ]
);
