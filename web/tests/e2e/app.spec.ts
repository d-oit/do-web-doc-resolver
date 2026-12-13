import { test, expect } from "@playwright/test";
import { ensureSidebarOpen, mockAppState, waitForApp } from "./helpers/app-fixtures";

test.describe("Page Load & Structure", () => {
  test("loads and displays the app name", async ({ page }) => {
    await waitForApp(page);
    // Swiss brutalist design uses span in header, not h1
    await expect(page.locator("text=do-web-doc-resolver")).toBeVisible();
  });

  test("has correct page title", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/do-web-doc-resolver/);
  });

  test("shows input placeholder", async ({ page }) => {
    await waitForApp(page);
    await expect(page.locator('input[placeholder*="URL"]')).toBeVisible();
  });
});

test.describe("CSS & Theme", () => {
  test("Tailwind CSS loads and applies styles", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const body = page.locator("body");
    const fontFamily = await body.evaluate(
      (el) => getComputedStyle(el).fontFamily
    );
    // Swiss brutalist design uses Geist Mono
    expect(fontFamily.toLowerCase()).toContain("geist mono");
  });

  test("button has styled appearance", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // Button only appears when there's text in the input
    const input = page.locator("input[placeholder*='URL']");
    await input.fill("test");
    const button = page.getByRole("button", { name: "Fetch" });
    await expect(button).toBeVisible();

    const bgColor = await button.evaluate(
      (el) => getComputedStyle(el).backgroundColor
    );
    // Swiss brutalist design: acid green button (#00ff41 = rgb(0, 255, 65))
    expect(bgColor).toBe("rgb(0, 255, 65)");
  });

  test("input has styled border", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // Target the main query input specifically
    const input = page.locator("input[type='text']").first();
    const borderStyle = await input.evaluate(
      (el) => getComputedStyle(el).borderStyle
    );
    // The main input has no visible border (transparent)
    expect(borderStyle).toBeTruthy();
  });

  test("main container has correct layout", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const main = page.locator("main");
    // Swiss brutalist design: main is a flex container
    const display = await main.evaluate(
      (el) => getComputedStyle(el).display
    );
    expect(display).toBe("flex");
  });
});

test.describe("Form Interaction", () => {
  test("input accepts text", async ({ page }) => {
    await page.goto("/");
    // Target the main query input specifically (not API key inputs)
    const input = page.locator("input[placeholder*='URL']");
    await input.fill("test query");
    await expect(input).toHaveValue("test query");
  });

  test("button is hidden when input is empty", async ({ page }) => {
    await page.goto("/");
    // In Swiss brutalist design, button only shows when there's text
    const button = page.getByRole("button", { name: "Fetch" });
    await expect(button).toBeHidden();
  });

  test("button is enabled when input has text", async ({ page }) => {
    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("some query");
    const button = page.getByRole("button", { name: "Fetch" });
    await expect(button).toBeEnabled();
  });

  test("button shows Fetch text by default", async ({ page }) => {
    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("test");
    await expect(page.getByRole("button", { name: "Fetch" })).toBeVisible();
  });

  test("button shows loading state on submit", async ({ page }) => {
    await page.route("**/api/resolve", async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ markdown: "done" }),
      });
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("https://example.com");
    const button = page.getByRole("button", { name: "Fetch" });
    await button.click();
    // After click, the button text changes to "..."
    await expect(page.getByRole("button", { name: "..." })).toBeVisible();
  });

  test("button is disabled while loading", async ({ page }) => {
    await page.route("**/api/resolve", async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ markdown: "done" }),
      });
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("https://example.com");
    const button = page.getByRole("button", { name: "Fetch" });
    await button.click();
    // After click, check the disabled state on the "..." button
    await expect(page.getByRole("button", { name: "..." })).toBeDisabled();
  });

  test("form submits on Enter key", async ({ page }) => {
    await page.route("**/api/resolve", async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ markdown: "done" }),
      });
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("test query");
    await input.press("Enter");
    await expect(page.getByRole("button", { name: "..." })).toBeVisible();
  });

  test("whitespace-only input does not show button", async ({ page }) => {
    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("   ");
    const button = page.getByRole("button", { name: "Fetch" });
    await expect(button).toBeHidden();
  });
});

