import { expect, test } from "@playwright/test";

test("recovers a failed entry stylesheet", async ({ page }) => {
  let attempts = 0;
  await page.route("**/assets/*.css*", async (route) => {
    attempts++;
    if (attempts === 1) await route.abort("failed");
    else await route.continue();
  });
  await page.goto("/");
  await expect.poll(() => attempts).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".app-shell")).toHaveCSS("display", "grid");
  await expect(page.locator("#stylesheet-load-error")).toHaveCount(0);
});
