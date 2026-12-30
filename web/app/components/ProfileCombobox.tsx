// biome-ignore-all lint/correctness/useQwikValidLexicalScope: Profile combobox handlers are not Qwik $() scopes.
"use client";

import { useState, useRef, useEffect, KeyboardEvent, useId } from "react";
import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { PROFILE_COMBOBOX_NODE } from "@/lib/sdui/descriptors/profile-combobox";
import { toBool } from "@/lib/sdui/helpers";

interface Option {
  id: string;
  label: string;
  description?: string;
}

interface ProfileComboboxProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: Option[];
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export default function ProfileCombobox({
  id: providedId,
  value,
  onChange,
  options,
}: ProfileComboboxProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const generatedId = useId();
  const id = providedId || generatedId;
  const listboxId = `listbox-${id}`;

  const selectedOption = options.find((o) => o.id === value);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (open) {
      const selectedIndex = options.findIndex((o) => o.id === value);
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    }
  }, [open, options, value]);

  const handleOpen = () => {
    setOpen(true);
  };

  const handleClose = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleSelect = (idValue: string) => {
    onChange(idValue);
    handleClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleOpen();
      }
      return;
    }

    switch (e.key) {
      case "Escape":
        e.preventDefault();
        handleClose();
        break;
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % options.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
        break;
      case "Home":
        e.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        e.preventDefault();
        setActiveIndex(options.length - 1);
        break;
      case "Enter":
      case " ": {
        e.preventDefault();
        const option = options[activeIndex];
        if (activeIndex >= 0 && option) {
          handleSelect(option.id);
        }
        break;
      }
      case "Tab":
        setOpen(false);
        break;
    }
  };

  // Focus the active option button when activeIndex changes and list is open
  useEffect(() => {
    if (open && activeIndex >= 0 && listboxRef.current) {
      const buttons = listboxRef.current.querySelectorAll("button");
      (buttons[activeIndex] as HTMLElement)?.focus();
    }
  }, [activeIndex, open]);

  const projectedOptions = options.map((option, index) => ({
    ...option,
    optionId: `${listboxId}-option-${option.id}`,
    isSelected: option.id === value,
    isActive: index === activeIndex,
    className:
      `w-full px-3 py-2 text-left hover:bg-accent hover:text-background transition-colors flex flex-col focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 focus:bg-accent focus:text-background ` +
      (option.id === value ? "bg-[#222] text-accent " : "text-foreground ") +
      (index === activeIndex ? "ring-inset ring-2 ring-accent" : ""),
  }));

  return (
    <SduiNodeRenderer
      node={PROFILE_COMBOBOX_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          id,
          listboxId,
          open,
          selectedLabel: selectedOption?.label || "Select profile...",
          options: projectedOptions,
        },
        refs: {
          container: containerRef,
          trigger: triggerRef,
          listbox: listboxRef,
        },
        helpers: { toBool },
        actions: {
          toggle: () => {
            if (open) {
              handleClose();
            } else {
              handleOpen();
            }
          },
          handleKeyDown: (event: unknown) => {
            handleKeyDown(event as KeyboardEvent);
          },
          selectOption: (optionId: unknown) => {
            handleSelect(String(optionId));
          },
        },
      }}
    />
  );
}