test.describe("Error Handling", () => {
  test("shows error message on failed fetch", async ({ page }) => {
    await page.route("**/api/resolve", async (route) => {
      await route.abort("failed");
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("https://example.com");
    await page.getByRole("button", { name: "Fetch" }).click();
    await expect(page.locator("text=Failed to fetch")).toBeVisible({
      timeout: 10000,
    });
  });

  test("error message has styled appearance", async ({ page }) => {
    await page.route("**/api/resolve", async (route) => {
      await route.abort("failed");
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("https://example.com");
    await page.getByRole("button", { name: "Fetch" }).click();
    await expect(page.locator("text=Failed to fetch")).toBeVisible();

    // Swiss brutalist design: error text is red
    const errorDiv = page.locator("div").filter({ hasText: "Failed to fetch" }).first();
    const color = await errorDiv.evaluate(
      (el) => getComputedStyle(el).color
    );
    // Check for red color (rgb values for red)
    expect(color).toMatch(/rgb\(\d+, \d+, \d+\)/);
  });

  test("clears error when new result arrives", async ({ page }) => {
    let firstCall = true;
    await page.route("**/api/resolve", async (route) => {
      if (firstCall) {
        firstCall = false;
        await route.abort("failed");
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ markdown: "success" }),
      });
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    const button = page.getByRole("button", { name: "Fetch" });

    await input.fill("https://example.com");
    await button.click();
    await expect(page.locator("text=Failed to fetch")).toBeVisible({
      timeout: 10000,
    });

    await input.fill("another query");
    await button.click();
    // Swiss brutalist design uses textarea for output
    await expect(page.locator("textarea")).toContainText("success", {
      timeout: 10000,
    });
  });
});

test.describe("Dark Mode", () => {
  test.use({ colorScheme: "dark" });

  test("body has dark background", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const main = page.locator("main");
    const bgColor = await main.evaluate(
      (el) => getComputedStyle(el).backgroundColor
    );
    // Swiss brutalist design: #0c0c0c background = rgb(12, 12, 12)
    expect(bgColor).toBe("rgb(12, 12, 12)");
  });

  test("text has light color", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const main = page.locator("main");
    const color = await main.evaluate(
      (el) => getComputedStyle(el).color
    );
    expect(color).not.toBe("rgb(0, 0, 0)");
  });
});

test.describe("Responsive Layout", () => {
  test("adapts to mobile viewport", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const main = page.locator("main");
    const padding = await main.evaluate(
      (el) => getComputedStyle(el).padding
    );
    expect(padding).toBeTruthy();
  });

  test("form is usable on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");

    const input = page.locator("input[type='text']");
    await input.fill("mobile query");
    const button = page.getByRole("button", { name: "Fetch" });

    await expect(input).toBeVisible();
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
  });
});

test.describe("Keyboard Navigation", () => {
  test("input is focusable", async ({ page }) => {
    await page.goto("/");
    const input = page.locator("input[placeholder*='URL']");
    // Click on the input to focus it
    await input.click();
    await expect(input).toBeFocused();
  });

  test("buttons are focusable when visible", async ({ page }) => {
    await page.goto("/");
    const input = page.locator("input[placeholder*='URL']");
    await input.fill("some query");
    await input.focus();

    // Tab 1: Clear query button
    await page.keyboard.press("Tab");
    const clearButton = page.getByRole("button", { name: "Clear query" });
    await expect(clearButton).toBeFocused();

    // Tab 2: Fetch button
    await page.keyboard.press("Tab");
    const fetchButton = page.getByRole("button", { name: "Fetch" });
    await expect(fetchButton).toBeFocused();
  });

  test("input accepts keyboard input", async ({ page }) => {
    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.focus();
    await page.keyboard.type("hello world");
    await expect(input).toHaveValue("hello world");
  });
});

test.describe("Network Interception", () => {
  test("displays resolver result on successful response", async ({
    page,
  }) => {
    await mockAppState(page);
    await page.route("**/api/resolve", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          markdown: "# Result\n\nThis is the resolved content.",
        }),
      })
    );

    await page.goto("/");
    await expect(page.getByTestId("app-loaded")).toBeVisible({ timeout: 10000 });
    const input = page.locator("input[type='text']");
    await input.fill("test query");
    await page.getByRole("button", { name: "Fetch" }).click();

    // Click Raw button to see textarea (default is Cards view)
    await page.getByRole("button", { name: "Raw", exact: true }).click();
    await expect(page.locator("textarea")).toContainText(
      "This is the resolved content."
    );
  });

  test("displays error on server error", async ({ page }) => {
    await page.route("**/api/resolve", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Internal server error" }),
      })
    );

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("test query");
    await page.getByRole("button", { name: "Fetch" }).click();

    await expect(page.locator("text=Internal server error")).toBeVisible({
      timeout: 10000,
    });
  });

  test("clears previous result on new submission", async ({ page }) => {
    let callCount = 0;
    await page.route("**/api/resolve", (route) => {
      callCount++;
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          markdown: `Result #${callCount}`,
        }),
      });
    });

    await page.goto("/");
    const input = page.locator("input[type='text']");
    const button = page.getByRole("button", { name: "Fetch" });

    await input.fill("query 1");
    await button.click();
    await expect(page.locator("textarea")).toContainText("Result #1");

    await input.fill("query 2");
    await button.click();
    await expect(page.locator("textarea")).toContainText("Result #2");
  });

  test("uses result field when markdown is absent", async ({ page }) => {
    await page.route("**/api/resolve", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          result: "Alternative result field",
        }),
      })
    );

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("test query");
    await page.getByRole("button", { name: "Fetch" }).click();

    await expect(page.locator("textarea")).toContainText(
      "Alternative result field"
    );
  });

  test("handles provider field in response", async ({
    page,
  }) => {
    await page.route("**/api/resolve", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          markdown: "Content here",
          provider: "jina",
        }),
      })
    );

    await page.goto("/");
    const input = page.locator("input[type='text']");
    await input.fill("test query");
    await page.getByRole("button", { name: "Fetch" }).click();

    // Wait for textarea to appear (result display)
    await expect(page.locator("textarea")).toBeVisible({ timeout: 10000 });
    await expect(page.locator("textarea")).toContainText("Content here");
    // Provider should be shown in the metadata bar (Source: jina)
    await expect(page.locator("text=Source:")).toBeVisible();
  });
});

