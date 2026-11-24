import { test, expect, type Page } from "@playwright/test";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/org\/21\//, { timeout: 15_000 });
}

test("baseline form: cells edit, decimals type cleanly, refetch keeps edits", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/org/21/payment-applications/new?contractId=1");

  const currInput = page.getByLabel("Current work percent for line 1");
  await currInput.waitFor({ state: "visible" });
  const descInput = page.getByLabel("Description for line 1");
  const refInput = page.getByLabel("Application Reference");

  // Real keystrokes (select the current value, then type over it), including the
  // intermediate "." state that used to be swallowed.
  await currInput.click();
  await page.keyboard.press("ControlOrMeta+a");
  await currInput.pressSequentially("7.5", { delay: 30 });
  await expect(currInput).toHaveValue("7.5");

  await descInput.fill("Chilled Water Ductwork");
  await refInput.fill("APP-MANUAL-9");

  // A clients refetch with genuinely changed data must not re-apply the baseline.
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(800);

  await expect(currInput).toHaveValue("7.5");
  await expect(descInput).toHaveValue("Chilled Water Ductwork");
  await expect(refInput).toHaveValue("APP-MANUAL-9");
});

test("edit page: edits stick and amounts recalculate", async ({ page }) => {
  await signIn(page);
  await page.goto("/org/21/payment-applications/99/edit");

  const currInput = page.getByLabel("Current work percent for line 1");
  await currInput.waitFor({ state: "visible" });
  await expect(currInput).toHaveValue("20");

  await currInput.click();
  await page.keyboard.press("ControlOrMeta+a");
  await currInput.pressSequentially("55", { delay: 30 });
  await expect(currInput).toHaveValue("55");

  // 55% of 1,000,000 minor = 5,500.00 major in the CURR amount cell of row 1.
  const row1 = page.getByRole("row", { name: /HVAC Ductwork/ });
  await expect(row1.getByRole("cell").nth(9)).toHaveText(/5,500\.00/);
  // Overall = 40 previous + 55 current.
  await expect(row1.getByRole("cell").nth(7)).toHaveText(/95%/);
});

test("saving a draft navigates back to the list", async ({ page }) => {
  await signIn(page);
  await page.goto("/org/21/payment-applications/new?contractId=1");

  const currInput = page.getByLabel("Current work percent for line 1");
  await currInput.waitFor({ state: "visible" });

  await page.getByRole("combobox", { name: "Client" }).click();
  await page.getByRole("option", { name: "Legal Client" }).click();

  await page.getByRole("button", { name: /Save as Draft/i }).click();
  await expect(
    page.getByRole("heading", { name: "Subcontractor Payment Applications" }),
  ).toBeVisible({ timeout: 15_000 });
});

test("detail page schedule of values is read-only", async ({ page }) => {
  await signIn(page);
  await page.goto("/org/21/payment-applications/99");
  await page
    .getByText("Schedule of Values & Cumulative Progress")
    .waitFor({ state: "visible" });

  const section = page.locator("div").filter({
    has: page.getByText("Schedule of Values & Cumulative Progress"),
  });
  await expect(section.getByRole("textbox")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /add line item/i }),
  ).toHaveCount(0);
});

test("mobile viewport: the grid scrolls inside its wrapper", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page);
  await page.goto("/org/21/payment-applications/99/edit");
  await page.getByLabel("Current work percent for line 1").waitFor({ state: "visible" });

  const wrapper = page.locator(".payment-apps-grid-wrapper");
  const sizes = await wrapper.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(sizes.scrollWidth).toBeGreaterThan(sizes.clientWidth);
});
