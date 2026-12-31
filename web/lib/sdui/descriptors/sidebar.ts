// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { comp, each, el, text } from "@/lib/sdui/builders";
import type { SduiNode } from "@/lib/sdui/types";

const PROFILE_SECTION: SduiNode = el("div", { className: "flex flex-col gap-2" }, [
  el("label", { htmlFor: "profile-select", className: "text-[11px] text-text-muted" }, [
    text("Profile"),
  ]),
  comp("ProfileCombobox", {
    id: "profile-select",
    value: { $bind: "profile" },
    onChange: { $action: "selectProfile" },
    options: { $call: "profileOptions" },
  }),
  el("span", { className: "text-[10px] text-text-dim" }, [
    text({
      $if: { $bind: "isCustomSelection" },
      then: { $concat: [{ $bind: "selectedCount" }, " selected"] },
      else: { $concat: ["Using ", { $bind: "profile" }, " profile"] },
    }),
  ]),
  el("div", { className: "flex flex-col gap-1 mt-1" }, [
    el("div", { className: "flex items-center justify-between" }, [
      el("label", { htmlFor: "max-chars-slider", className: "text-[9px] text-text-muted" }, [
        text("Max chars"),
      ]),
      el("span", { className: "text-[9px] text-accent", "aria-hidden": "true" }, [
        text({ $concat: [{ $call: "kiloChars", args: [{ $bind: "maxChars" }] }, "k"] }),
      ]),
    ]),
    el("input", {
      id: "max-chars-slider",
      type: "range",
      min: 1000,
      max: 32000,
      step: 1000,
      value: { $bind: "maxChars" },
      onChange: { $action: "setMaxCharsFromEvent" },
      "aria-valuetext": {
        $concat: [{ $call: "kiloChars", args: [{ $bind: "maxChars" }] }, "k characters"],
      },
      className:
        "w-full h-1 bg-border-muted accent-accent appearance-none cursor-pointer focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
    }),
  ]),
]);

const PROVIDER_SECTION: SduiNode = el("div", { className: "flex flex-col gap-2" }, [
  el("div", { className: "text-[11px] text-text-muted" }, [text("Providers")]),
  el("div", { className: "flex flex-wrap gap-1" }, [
    each(
      { $bind: "providers" },
      [
        el("div", { className: "relative group" }, [
          el(
            "button",
            {
              onClick: { $action: "toggleProvider", args: [{ $bind: "provider.id" }] },
              "aria-describedby": {
                $if: { $bind: "provider.showHint" },
                then: { $concat: ["provider-hint-", { $bind: "provider.id" }] },
                else: null,
              },
              "aria-pressed": { $bind: "provider.isActive" },
              className: { $bind: "provider.buttonClasses" },
            },
            [
              el("span", { className: "flex items-center gap-1" }, [
                {
                  when: { $bind: "provider.isActive" },
                  el: "span",
                  props: { className: "text-[12px] leading-none", "aria-hidden": "true" },
                  children: [text("●")],
                },
                text({ $bind: "provider.label" }),
              ]),
              {
                when: { $bind: "provider.needsKey" },
                el: "span",
                props: { className: "ml-1 text-[9px] text-text-muted" },
                children: [text("(needs key)")],
              },
            ]
          ),
          {
            when: { $bind: "provider.showHint" },
            el: "div",
            props: {
              id: { $concat: ["provider-hint-", { $bind: "provider.id" }] },
              role: "tooltip",
              className:
                "absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-[#222] border border-border-muted text-[9px] text-text-muted opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-50",
            },
            children: [
              text({
                $if: { $bind: "provider.needsKey" },
                then: "Requires API key",
                else: "Disabled while Mistral active",
              }),
            ],
          },
        ]),
      ],
      "provider"
    ),
  ]),
  el("p", { className: "text-[10px] text-text-dim" }, [
    text({
      $if: { $bind: "isCustomSelection" },
      then: "Custom selection active. Deselect all to return to profile defaults.",
      else: "Profile-recommended providers are outlined in green.",
    }),
  ]),
]);

