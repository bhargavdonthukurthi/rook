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

test("explains when page styles cannot be loaded after retry", async ({ page }) => {
  let attempts = 0;
  await page.route("**/assets/*.css*", async (route) => {
    attempts++;
    await route.abort("failed");
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("page styles could not be loaded");
  await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
  expect(attempts).toBe(2);
});
