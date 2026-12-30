// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { comp, each, el, text } from "@/lib/sdui/builders";
import type { SduiPage } from "@/lib/sdui/types";

/** Configuration fields shown on the settings page (order preserved). */
export const SETTINGS_KEY_FIELDS = [
  { key: "serper_api_key", label: "Serper", provider: "serper" },
  { key: "brave_api_key", label: "Brave", provider: "brave" },
  { key: "mojeek_api_key", label: "Mojeek", provider: "mojeek" },
  { key: "tavily_api_key", label: "Tavily", provider: "tavily" },
  { key: "exa_api_key", label: "Exa", provider: "exa" },
  { key: "firecrawl_api_key", label: "Firecrawl", provider: "firecrawl" },
  { key: "mistral_api_key", label: "Mistral", provider: "mistral" },
];

const KEY_FIELD_NODE = el("div", { className: "flex flex-col gap-2" }, [
  el("div", { className: "flex items-center justify-between" }, [
    el("label", { htmlFor: { $concat: ["input-", { $bind: "field.key" }] }, className: "text-[13px]" }, [
      text({ $bind: "field.label" }),
    ]),
    el("div", { className: "flex items-center gap-2" }, [
      {
        when: { $bind: "field.localHasKey" },
        el: "span",
        props: { className: "text-[11px] text-accent" },
        children: [text("Local key")],
      },
      {
        when: { $and: [{ $not: { $bind: "field.localHasKey" } }, { $bind: "field.serverHasKey" }] },
        el: "span",
        props: { className: "text-[11px] text-text-muted" },
        children: [text("Server key")],
      },
      {
        when: { $and: [{ $not: { $bind: "field.localHasKey" } }, { $not: { $bind: "field.serverHasKey" } }] },
        el: "span",
        props: { className: "text-[11px] text-text-dim" },
        children: [text("Not configured")],
      },
      {
        when: { $bind: "field.localHasKey" },
        el: "button",
        props: {
          onClick: { $action: "clearKey", args: [{ $bind: "field.key" }] },
          className:
            "text-[11px] text-[#ff4444] hover:text-[#ff6666] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        },
        children: [text("Remove")],
      },
    ]),
  ]),
  el("div", { className: "relative flex items-center" }, [
    el("input", {
      id: { $concat: ["input-", { $bind: "field.key" }] },
      type: { $if: { $bind: "field.isVisible" }, then: "text", else: "password" },
      value: { $bind: "field.value" },
      onChange: {
        $action: "changeKeyFromEvent",
        args: [{ $bind: "field.key" }],
      },
      placeholder: "sk-...",
      className:
        "w-full bg-[#141414] border-2 border-border-muted pl-3 pr-12 py-2 text-[13px] text-foreground placeholder:text-text-dim focus:border-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
    }),
    {
      when: { $bind: "field.localHasKey" },
      el: "button",
      props: {
        type: "button",
        onClick: { $action: "toggleKeyVisibility", args: [{ $bind: "field.key" }] },
        className:
          "absolute right-2 px-2 py-1 text-[11px] text-text-muted hover:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
        "aria-label": {
          $if: { $bind: "field.isVisible" },
          then: "Hide key",
          else: "Show key",
        },
      },
      children: [text({ $if: { $bind: "field.isVisible" }, then: "Hide", else: "Show" })],
    },
  ]),
  {
    when: { $and: [{ $bind: "field.serverHasKey" }, { $not: { $bind: "field.localHasKey" } }] },
    el: "p",
    props: { className: "text-[11px] text-text-muted" },
    children: [text("Server key available. Enter your own to override.")],
  },
]);

/**
 * Settings page descriptor.
 *
 * Runtime state: `fields` (projected from `SETTINGS_KEY_FIELDS` + keys +
 * keyStatus + visibility), `saved`.
 * Actions: `changeKeyFromEvent`, `clearKey`, `toggleKeyVisibility`.
 */
export const SETTINGS_PAGE: SduiPage = {
  id: "settings",
  version: 1,
  title: "Settings",
  root: {
    el: "main",
    props: { className: "min-h-screen bg-background text-foreground font-mono p-8" },
    children: [
      {
        el: "div",
        props: { className: "max-w-xl" },
        children: [
          {
            el: "div",
            props: { className: "mb-8" },
            children: [
              comp(
                "Link",
                {
                  href: "/",
                  className:
                    "text-[11px] uppercase tracking-[0.1em] text-text-muted hover:text-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2",
                },
                [text("← Back")]
              ),
            ],
          },
          {
            el: "h1",
            props: { className: "text-[24px] font-bold tracking-tight mb-2" },
            children: [text("Settings")],
          },
          {
            el: "p",
            props: { className: "text-[11px] text-text-muted mb-8" },
            children: [
              text("Configure API keys. Persisted via server-backed UI state on Vercel."),
            ],
          },
          {
            el: "div",
            props: { className: "flex flex-col gap-4" },
            children: [each({ $bind: "fields" }, [KEY_FIELD_NODE], "field")],
          },
          {
            el: "div",
            props: { className: "mt-8 p-4 border-2 border-border-muted" },
            children: [
              {
                el: "div",
                props: {
                  className:
                    "text-[11px] uppercase tracking-[0.1em] text-text-muted mb-2",
                },
                children: [text("Free providers")],
              },
              {
                el: "p",
                props: { className: "text-[11px] text-text-dim" },
                children: [
                  text(
                    "Jina, Exa MCP, Wikipedia, and DuckDuckGo are free and always available—no API key required."
                  ),
                ],
              },
            ],
          },
          {
            when: { $bind: "saved" },
            el: "div",
            props: {
              className:
                "fixed bottom-4 right-4 bg-accent text-background px-4 py-2 text-[12px] font-bold",
            },
            children: [text("Saved")],
          },
        ],
      },
    ],
  },
};
