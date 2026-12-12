import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { chooseOrganization } from "./fixtures/org-switcher";
test("blocked storage getter announces temporary persistence and still permits login/logout", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  });
  await page.goto("/login");
  const warning = page
    .getByRole("status")
    .filter({ hasText: "could not save this session" });
  await expect(warning).toBeVisible();
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Choose an organization" }),
  ).toBeVisible();
  await expect(warning).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to SoloHQ" }),
  ).toBeVisible();
});
test("real login, tenant shell, role controls and form clearing stay usable on desktop/mobile", async ({
  page,
}, testInfo) => {
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: "Sign in to SoloHQ" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Google" }),
  ).toBeDisabled();
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Choose an organization" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open Alpha Workspace" }).click();
  // The org root lands on the first enabled module in registry order (Projects here), so open
  // Team & Accounts explicitly.
  await page.goto("/org/21/team");
  await expect(
    page.getByRole("heading", { name: "Team & Accounts" }),
  ).toBeVisible();
  const owner = page.getByRole("row").filter({ hasText: "Browser Owner" });
  // Member actions are a kebab named after the member; the sole owner cannot be removed.
  await owner
    .getByRole("button", { name: "Actions for Browser Owner" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Remove member" }),
  ).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByRole("button", { name: "Add member", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("Full name").fill("Private Draft");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  // A dirty form asks before closing: confirm the discard, then the dialog closes
  // and focus returns to the trigger.
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add member", exact: true }),
  ).toBeFocused();
  if ((page.viewportSize()?.width ?? 1440) < 840) {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await expect(
      page.getByRole("link", { name: "Projects", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open navigation" }),
    ).toBeFocused();
  }
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("team.png"),
    fullPage: true,
    animations: "disabled",
  });
  await chooseOrganization(page, "Beta Workspace");
  await expect(page).toHaveURL(/\/org\/22(\/|$)/);
  await page.goto("/org/22/team");
  await expect(
    page.getByRole("heading", { name: "Team & Accounts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add member", exact: true }),
  ).not.toBeVisible();
  await expect(page.locator('input[value="Private Draft"]')).not.toBeVisible();
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to SoloHQ" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
