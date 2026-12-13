/* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect, playwright/no-skipped-test */
import { test, expect } from "@playwright/test";
import { ensureSidebarOpen, mockAppState, waitForApp } from "./helpers/app-fixtures";

test.describe("Security Headers", () => {
  test("response has X-Content-Type-Options", async ({ page }) => {
    // Security headers are only set by Vercel in production
    test.skip(!!process.env.BASE_URL?.includes("localhost"), "Security headers only apply to production");

    const response = await page.goto("/");
    const headers = response?.headers();
    expect(headers?.["x-content-type-options"]).toBe("nosniff");
  });

  test("response has X-Frame-Options", async ({ page }) => {
    // Security headers are only set by Vercel in production
    test.skip(!!process.env.BASE_URL?.includes("localhost"), "Security headers only apply to production");

    const response = await page.goto("/");
    const headers = response?.headers();
    expect(headers?.["x-frame-options"]).toBe("DENY");
  });
});

test.describe("Navigation", () => {
  test("home page has header with app name", async ({ page }) => {
    await page.goto("/");
    // Swiss brutalist design has a header div, not nav
    await expect(page.locator("text=do-web-doc-resolver")).toBeVisible();
  });

  test("header has link to help page", async ({ page }) => {
    await page.goto("/");
    const helpLink = page.locator('a[href="/help"]');
    await expect(helpLink).toBeVisible();
    await expect(helpLink).toContainText("Help");
  });

  test("clicking help link navigates to /help", async ({ page }) => {
    await page.goto("/");
    await page.locator('a[href="/help"]').click();
    await expect(page).toHaveURL(/\/help/);
    await expect(page.locator("h1")).toContainText("Help");
  });
});

test.describe("Collapsible Sidebar", () => {
  test("sidebar is visible by default", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    const isMobile = (page.viewportSize()?.width || 0) < 1024;
    if (!isMobile) {
      await expect(page.getByTestId("sidebar-toggle")).toBeVisible();
    }
    await expect(page.locator("text=Configuration").filter({ visible: true })).toBeVisible();
    await expect(page.locator("label").filter({ hasText: "Profile" })).toBeVisible();
  });

  test("sidebar collapses when clicking Configuration header", async ({ page }) => {
    const isMobile = (page.viewportSize()?.width || 0) < 1024;
    if (isMobile) {
      test.skip(true, "Collapsing sidebar is desktop-only");
    }
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await expect(page.locator("label").filter({ hasText: "Profile" })).toBeVisible();
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.locator("label").filter({ hasText: "Profile" })).toBeHidden();
  });

  test("sidebar expands when clicking Configuration header again", async ({ page }) => {
    const isMobile = (page.viewportSize()?.width || 0) < 1024;
    if (isMobile) {
      test.skip(true, "Expanding sidebar is desktop-only");
    }
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.locator("label").filter({ hasText: "Profile" })).toBeHidden();
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.locator("label").filter({ hasText: "Profile" })).toBeVisible();
  });

  test("toggle label shows correct text", async ({ page }) => {
    const isMobile = (page.viewportSize()?.width || 0) < 1024;
    if (isMobile) {
      test.skip(true, "Collapsible labels are desktop-only");
    }
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await expect(page.getByTestId("sidebar-toggle").locator("text=Hide")).toBeVisible();
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.getByTestId("sidebar-toggle").locator("text=Show")).toBeVisible();
  });

  test("Keys link is visible in sidebar header", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    const keysLink = page.locator('a[href="/settings"]').filter({ visible: true });
    await expect(keysLink).toBeVisible();
    await expect(keysLink).toContainText("Keys");
  });

  test("Keys link navigates to settings", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await page.locator('a[href="/settings"]').filter({ visible: true }).click();
    await expect(page).toHaveURL(/\/settings/);
  });

  test("mobile close button closes sidebar on mobile", async ({ page }) => {
    const isMobile = (page.viewportSize()?.width || 0) < 1024;
    if (!isMobile) {
      test.skip(true, "Mobile close button test only runs on mobile/tablet viewports");
    }
    await waitForApp(page);
    await ensureSidebarOpen(page);

    // Sidebar should be open and its close button should be visible
    const closeBtn = page.getByRole("button", { name: "Close configuration" });
    await expect(closeBtn).toBeVisible();

    // Clicking close button should close the menu
    await closeBtn.click();

    // The configuration options should now be hidden
    await expect(page.locator("#sidebar-navigation")).toHaveClass(/.*-translate-x-full.*/);
  });
});

