import { expect, type Page } from "@playwright/test";

// Helper to mock UI state and key-status APIs for consistent test state
export async function mockAppState(page: Page): Promise<void> {
  await page.route("**/api/key-status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ exa: false, serper: false, tavily: false, firecrawl: false, mistral: false }),
    });
  });

  await page.route("**/api/ui-state", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sidebarCollapsed: false,
          showApiKeys: false,
          showAdvanced: false,
          activeProfile: "free",
          selectedProviders: [],
          maxChars: 8000,
          skipCache: false,
          deepResearch: false,
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
}

// Helper to wait for app to be fully loaded (async state initialization)
export async function waitForApp(page: Page): Promise<void> {
  await mockAppState(page);
  await page.goto("/");
  await expect(page.getByTestId("app-loaded")).toBeVisible({ timeout: 10000 });
}

// Helper to ensure sidebar is open on mobile/tablet viewports
export async function ensureSidebarOpen(page: Page): Promise<void> {
  const isMobile = (page.viewportSize()?.width || 0) < 1024;
  if (isMobile) {
    const backdrop = page.locator("button.fixed.inset-0.bg-black\\/80, div.fixed.inset-0.bg-black\\/80");
    const menuButton = page.getByRole("button", { name: "Open menu" });

    // Check if backdrop is visible (meaning menu is already open)
    const backdropVisible = await backdrop.isVisible();
    if (!backdropVisible) {
      await menuButton.click();
      await expect(backdrop).toBeVisible();
    }
  }
}

// Helper to scope locators to the history panel
export function historyPanel(page: Page) {
  return page.locator("#history-panel");
}
