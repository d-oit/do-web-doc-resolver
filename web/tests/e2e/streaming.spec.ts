import { test, expect } from "@playwright/test";
import { mockAppState } from "./helpers/app-fixtures";

test.describe("Streaming cascade UI", () => {
  test("shows per-provider progress and renders streamed results", async ({ page }) => {
    let sentStreamFlag: boolean | undefined;
    const markdown =
      "Title: Streamed Result\nURL: https://example.com/streamed\n\nHighlights:\nProgressive snippet.";
    const events = [
      { event: "provider_start", provider: "tavily", paid: true },
      { event: "provider_result", provider: "tavily", ok: false, latencyMs: 1200, paid: true },
      { event: "provider_start", provider: "wikipedia", paid: false },
      { event: "provider_result", provider: "wikipedia", ok: true, latencyMs: 240, paid: false },
      { event: "content", provider: "wikipedia", markdown },
      {
        event: "final",
        markdown,
        provider: "wikipedia",
        quality: { score: 82 },
        budget: { attempts: 2, paidAttempts: 1, elapsedMs: 1440, stopReason: null },
        cache_hit: false,
      },
    ];

    await mockAppState(page);
    await page.route("**/api/resolve", async (route) => {
      const postData = route.request().postDataJSON() as { stream?: boolean };
      sentStreamFlag = Boolean(postData.stream);
      await route.fulfill({
        status: 200,
        contentType: "application/x-ndjson",
        body: `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
      });
    });

    await page.goto("/");
    await expect(page.getByTestId("app-loaded")).toBeVisible({ timeout: 10000 });
    await page.locator("input[type='text']").fill("streaming test");
    await page.getByRole("button", { name: "Fetch" }).click();

    const tavilyProgress = page.getByTestId("provider-progress-tavily");
    await expect(tavilyProgress).toContainText("Tavily 1.2s");
    await expect(tavilyProgress).toContainText("✗");
    const wikipediaProgress = page.getByTestId("provider-progress-wikipedia");
    await expect(wikipediaProgress).toContainText("Wikipedia 0.2s");
    await expect(wikipediaProgress).toContainText("✓");

    const card = page.locator("article").filter({ hasText: "Streamed Result" });
    await expect(card).toBeVisible();
    await expect(card).toContainText("Progressive snippet.");
    await expect(page.getByText("Source:")).toContainText("wikipedia");
    await expect(page.getByTitle("Quality score (0-100)")).toContainText("82");
    expect(sentStreamFlag).toBe(true);
  });
});
