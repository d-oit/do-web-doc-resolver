"use client";

import { useEffect, useRef } from "react";
import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { SHORTCUT_ITEMS, SHORTCUTS_MODAL_NODE } from "@/lib/sdui/descriptors/shortcuts-modal";

interface KeyboardShortcutsModalProps {
  onClose: () => void;
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export function KeyboardShortcutsModal({ onClose }: KeyboardShortcutsModalProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previouslyFocusedElementRef = useRef<HTMLElement | null>(null);
  const modalContainerRef = useRef<HTMLDivElement>(null);

  // Focus preservation and restoration
  useEffect(() => {
    if (typeof document !== "undefined") {
      const active = document.activeElement;
      if (active instanceof HTMLElement) {
        previouslyFocusedElementRef.current = active;
      }
    }

    closeButtonRef.current?.focus();

    return () => {
      previouslyFocusedElementRef.current?.focus();
    };
  }, []);

  // Trap focus inside the modal and handle Escape key
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === "Tab") {
        if (!modalContainerRef.current) return;

        const focusableElements = modalContainerRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );

        if (focusableElements.length === 0) return;

        const elements = Array.from(focusableElements);
        const firstElement = elements.at(0);
        const lastElement = elements.at(-1);

        if (e.shiftKey) {
          if (document.activeElement === firstElement) {
            lastElement?.focus();
            e.preventDefault();
          }
        } else {
          if (document.activeElement === lastElement) {
            firstElement?.focus();
            e.preventDefault();
          }
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <SduiNodeRenderer
      node={SHORTCUTS_MODAL_NODE}
      components={COMPONENTS}
      runtime={{
        state: { shortcuts: SHORTCUT_ITEMS },
        refs: {
          closeButton: closeButtonRef,
          modalContainer: modalContainerRef,
        },
        actions: {
          close: onClose,
          stopPropagation: (event: unknown) => {
            (event as { stopPropagation?: () => void } | undefined)?.stopPropagation?.();
          },
        },
      }}
    />
  );
}
