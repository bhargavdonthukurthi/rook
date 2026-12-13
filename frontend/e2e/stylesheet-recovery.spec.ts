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

test("keeps the startup placeholder styled before the main CSS arrives", async ({ page }) => {
  await page.route("**/assets/*.css*", (route) => route.abort("failed"));
  await page.goto("/");
  // Reproduce the startup markup while the main stylesheet is unavailable.
  await page.evaluate(() => {
    const root = document.getElementById("root")!;
    root.innerHTML = '<div class="app-shell session-loading" role="status"><span class="sr-only">Loading workspace</span><div class="sidebar"><span class="skeleton-block session-loading-brand"></span></div><div class="shell-main"><div class="app-header"><span class="skeleton-block session-loading-header-item"></span></div><main class="session-loading-page"><span class="skeleton-block session-loading-title"></span></main></div></div>';
  });
  const announcement = page.locator(".session-loading .sr-only");
  await expect(announcement).toHaveCSS("position", "absolute");
  await expect(announcement).toHaveCSS("width", "1px");
  await expect(page.locator(".session-loading")).toHaveCSS("display", "grid");
  await expect(page.locator(".session-loading-title")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});
