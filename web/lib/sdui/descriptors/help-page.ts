import { comp, each, text } from "@/lib/sdui/builders";
import type { SduiPage } from "@/lib/sdui/types";

export const HELP_FAQ_ITEMS = [
  {
    q: "What is this?",
    a: "Fetch markdown from URLs. Tries 3 providers in sequence. Stops at first success.",
  },
  {
    q: "Do I need an API key?",
    a: "No. Jina, Exa MCP, and DuckDuckGo are free. Paid providers available with keys.",
  },
  {
    q: "How long does it take?",
    a: "2–10 seconds depending on the provider cascade and site response times.",
  },
  {
    q: "How does the configuration panel work?",
    a: "The sidebar is collapsible — click 'Configuration' to toggle. Profile determines which providers run. Provider buttons show which are active (green border = from profile, solid green = manually selected). API Keys are hidden by default — expand to add paid provider keys. All settings are saved locally in your browser.",
  },
];

const URL_STEPS = [
  "llms.txt — structured docs (free)",
  "Jina — web-to-markdown (free)",
  "Scrim — local JS rendering (opt-in DO_WDR_SCRIM_ENABLED=1)",
  "Firecrawl — deep extraction (key)",
  "Direct fetch — basic HTML (free)",
  "Mistral — browser (key)",
  "DuckDuckGo — search fallback (free)",
];

const QUERY_STEPS = [
  "Scrim Search — local search (opt-in DO_WDR_SCRIM_ENABLED=1)",
  "Exa MCP — neural search (free)",
  "Exa SDK — neural search (key)",
  "Tavily — comprehensive (key)",
  "Brave / Serper / Mojeek — search (key)",
  "Wikipedia — free encyclopedia (free)",
  "DuckDuckGo — search fallback (free)",
  "Mistral Web Search — LLM search (key, opt-in DO_WDR_MISTRAL_ENABLED=1)",
];

const TROUBLESHOOTING = [
  {
    title: "Failed to fetch",
    detail: "Backend or provider not reachable. Try again or check network.",
  },
  {
    title: "Empty results",
    detail: "Site blocks automated fetch. Try Firecrawl or Mistral key.",
  },
  {
    title: "Slow responses",
    detail: "Cascade tries multiple providers. Add paid keys to skip fallbacks.",
  },
];

export const HELP_PAGE: SduiPage = {
  id: "help",
  version: 1,
  title: "Help",
  state: {
    steps: { urls: URL_STEPS, queries: QUERY_STEPS },
    troubleshooting: TROUBLESHOOTING,
    faqs: HELP_FAQ_ITEMS,
  },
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
            children: [text("Help")],
          },
          {
            el: "p",
            props: { className: "text-[11px] text-text-muted mb-8" },
            children: [text("How the resolver works.")],
          },
          {
            el: "section",
            props: { className: "mb-8" },
            children: [
              {
                el: "h2",
                props: { className: "text-[13px] font-bold mb-3 uppercase tracking-[0.05em]" },
                children: [text("For URLs")],
              },
              {
                el: "ol",
                props: {
                  className: "text-[13px] text-text-dim space-y-1 list-decimal list-inside",
                },
                children: [
                  each({ $bind: "steps.urls" }, [
                    {
                      el: "li",
                      props: {},
                      children: [{ text: { $bind: "step" } }],
                    },
                  ], "step"),
                ],
              },
            ],
          },
          {
            el: "section",
            props: { className: "mb-8" },
            children: [
              {
                el: "h2",
                props: { className: "text-[13px] font-bold mb-3 uppercase tracking-[0.05em]" },
                children: [text("For Queries")],
              },
              {
                el: "ol",
                props: {
                  className: "text-[13px] text-text-dim space-y-1 list-decimal list-inside",
                },
                children: [
                  each({ $bind: "steps.queries" }, [
                    {
                      el: "li",
                      props: {},
                      children: [{ text: { $bind: "step" } }],
                    },
                  ], "step"),
                ],
              },
            ],
          },
          {
            el: "section",
            props: { className: "mb-8" },
            children: [
              {
                el: "h2",
                props: { className: "text-[13px] font-bold mb-3 uppercase tracking-[0.05em]" },
                children: [text("Troubleshooting")],
              },
              {
                el: "div",
                props: { className: "flex flex-col gap-3" },
                children: [
                  each({ $bind: "troubleshooting" }, [
                    {
                      el: "div",
                      props: { className: "p-3 border-2 border-border-muted" },
                      children: [
                        {
                          el: "p",
                          props: { className: "text-[13px] font-bold" },
                          children: [{ text: { $bind: "item.title" } }],
                        },
                        {
                          el: "p",
                          props: { className: "text-[11px] text-text-muted mt-1" },
                          children: [{ text: { $bind: "item.detail" } }],
                        },
                      ],
                    },
                  ], "item"),
                ],
              },
            ],
          },
          {
            el: "section",
            props: {},
            children: [
              {
                el: "h2",
                props: { className: "text-[13px] font-bold mb-3 uppercase tracking-[0.05em]" },
                children: [text("FAQ")],
              },
              {
                el: "div",
                props: { className: "flex flex-col gap-3" },
                children: [
                  each({ $bind: "faqs" }, [
                    {
                      el: "div",
                      props: { className: "p-3 border-2 border-border-muted" },
                      children: [
                        {
                          el: "p",
                          props: { className: "text-[13px] font-bold" },
                          children: [{ text: { $bind: "faq.q" } }],
                        },
                        {
                          el: "p",
                          props: { className: "text-[11px] text-text-muted mt-1" },
                          children: [{ text: { $bind: "faq.a" } }],
                        },
                      ],
                    },
                  ], "faq"),
                ],
              },
            ],
          },
        ],
      },
    ],
  },
};
