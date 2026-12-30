// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { action, bind, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * ResultCard descriptor.
 *
 * Runtime state: `result` (ProviderResult), `safeUrl`, `hnId`, `hasAuthor`,
 * `author`, `hasPublished`, `published`, `copying`, `hasHelpfulToggle`, `helpful`.
 * Actions: `copy`, `openHelpful`.
 */
export const RESULT_CARD_NODE: SduiNode = el(
  "article",
  {
    className: "border-2 border-border-muted bg-background p-4 flex flex-col gap-3",
    "aria-labelledby": {
      $if: bind("hnId"),
      then: bind("hnId"),
      else: null,
    },
  },
  [
    el("div", { className: "flex flex-col gap-1" }, [
      {
        when: bind("safeUrl"),
        el: "h3",
        props: { className: "text-[15px]" },
        children: [
          el(
            "a",
            {
              id: bind("hnId"),
              href: bind("safeUrl"),
              target: "_blank",
              rel: "noreferrer",
              "aria-label": {
                $concat: [bind("result.title"), " (opens in new tab)"],
              },
              className:
                "text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
            },
            [
              text(bind("result.title")),
              el("span", { className: "sr-only" }, [text(" (opens in new tab)")]),
            ]
          ),
        ],
      },
      {
        when: { $not: bind("safeUrl") },
        el: "h3",
        props: { id: bind("hnId"), className: "text-[15px] text-foreground" },
        children: [text(bind("result.title"))],
      },
      {
        when: bind("result.normalizedUrl"),
        el: "div",
        props: { className: "text-[10px] text-text-dim break-all" },
        children: [text(bind("result.normalizedUrl"))],
      },
    ]),
    {
      when: { $or: [bind("hasAuthor"), bind("hasPublished")] },
      el: "div",
      props: { className: "text-[10px] text-text-dim flex gap-3 flex-wrap" },
      children: [
        {
          when: bind("hasAuthor"),
          el: "span",
          children: [text({ $concat: ["By ", bind("author")] })],
        },
        {
          when: bind("hasPublished"),
          el: "span",
          children: [text(bind("published"))],
        },
      ],
    },
    el(
      "p",
      {
        className:
          "text-[12px] text-foreground whitespace-pre-wrap leading-relaxed",
      },
      [text(bind("result.snippet"))]
    ),
    el("footer", { className: "flex flex-wrap gap-2 text-[11px]" }, [
      el(
        "button",
        {
          onClick: action("copy"),
          className:
            "px-3 py-2 border-2 border-border-muted hover:border-accent text-text-muted focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
          "aria-live": "polite",
        },
        [text({ $if: bind("copying"), then: "Copied", else: "Copy markdown" })]
      ),
      {
        when: bind("safeUrl"),
        el: "a",
        props: {
          href: bind("safeUrl"),
          target: "_blank",
          rel: "noreferrer",
          "aria-label": {
            $concat: ["Open ", bind("result.title"), " (opens in new tab)"],
          },
          className:
            "px-3 py-2 border-2 border-border-muted hover:border-accent text-text-muted focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        children: [
          text("Open"),
          el("span", { className: "sr-only" }, [text(" (opens in new tab)")]),
        ],
      },
      {
        when: bind("hasHelpfulToggle"),
        el: "button",
        props: {
          onClick: action("openHelpful"),
          className: {
            $concat: [
              "px-3 py-2 border-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ",
              {
                $if: bind("helpful"),
                then: "border-accent text-accent",
                else: "border-border-muted text-text-dim",
              },
            ],
          },
          "aria-pressed": bind("helpful"),
        },
        children: [
          text({ $if: bind("helpful"), then: "Marked helpful", else: "Mark helpful" }),
        ],
      },
    ]),
  ]
);
