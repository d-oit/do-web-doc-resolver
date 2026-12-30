// biome-ignore-all lint/suspicious/noThenProperty: SDUI if-expressions use a `then` branch key by design.
import { el, text } from "@/lib/sdui/builders";
import type { SduiNode, SduiPage } from "@/lib/sdui/types";

const SIDEBAR_PROPS: Record<string, unknown> = {
  sidebarOpen: { $bind: "sidebarOpen" },
  setSidebarOpen: { $action: "setSidebarOpen" },
  mobileMenuOpen: { $bind: "mobileMenuOpen" },
  setMobileMenuOpen: { $action: "setMobileMenuOpen" },
  profile: { $bind: "profile" },
  setProfile: { $action: "setProfile" },
  selectedProviders: { $bind: "selectedProviders" },
  setSelectedProviders: { $action: "setSelectedProviders" },
  maxChars: { $bind: "maxChars" },
  setMaxChars: { $action: "setMaxChars" },
  skipCache: { $bind: "skipCache" },
  setSkipCache: { $action: "setSkipCache" },
  deepResearch: { $bind: "deepResearch" },
  setDeepResearch: { $action: "setDeepResearch" },
  apiKeysOpen: { $bind: "apiKeysOpen" },
  setApiKeysOpen: { $action: "setApiKeysOpen" },
  apiKeys: { $bind: "apiKeys" },
  handleKeyChange: { $action: "handleKeyChange" },
  handleProviderToggle: { $action: "handleProviderToggle" },
  isProviderAvailable: { $ref: "isProviderAvailable" },
  activeProviders: { $bind: "activeProviders" },
  mistralActive: { $bind: "mistralActive" },
  keySource: { $bind: "keySource" },
  handleHistoryLoad: { $action: "handleHistoryLoad" },
  isCustomSelection: { $bind: "isCustomSelection" },
};

const MAIN_CONTENT_PROPS: Record<string, unknown> = {
  mobileMenuOpen: { $bind: "mobileMenuOpen" },
  setMobileMenuOpen: { $action: "setMobileMenuOpen" },
  query: { $bind: "query" },
  setQuery: { $action: "setQuery" },
  handleSubmit: { $action: "handleSubmit" },
  loading: { $bind: "loading" },
  inputRef: { $ref: "inputRef" },
  error: { $bind: "error" },
  result: { $bind: "result" },
  setResult: { $action: "setResult" },
  setError: { $action: "setError" },
  providerProgress: { $bind: "providerProgress" },
  setProviderProgress: { $action: "setProviderProgress" },
  sourceProvider: { $bind: "sourceProvider" },
  setSourceProvider: { $action: "setSourceProvider" },
  resolveTime: { $bind: "resolveTime" },
  setResolveTime: { $action: "setResolveTime" },
  qualityScore: { $bind: "qualityScore" },
  setQualityScore: { $action: "setQualityScore" },
  parsedResults: { $bind: "parsedResults" },
  setParsedResults: { $action: "setParsedResults" },
  sources: { $bind: "sources" },
  setSources: { $action: "setSources" },
  viewRaw: { $bind: "viewRaw" },
  setViewRaw: { $action: "setViewRaw" },
  helpfulIds: { $bind: "helpfulIds" },
  toggleHelpful: { $action: "toggleHelpful" },
  handleCopyResult: { $action: "handleCopyResult" },
  handleCopyWithSources: { $action: "handleCopyWithSources" },
  handleCardCopy: { $action: "handleCardCopy" },
  copied: { $bind: "copied" },
  copiedWithSources: { $bind: "copiedWithSources" },
  isUrl: { $bind: "isUrl" },
  onShowShortcuts: { $action: "showShortcuts" },
};

/**
 * Home page descriptor.
 *
 * Components: `Sidebar`, `MainContent`, `KeyboardShortcutsModal`.
 * Runtime state: `loaded`, `mobileMenuOpen`, `showShortcuts`, plus every prop
 * bound above.
 * Actions: `closeMobileMenu`, `closeShortcuts`, and every action bound above.
 */
export const HOME_PAGE_ROOT: SduiNode = el(
  "main",
  {
    className: {
      $if: { $bind: "loaded" },
      then: "min-h-screen bg-background text-foreground font-mono flex flex-col lg:flex-row",
      else: "min-h-screen bg-background flex items-center justify-center p-4",
    },
    "data-testid": { $if: { $bind: "loaded" }, then: "app-loaded", else: null },
  },
  [
    {
      when: { $not: { $bind: "loaded" } },
      el: "div",
      props: { className: "text-text-muted text-sm", "data-testid": "app-loading" },
      children: [text("Loading...")],
    },
    {
      when: { $bind: "loaded" },
      fragment: [
        {
          when: { $bind: "mobileMenuOpen" },
          el: "button",
          props: {
            type: "button",
            className: "fixed inset-0 bg-black/80 z-40 lg:hidden w-full h-full cursor-default",
            onClick: { $action: "closeMobileMenu" },
            "aria-label": "Close menu",
          },
        },
        { c: "Sidebar", props: SIDEBAR_PROPS },
        { c: "MainContent", props: MAIN_CONTENT_PROPS },
        {
          when: { $bind: "showShortcuts" },
          fragment: [
            {
              c: "KeyboardShortcutsModal",
              props: { onClose: { $action: "closeShortcuts" } },
            },
          ],
        },
      ],
    },
  ]
);

export const HOME_PAGE: SduiPage = {
  id: "home",
  version: 1,
  title: "do-web-doc-resolver",
  root: HOME_PAGE_ROOT,
};
