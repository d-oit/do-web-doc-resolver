// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { action, bind, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * MetadataBar descriptor.
 *
 * Runtime state: `sourceProvider`, `resolveTime`, `charCount`, `qualityScore`,
 * `viewRaw`, `copied`, `copiedWithSources`, `hasSources`.
 * Actions: `setRaw`, `setCards`, `copyResult`, `copyWithSources`.
 * Helpers: `formatMs`, `formatChars`, `qualityClass`, `toBool`.
 */
export const METADATA_BAR_NODE: SduiNode = el(
  "div",
  {
    className:
      "flex items-center justify-between flex-wrap gap-3 px-4 py-2 border-b-2 border-border-muted text-[11px] text-text-muted",
  },
  [
    el("div", { className: "flex items-center gap-4 flex-wrap" }, [
      el("span", {}, [
        text("Source: "),
        el("span", { className: "text-accent" }, [text(bind("sourceProvider"))]),
      ]),
      {
        when: { $call: "toBool", args: [bind("resolveTime")] },
        el: "span",
        children: [text({ $call: "formatMs", args: [bind("resolveTime")] })],
      },
      el("span", {}, [text({ $call: "formatChars", args: [bind("charCount")] })]),
      {
        when: { $call: "hasValue", args: [bind("qualityScore")] },
        el: "span",
        props: { title: "Quality score (0-100)" },
        children: [
          text("Quality: "),
          el("span", { className: { $call: "qualityClass", args: [bind("qualityScore")] } }, [
            text(bind("qualityScore")),
          ]),
        ],
      },
    ]),
    el("div", { className: "flex items-center gap-2" }, [
      el(
        "button",
        {
          onClick: action("setCards"),
          className: {
            $concat: [
              "px-3 py-1 border border-border-muted focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ",
              {
                $if: { $not: bind("viewRaw") },
                then: "text-accent border-accent",
                else: "text-text-muted",
              },
            ],
          },
          "aria-pressed": { $not: bind("viewRaw") },
          title: "View results as individual structured cards",
        },
        [text("Cards")]
      ),
      el(
        "button",
        {
          onClick: action("setRaw"),
          className: {
            $concat: [
              "px-3 py-1 border border-border-muted focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ",
              {
                $if: bind("viewRaw"),
                then: "text-accent border-accent",
                else: "text-text-muted",
              },
            ],
          },
          "aria-pressed": bind("viewRaw"),
          title: "View results as raw markdown text",
        },
        [text("Raw")]
      ),
      el(
        "button",
        {
          onClick: action("copyResult"),
          "aria-label": {
            $if: bind("copied"),
            then: "Copied to clipboard",
            else: "Copy to clipboard",
          },
          "aria-live": "polite",
          className:
            "hover:text-foreground transition-colors min-h-[36px] px-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        [text({ $if: bind("copied"), then: "Copied", else: "Copy" })]
      ),
      el(
        "button",
        {
          onClick: action("copyWithSources"),
          disabled: { $not: bind("hasSources") },
          "aria-label": {
            $if: bind("copiedWithSources"),
            then: "Copied Markdown with sources",
            else: "Copy Markdown with sources",
          },
          title: {
            $if: bind("hasSources"),
            then: "Copy Markdown with the source list",
            else: "No source links available",
          },
          "aria-live": "polite",
          "data-testid": "copy-with-sources",
          className:
            "border border-border-muted px-2 min-h-[36px] hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        [
          text({
            $if: bind("copiedWithSources"),
            then: "Copied sources",
            else: "Copy Markdown with sources",
          }),
        ]
      ),
    ]),
  ]
);
