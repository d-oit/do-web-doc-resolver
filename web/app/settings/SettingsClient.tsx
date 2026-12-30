// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Settings handlers are not Qwik $() scopes.
"use client";

import { useState, useEffect, useMemo } from "react";
import { SduiRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { loadApiKeys, saveApiKeys, type ApiKeys } from "@/lib/keys";
import { SETTINGS_KEY_FIELDS } from "@/lib/sdui/descriptors/settings-page";
import type { SduiPage } from "@/lib/sdui/types";

type KeyStatus = Record<string, boolean>;

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export default function SettingsClient({ descriptor }: { descriptor: SduiPage }) {
  const [apiKeys, setApiKeys] = useState<ApiKeys>(() => {
    if (typeof window === "undefined") return {};
    return loadApiKeys();
  });
  const [keyStatus, setKeyStatus] = useState<KeyStatus>({});
  const [saved, setSaved] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    fetch("/api/key-status")
      .then((res) => res.json())
      .then(setKeyStatus)
      .catch(() => {});
  }, []);

  const persistKeys = (newKeys: ApiKeys) => {
    // In-memory only: keys are never written to localStorage or the server.
    saveApiKeys(newKeys);
  };

  const handleKeyChange = (key: string, value: string) => {
    const newKeys = { ...apiKeys, [key]: value || undefined };
    setApiKeys(newKeys);
    persistKeys(newKeys);
    setSaved(true);
    setTimeout(() => {
      setSaved(false);
    }, 1000);
  };

  const clearKey = (key: string) => {
    const newKeys = Object.fromEntries(
      Object.entries(apiKeys).filter(([entryKey]) => entryKey !== key)
    ) as ApiKeys;
    setApiKeys(newKeys);
    persistKeys(newKeys);
  };

  const toggleKeyVisibility = (key: string) => {
    setVisibleKeys((prev) => {
      const next = new Map(Object.entries(prev));
      next.set(key, !next.get(key));
      return Object.fromEntries(next);
    });
  };

  const fields = useMemo(
    () =>
      SETTINGS_KEY_FIELDS.map((field) => {
        const value = apiKeys[field.key as keyof ApiKeys] || "";
        return {
          ...field,
          value,
          localHasKey: !!value,
          serverHasKey: !!keyStatus[field.provider],
          isVisible: !!visibleKeys[field.key],
        };
      }),
    [apiKeys, keyStatus, visibleKeys]
  );

  return (
    <SduiRenderer
      page={descriptor}
      components={COMPONENTS}
      runtime={{
        state: { fields, saved },
        actions: {
          changeKeyFromEvent: (key: unknown, event: unknown) => {
            const target = (event as { target?: { value?: string } } | undefined)?.target;
            handleKeyChange(String(key), target?.value ?? "");
          },
          clearKey: (key: unknown) => {
            clearKey(String(key));
          },
          toggleKeyVisibility: (key: unknown) => {
            toggleKeyVisibility(String(key));
          },
        },
      }}
    />
  );
}
