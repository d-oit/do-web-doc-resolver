// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { action, bind, each, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

/**
 * ProfileCombobox descriptor.
 *
 * Runtime state: `id`, `listboxId`, `open`, `selectedLabel`, `options`
 * (each `{ id, optionId, label, description, isSelected, isActive, className }`).
 * Actions: `toggle`, `handleKeyDown`, `selectOption`.
 * Refs: `container`, `trigger`, `listbox`.
 */
export const PROFILE_COMBOBOX_NODE: SduiNode = el(
  "div",
  { className: "relative", refName: "container" },
  [
    el(
      "button",
      {
        id: { $bind: "id" },
        refName: "trigger",
        onClick: action("toggle"),
        onKeyDown: action("handleKeyDown"),
        className:
          "w-full bg-[#141414] border-2 border-border-muted px-3 py-2 text-left flex items-center justify-between text-[12px] min-h-[44px] hover:border-border-strong focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        "aria-haspopup": "listbox",
        "aria-expanded": bind("open"),
        "aria-controls": { $if: bind("open"), then: { $bind: "listboxId" }, else: null },
        "aria-label": "Change search profile",
        title: "Change search profile",
      },
      [
        el("span", {}, [text(bind("selectedLabel"))]),
        el("span", { className: "text-[10px] text-text-dim", "aria-hidden": "true" }, [
          text({ $if: bind("open"), then: "▲", else: "▼" }),
        ]),
      ]
    ),
    {
      when: bind("open"),
      el: "div",
      props: {
        id: { $bind: "listboxId" },
        refName: "listbox",
        className:
          "absolute z-10 w-full mt-1 bg-[#141414] border-2 border-border-muted shadow-xl",
        role: "listbox",
        "aria-label": "Search profiles",
      },
      children: [
        each(
          bind("options"),
          [
            el(
              "button",
              {
                id: { $bind: "option.optionId" },
                onClick: { $action: "selectOption", args: [{ $bind: "option.id" }] },
                onKeyDown: action("handleKeyDown"),
                className: { $bind: "option.className" },
                role: "option",
                "aria-selected": { $bind: "option.isSelected" },
                tabIndex: -1,
              },
              [
                el("span", { className: "text-[12px] font-bold" }, [
                  text(bind("option.label")),
                ]),
                {
                  when: { $call: "toBool", args: [{ $bind: "option.description" }] },
                  el: "div",
                  props: { className: "text-[10px] text-text-muted" },
                  children: [text(bind("option.description"))],
                },
              ]
            ),
          ],
          "option"
        ),
      ],
    },
  ]
);
