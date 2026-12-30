import { action, bind, each, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

export const SHORTCUT_ITEMS = [
  { key: "Ctrl/Cmd + K", action: "Focus input" },
  { key: "Ctrl/Cmd + /", action: "Show/hide shortcuts" },
  { key: "Enter", action: "Submit query" },
  { key: "Escape", action: "Clear input or close modal" },
];

/**
 * KeyboardShortcutsModal descriptor.
 *
 * Runtime state: `shortcuts`.
 * Actions: `close`, `stopPropagation`.
 * Refs: `closeButton`, `modalContainer`.
 */
export const SHORTCUTS_MODAL_NODE: SduiNode = el(
  "div",
  {
    className: "fixed inset-0 bg-black/80 z-50 flex items-center justify-center",
    onClick: action("close"),
  },
  [
    el(
      "div",
      {
        refName: "modalContainer",
        className: "bg-background border-2 border-border-muted p-6 max-w-md w-full mx-4",
        onClick: action("stopPropagation"),
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "shortcuts-modal-title",
        "aria-describedby": "shortcuts-modal-description",
      },
      [
        el("div", { className: "flex justify-between mb-4" }, [
          el(
            "h2",
            { id: "shortcuts-modal-title", className: "text-[13px] font-bold text-foreground" },
            [text("Keyboard Shortcuts")]
          ),
          el(
            "button",
            {
              refName: "closeButton",
              type: "button",
              onClick: action("close"),
              className:
                "text-text-muted hover:text-foreground text-[18px] leading-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
              "aria-label": "Close shortcuts",
            },
            [el("span", { "aria-hidden": "true" }, [text("×")])]
          ),
        ]),
        el(
          "ul",
          { id: "shortcuts-modal-description", className: "space-y-2" },
          [
            each(
              bind("shortcuts"),
              [
                el(
                  "li",
                  { className: "flex justify-between items-center text-[11px]" },
                  [
                    el("span", { className: "text-text-muted" }, [text(bind("shortcut.action"))]),
                    el(
                      "kbd",
                      {
                        className:
                          "bg-[#222] px-2 py-1 text-foreground border border-border-muted font-mono",
                      },
                      [text(bind("shortcut.key"))]
                    ),
                  ]
                ),
              ],
              "shortcut"
            ),
          ]
        ),
      ]
    ),
  ]
);
