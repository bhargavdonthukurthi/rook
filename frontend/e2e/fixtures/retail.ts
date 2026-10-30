import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/** The fixture API the retail config starts (e2e/retail-server.mjs). */
export const RETAIL_API = `http://127.0.0.1:${process.env.RETAIL_SERVER_PORT ?? 4192}`;

/** Collects uncaught page errors; a spec asserts the list is empty when its flow is done. */
export function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

/**
 * Puts the fixture server back to its original data (the server keeps payments, items and price list edits in memory),
 * signs in as owner / password and lands on the dashboard of the one organization, Corner Mart.
 */
export async function signIn(page: Page, request: APIRequestContext) {
  await request.post(`${RETAIL_API}/testing/retail-reset`);
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // With a single organization the picker may be skipped; click through it only when it is shown.
  const picker = page.getByRole("button", { name: "Open Corner Mart" });
  const dashboard = page.getByRole("heading", { name: "Dashboard", level: 1 });
  await expect(picker.or(dashboard)).toBeVisible();
  if (await picker.isVisible()) await picker.click();
  await expect(dashboard).toBeVisible();
}

/** A sidebar link by its label (the shell's navigation, for example "Customer accounts"). */
export const navLink = (page: Page, label: string) =>
  page.getByRole("link", { name: label, exact: true });

/** Text of an amount as the app prints it ("3,095.00" for 309500 minor units of INR), ready for toContainText/toHaveText. */
export const amount = (text: string) => new RegExp(text.replace(/\./g, "\\."));

/** The row of a summary list (`<dl aria-label>`) holding `label`, for example "Balance due". */
export const summaryRow = (summary: Locator, label: string) =>
  summary.getByText(label, { exact: true }).locator("xpath=..");

/** No horizontal scroll: the document is not wider than the window. */
export async function expectNoHorizontalScroll(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

/**
 * Rules that fail today on screens this suite scans, found when the specs were written (see the notes next to each
 * entry). They are skipped for those screens only, so the rest of the scan still guards them; set
 * RETAIL_A11Y_STRICT=1 to scan with every rule and see them. Remove an entry when its screen is fixed.
 */
const KNOWN_ISSUES: Record<string, string[]> = {
  // None at the moment: the duplicate landmark names (dashboard, sales, price book), the price book tabs' dangling
  // aria-controls and the combobox popup rules (aria-required-attr, aria-valid-attr-value, scrollable-region-focusable)
  // are fixed, and every scan below runs with all rules.
};

/** axe-core scan of the whole page, as the other specs do (`violations` must be empty). */
export async function expectAccessible(page: Page, screen: string) {
  let builder = new AxeBuilder({ page });
  const skipped =
    process.env.RETAIL_A11Y_STRICT === "1" ? [] : (KNOWN_ISSUES[screen] ?? []);
  if (skipped.length > 0) builder = builder.disableRules(skipped);
  const { violations } = await builder.analyze();
  expect(
    violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target.join(" ")),
    })),
    `${screen} has accessibility violations`,
  ).toEqual([]);
}
