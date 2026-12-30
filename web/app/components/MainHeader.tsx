"use client";

import { SduiNodeRenderer, type SduiComponentRegistry } from "@/app/components/SduiRenderer";
import { BASE_COMPONENTS } from "@/app/components/SduiKit";
import { MAIN_HEADER_NODE } from "@/lib/sdui/descriptors/main-header";
import { APP_VERSION } from "@/lib/version";

interface MainHeaderProps {
  setMobileMenuOpen(open: boolean): void;
  mobileMenuOpen: boolean;
  onShowShortcuts: () => void;
}

const COMPONENTS: SduiComponentRegistry = BASE_COMPONENTS;

export function MainHeader(props: MainHeaderProps) {
  return (
    <SduiNodeRenderer
      node={MAIN_HEADER_NODE}
      components={COMPONENTS}
      runtime={{
        state: {
          mobileMenuOpen: props.mobileMenuOpen,
          appVersion: APP_VERSION,
        },
        actions: {
          openMobileMenu: () => {
            props.setMobileMenuOpen(true);
          },
          showShortcuts: () => {
            props.onShowShortcuts();
          },
        },
      }}
    />
  );
}