test.describe("Collapsible API Keys", () => {
  test("API Keys section is collapsed by default", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await expect(page.getByTestId("api-keys-toggle")).toBeVisible();
    await expect(page.locator("label").filter({ hasText: "Serper" })).toBeHidden();
  });

  test("API Keys section expands on click", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await page.getByTestId("api-keys-toggle").click();
    await expect(page.locator("label").filter({ hasText: "Serper" })).toBeVisible();
    await expect(page.locator("label").filter({ hasText: "Tavily" })).toBeVisible();
  });

  test("API Keys section collapses on second click", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    await page.getByTestId("api-keys-toggle").click();
    await expect(page.locator("label").filter({ hasText: "Serper" })).toBeVisible();
    await page.getByTestId("api-keys-toggle").click();
    await expect(page.locator("label").filter({ hasText: "Serper" })).toBeHidden();
  });
});

test.describe("Profile Provider Indicators", () => {
  test("profile providers are shown as active by default", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    // Free profile is default: exa_mcp (DuckDuckGo may be disabled if Mistral is active)
    // Exa MCP should have the active style (green border)
    const exaButton = page.locator("button").filter({ hasText: "Exa MCP" });

    // Check green border color (rgb(0, 255, 65) = #00ff41)
    const exaBorder = await exaButton.evaluate((el) => getComputedStyle(el).borderColor);
    expect(exaBorder).toContain("rgb(0, 255, 65)");
  });

  test("profile status text shows provider count", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    // Free profile shows exa_mcp, may or may not show DuckDuckGo depending on Mistral gating
    await expect(page.locator("text=Using free profile")).toBeVisible();
  });

  test("clicking a provider switches to custom selection", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    // Click Exa MCP (free, always available) to toggle it off the profile
    await page.locator("button").filter({ hasText: "Exa MCP" }).click();
    // Status should change to custom selection
    await expect(page.locator("text=selected")).toBeVisible();
  });

  test("manual selection overrides profile display", async ({ page }) => {
    await waitForApp(page);
    await ensureSidebarOpen(page);
    // Click Exa MCP (free, always available) to manually toggle
    const exaButton = page.locator("button").filter({ hasText: "Exa MCP" });
    await exaButton.click();
    // After manual click, button style changes (either selected or deselected)
    // Check that the button is no longer in the default profile-active state
    const bgColor = await exaButton.evaluate((el) => getComputedStyle(el).backgroundColor);
    // Should be either solid green (selected) or transparent (deselected)
    expect(bgColor === "rgb(0, 255, 65)" || bgColor === "rgba(0, 0, 0, 0)").toBe(true);
  });
});

test.describe("Help Page", () => {
  test("loads and displays heading", async ({ page }) => {
    await page.goto("/help");
    await expect(page.locator("h1")).toContainText("Help");
  });

  test("shows URL cascade section", async ({ page }) => {
    await page.goto("/help");
    await expect(page.getByRole("heading", { name: "For URLs" })).toBeVisible();
  });

  test("shows query cascade section", async ({ page }) => {
    await page.goto("/help");
    await expect(page.getByRole("heading", { name: "For Queries" })).toBeVisible();
  });

  test("shows troubleshooting section", async ({ page }) => {
    await page.goto("/help");
    await expect(page.getByRole("heading", { name: "Troubleshooting" })).toBeVisible();
    await expect(page.locator("text=Failed to fetch")).toBeVisible();
  });

  test("shows FAQ section", async ({ page }) => {
    await page.goto("/help");
    await expect(page.getByRole("heading", { name: "FAQ", exact: true })).toBeVisible();
    await expect(page.locator("text=What is this?")).toBeVisible();
    await expect(page.locator("text=Do I need an API key?")).toBeVisible();
    await expect(page.locator("text=configuration panel")).toBeVisible();
  });

  test("has back link to home", async ({ page }) => {
    await page.goto("/help");
    const backLink = page.locator('a[href="/"]').first();
    await expect(backLink).toBeVisible();
    await backLink.click();
    await expect(page.getByTestId("app-loaded")).toBeVisible();
    await expect(page).toHaveURL("/");
  });

  test("help page CSS loads correctly", async ({ page }) => {
    await page.goto("/help");
    await page.waitForLoadState("domcontentloaded");
    const main = page.locator("main");
    const fontFamily = await main.evaluate(
      (el) => getComputedStyle(el).fontFamily
    );
    // Swiss brutalist design uses Geist Mono
    expect(fontFamily.toLowerCase()).toContain("geist mono");
  });
});