const API_KEY_FIELD: SduiNode = el("div", { className: "flex flex-col gap-1" }, [
  el("label", { htmlFor: { $concat: ["input-", { $bind: "provider.id" }] }, className: "text-[10px] text-text-muted" }, [
    text({ $bind: "provider.label" }),
    text({ $if: { $bind: "provider.showServerTag" }, then: " (server)", else: "" }),
  ]),
  el("div", { className: "relative flex items-center" }, [
    el("input", {
      id: { $concat: ["input-", { $bind: "provider.id" }] },
      type: { $if: { $bind: "provider.isVisible" }, then: "text", else: "password" },
      value: { $bind: "provider.value" },
      onChange: { $action: "changeKeyFromEvent", args: [{ $bind: "provider.id" }] },
      placeholder: {
        $if: { $bind: "provider.hasServer" },
        then: "Using server key",
        else: "sk-...",
      },
      className:
        "w-full bg-[#141414] border-2 border-border-muted pl-2 pr-12 py-2 text-[12px] text-foreground placeholder:text-text-dim focus:border-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 min-h-[44px]",
    }),
    {
      when: { $bind: "provider.hasValue" },
      el: "button",
      props: {
        type: "button",
        onClick: { $action: "toggleKeyVisibility", args: [{ $bind: "provider.id" }] },
        className:
          "absolute right-2 px-2 py-1 text-[10px] text-text-muted hover:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        "aria-label": {
          $if: { $bind: "provider.isVisible" },
          then: "Hide key",
          else: "Show key",
        },
      },
      children: [text({ $if: { $bind: "provider.isVisible" }, then: "Hide", else: "Show" })],
    },
  ]),
]);

/**
 * Sidebar descriptor.
 *
 * Runtime state: `sidebarOpen`, `mobileMenuOpen`, `profile`, `isCustomSelection`,
 * `selectedCount`, `maxChars`, `apiKeysOpen`, `providers`, `keyProviders`.
 * Actions: `toggleSidebarOpen`, `selectProfile`, `setMaxCharsFromEvent`,
 * `toggleProvider`, `toggleApiKeys`, `changeKeyFromEvent`, `toggleKeyVisibility`.
 * Helpers: `profileOptions`, `kiloChars`.
 */
