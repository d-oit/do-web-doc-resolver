// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Sidebar handlers are not Qwik $() scopes.
"use client";

import { useState } from "react";
import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import ProfileCombobox from "@/app/components/ProfileCombobox";
import History, { HistoryEntry } from "@/app/components/History";
import { ApiKeys } from "@/lib/keys";
import { PROVIDERS, PROFILES, ProfileId, profileProviderIds } from "@/app/constants";
import { SIDEBAR_NODE } from "@/lib/sdui/descriptors/sidebar";

interface SidebarProps {
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  mobileMenuOpen: boolean;
  setMobileMenuOpen: (open: boolean) => void;
  profile: ProfileId;
  setProfile: (profile: ProfileId) => void;
  selectedProviders: string[];
  setSelectedProviders: (providers: string[] | ((prev: string[]) => string[])) => void;
  maxChars: number;
  setMaxChars: (chars: number) => void;
  skipCache: boolean;
  setSkipCache: (skip: boolean) => void;
  deepResearch: boolean;
  setDeepResearch: (deep: boolean) => void;
  apiKeysOpen: boolean;
  setApiKeysOpen: (open: boolean) => void;
  apiKeys: ApiKeys;
  handleKeyChange: (key: keyof ApiKeys, value: string) => void;
  handleProviderToggle: (id: string) => void;
  isProviderAvailable: (id: string) => boolean;
  activeProviders: string[];
  mistralActive: boolean;
  keySource: Record<string, string>;
  handleHistoryLoad: (entry: HistoryEntry) => void;
  isCustomSelection: boolean;
}

const COMPONENTS: SduiComponentRegistry = {
  ...BASE_COMPONENTS,
  ProfileCombobox,
  History,
};

export default function Sidebar({
  sidebarOpen,
  setSidebarOpen,
  mobileMenuOpen,
  setMobileMenuOpen,
  profile,
  setProfile,
  selectedProviders,
  setSelectedProviders,
  maxChars,
  setMaxChars,
  skipCache,
  setSkipCache,
  deepResearch,
  setDeepResearch,
  apiKeysOpen,
  setApiKeysOpen,
  apiKeys,
  handleKeyChange,
  handleProviderToggle,
  isProviderAvailable,
  activeProviders,
  mistralActive,
  keySource,
  handleHistoryLoad,
  isCustomSelection,
}: SidebarProps) {
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});

  const toggleKeyVisibility = (id: string) => {
    setVisibleKeys((prev) => {
      const next = new Map(Object.entries(prev));
      next.set(id, !next.get(id));
      return Object.fromEntries(next);
    });
  };

  const providers = PROVIDERS.map((provider) => {
    const available = isProviderAvailable(provider.id);
    const isActive = activeProviders.includes(provider.id);
    const profileProviders = profileProviderIds(profile, keySource.scrim_search === "server");
    const isInProfile = profileProviders.includes(provider.id);
    const isManual = selectedProviders.includes(provider.id);
    const needsKey = !provider.free && !available;
    const scrimOff = provider.id === "scrim_search" && !available;
    const showHint =
      needsKey || (provider.id === "duckduckgo" && mistralActive) || scrimOff;

    let buttonClasses =
      "px-2 py-1 text-[10px] border-2 transition-colors min-h-[36px] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 ";
    if (isActive) {
      if (isManual) {
        buttonClasses += "bg-accent text-background border-accent font-bold";
      } else {
        buttonClasses += "border-accent text-accent";
      }
    } else if (isInProfile) {
      buttonClasses += "border-dashed border-accent/40 text-text-muted";
    } else {
      buttonClasses +=
        "bg-transparent text-text-dim border-border-muted hover:border-border-strong";
    }

    return {
      id: provider.id,
      label: provider.label,
      isActive,
      isInProfile,
      isManual,
      needsKey,
      showHint,
      available,
      buttonClasses,
    };
  });

  const keyProviders = PROVIDERS.filter((p) => !p.free).map((provider) => {
    const key = `${provider.id}_api_key` as keyof ApiKeys;
    const value = Object.entries(apiKeys).find(([entryKey]) => entryKey === key)?.[1] || "";
    const source = keySource[provider.sourceKey || provider.id];
    return {
      id: provider.id,
      label: provider.label,
      value,
      hasServer: source === "server",
      showServerTag: source === "server" && !value,
      isVisible: !!Object.entries(visibleKeys).find(([entryKey]) => entryKey === key)?.[1],
      hasValue: !!value,
    };
  });

  return (
    <SduiNodeRenderer
      node={SIDEBAR_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          sidebarOpen,
          mobileMenuOpen,
          profile,
          isCustomSelection,
          selectedCount: selectedProviders.length,
          maxChars,
          skipCache,
          deepResearch,
          apiKeysOpen,
          providers,
          keyProviders,
        },
        helpers: {
          profileOptions: () =>
            PROFILES.map((p) => ({
              id: p.id,
              label: p.label,
              description: p.providers.join(", "),
            })),
          kiloChars: (value: unknown) => (Number(value ?? 0) / 1000).toFixed(0),
        },
        actions: {
          toggleSidebarOpen: () => {
            setSidebarOpen(!sidebarOpen);
          },
          closeMobileMenu: () => {
            setMobileMenuOpen(false);
          },
          selectProfile: (p: unknown) => {
            setProfile(p as ProfileId);
            setSelectedProviders([]);
          },
          setMaxCharsFromEvent: (event: unknown) => {
            const target = (event as { target?: { value?: string } } | undefined)?.target;
            setMaxChars(parseInt(target?.value ?? "8000", 10));
          },
          setSkipCacheFromEvent: (event: unknown) => {
            const target = (event as { target?: { checked?: boolean } } | undefined)?.target;
            setSkipCache(Boolean(target?.checked));
          },
          setDeepResearchFromEvent: (event: unknown) => {
            const target = (event as { target?: { checked?: boolean } } | undefined)?.target;
            setDeepResearch(Boolean(target?.checked));
          },
          toggleProvider: (id: unknown) => {
            const providerId = String(id);
            if (!isProviderAvailable(providerId)) {
              setApiKeysOpen(true);
              return;
            }
            handleProviderToggle(providerId);
          },
          toggleApiKeys: () => {
            setApiKeysOpen(!apiKeysOpen);
          },
          changeKeyFromEvent: (providerId: unknown, event: unknown) => {
            const target = (event as { target?: { value?: string } } | undefined)?.target;
            handleKeyChange(
              `${String(providerId)}_api_key` as keyof ApiKeys,
              target?.value ?? ""
            );
          },
          toggleKeyVisibility: (providerId: unknown) => {
            toggleKeyVisibility(String(providerId));
          },
          handleHistoryLoad: (entry: unknown) => {
            handleHistoryLoad(entry as HistoryEntry);
          },
        },
      }}
    />
  );
}
