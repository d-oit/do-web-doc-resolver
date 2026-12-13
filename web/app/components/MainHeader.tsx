"use client";

import Link from "next/link";
import { APP_VERSION } from "@/lib/version";

interface MainHeaderProps {
  setMobileMenuOpen(open: boolean): void;
  mobileMenuOpen: boolean;
  onShowShortcuts: () => void;
}

export function MainHeader(props: MainHeaderProps) {
  function handleMenuOpen() {
    props.setMobileMenuOpen(true);
  }

  return (
    <header className="border-b-2 border-border-muted p-2 flex items-center justify-between min-h-[44px]">
      <div className="flex items-center gap-2">
        {/* Hamburger menu - mobile only */}
        <button
          onClick={handleMenuOpen}
          className="lg:hidden p-2 text-text-muted hover:text-foreground min-h-[44px] min-w-[44px] flex items-center justify-center focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
          aria-label="Open menu"
          aria-expanded={props.mobileMenuOpen}
          aria-controls="sidebar-navigation"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <span className="text-[11px] text-text-muted">do-web-doc-resolver</span>
        <span
          className="text-[10px] text-text-dim border border-border-muted px-1 leading-4"
          data-testid="app-version"
          title={`do-web-doc-resolver v${APP_VERSION}`}
        >
          v{APP_VERSION}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={props.onShowShortcuts}
          className="text-[11px] text-text-muted hover:text-accent min-h-[44px] flex items-center px-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
          aria-label="Show keyboard shortcuts"
        >
          Shortcuts
        </button>
        <Link href="/help" className="text-[11px] text-text-muted hover:text-accent min-h-[44px] flex items-center px-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2">
          Help
        </Link>
      </div>
    </header>
  );
}