export const SIDEBAR_NODE: SduiNode = el(
  "aside",
  {
    id: "sidebar-navigation",
    className: {
      $concat: [
        "fixed inset-y-0 left-0 z-50 w-72 bg-background border-r-2 border-border-muted transition-transform duration-300 lg:relative lg:translate-x-0 ",
        { $if: { $bind: "mobileMenuOpen" }, then: "translate-x-0", else: "-translate-x-full lg:translate-x-0" },
        " ",
        { $if: { $bind: "sidebarOpen" }, then: "lg:w-72", else: "lg:w-16" },
      ],
    },
  },
  [
    el(
      "button",
      {
        "data-testid": "sidebar-toggle",
        onClick: { $action: "toggleSidebarOpen" },
        className:
          "hidden lg:flex w-full p-4 items-center justify-between hover:bg-[#141414] transition-colors min-h-[44px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        "aria-label": {
          $if: { $bind: "sidebarOpen" },
          then: "Collapse sidebar",
          else: "Expand sidebar",
        },
        "aria-expanded": { $bind: "sidebarOpen" },
        "aria-controls": "sidebar-navigation",
      },
      [
        {
          when: { $bind: "sidebarOpen" },
          fragment: [
            el("span", { className: "text-[11px] uppercase tracking-[0.1em] text-text-muted" }, [
              text("Configuration"),
            ]),
            el("div", { className: "flex items-center gap-2" }, [
              comp(
                "Link",
                {
                  href: "/settings",
                  className:
                    "text-[11px] text-text-muted hover:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                },
                [text("Keys")]
              ),
              el("span", { className: "text-[10px] text-text-dim" }, [text("Hide")]),
            ]),
          ],
        },
        {
          when: { $not: { $bind: "sidebarOpen" } },
          el: "span",
          props: { className: "w-full text-center text-[10px] text-text-dim" },
          children: [text("Show")],
        },
      ]
    ),
    el(
      "div",
      {
        className:
          "flex lg:hidden w-full p-4 items-center justify-between border-b-2 border-border-muted min-h-[44px]",
      },
      [
        el("span", { className: "text-[11px] uppercase tracking-[0.1em] text-text-muted" }, [
          text("Configuration"),
        ]),
        el("div", { className: "flex items-center gap-3" }, [
          comp(
            "Link",
            {
              href: "/settings",
              className:
                "text-[11px] text-text-muted hover:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
            },
            [text("Keys")]
          ),
          el(
            "button",
            {
              onClick: { $action: "closeMobileMenu" },
              className:
                "text-[11.5px] text-text-muted hover:text-[#ff4444] focus:text-[#ff4444] font-bold min-h-[30px] px-2 flex items-center focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
              "aria-label": "Close configuration",
            },
            [text("Close")]
          ),
        ]),
      ]
    ),
    {
      when: {
        $or: [{ $bind: "sidebarOpen" }, { $bind: "mobileMenuOpen" }],
      },
      el: "div",
      props: {
        className: "p-4 flex flex-col gap-8 overflow-y-auto max-h-[calc(100vh-44px)]",
      },
      children: [
        PROFILE_SECTION,
        PROVIDER_SECTION,
        el("div", { className: "flex flex-col gap-2" }, [
          el(
            "button",
            {
              "data-testid": "api-keys-toggle",
              onClick: { $action: "toggleApiKeys" },
              "aria-expanded": { $bind: "apiKeysOpen" },
              "aria-controls": "api-keys-panel",
              className:
                "text-[11px] text-text-muted hover:text-foreground text-left min-h-[44px] py-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
            },
            [
              el("span", { "aria-hidden": "true" }, [
                text({ $if: { $bind: "apiKeysOpen" }, then: "▼", else: "▶" }),
              ]),
              text(" API Keys"),
            ]
          ),
          {
            when: { $bind: "apiKeysOpen" },
            el: "div",
            props: { id: "api-keys-panel", className: "flex flex-col gap-3 pl-2" },
            children: [
              el("label", {
                htmlFor: "skip-cache-checkbox",
                className:
                  "flex items-center gap-3 text-[11px] text-text-muted min-h-[44px] py-2 cursor-pointer",
              }, [
                el("input", {
                  id: "skip-cache-checkbox",
                  type: "checkbox",
                  checked: { $bind: "skipCache" },
                  onChange: { $action: "setSkipCacheFromEvent" },
                  className:
                    "w-5 h-5 bg-[#141414] border-2 border-border-muted accent-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                }),
                text("Skip cache"),
              ]),
              el("label", {
                htmlFor: "deep-research-checkbox",
                className:
                  "flex items-center gap-3 text-[11px] text-text-muted min-h-[44px] py-2 cursor-pointer",
              }, [
                el("input", {
                  id: "deep-research-checkbox",
                  type: "checkbox",
                  checked: { $bind: "deepResearch" },
                  onChange: { $action: "setDeepResearchFromEvent" },
                  className:
                    "w-5 h-5 bg-[#141414] border-2 border-border-muted accent-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                }),
                text("Deep research"),
              ]),
              el("hr", { className: "border-border-muted my-1" }),
              each({ $bind: "keyProviders" }, [API_KEY_FIELD], "provider"),
            ],
          },
        ]),
        comp("History", { onLoad: { $action: "handleHistoryLoad" } }),
      ],
    },
  ]
);
