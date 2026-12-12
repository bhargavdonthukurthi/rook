import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Helpers of the template editor specs (e2e/templates-*.spec.ts). They run against e2e/retail-server.mjs, started by
 * playwright.templates.config.ts with the quotes module on (RETAIL_DOCUMENT_MODULES=1). The mock keeps the document
 * template library in memory; `POST /testing/retail-reset` empties it.
 */

/** The fixture API the templates config starts. */
export const TEMPLATES_API = `http://127.0.0.1:${process.env.TEMPLATES_SERVER_PORT ?? 4193}`;
export const TEMPLATES_URL = `${TEMPLATES_API}/api/v1/organizations/21/document-templates`;

/** One template as the API lists it (only what the specs read). */
export interface StoredTemplate {
  id: string;
  kind: string;
  name: string;
  version: number;
  is_default: boolean;
}

/**
 * Resets the fixture server (empty template library, owner role), optionally signs the fixture user in as another
 * role, then signs in as owner / password and lands on the dashboard of the one organization, Corner Mart.
 */
export async function signInForTemplates(
  page: Page,
  request: APIRequestContext,
  role: "owner" | "viewer" | "member" = "owner",
) {
  await request.post(`${TEMPLATES_API}/testing/retail-reset`);
  if (role !== "owner")
    await request.post(`${TEMPLATES_API}/testing/template-role`, { data: { role } });
  // The editor opens in Page view (the real PDF). These specs drive the classic canvas, so a person who has not chosen yet
  // starts there; a spec of Page view itself clears the stored choice and asks for it explicitly.
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      const stored = read.call(this, key);
      return stored === null && key.startsWith("solohq-template-page-view:") ? "classic" : stored;
    };
  });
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

export type TemplateKind = "quote" | "invoice" | "letter";

/** The gallery of one kind (quotes by default), waiting for the page heading. */
export async function openGallery(page: Page, kind: TemplateKind = "quote") {
  await page.goto(
    `/org/21/documents/templates${kind === "quote" ? "" : `?kind=${kind}`}`,
  );
  await expect(
    page.getByRole("heading", { name: "Document templates", level: 1 }),
  ).toBeVisible();
}

/** The "Edit template" page is showing (a template of the organization's own, opened for editing). */
export async function expectEditor(page: Page) {
  await expect(page.getByRole("heading", { name: "Edit template" })).toBeVisible();
  // The first block of the sheet is the proof that the canvas design has loaded (the canvas shows on every screen size).
  await expect(page.getByRole("button", { name: /^Edit .+, row 1$/ }).first()).toBeVisible();
}

/**
 * Makes a template from a built-in starter ("Use this starter" on its card) and opens it for editing. Without
 * `starter` the kind's first, or `nth`-th, starter is used. Resolves the name the new template got.
 */
export async function createFromStarter(
  page: Page,
  kind: TemplateKind = "quote",
  options: { starter?: string; nth?: number } = {},
): Promise<string> {
  await openGallery(page, kind);
  const button = options.starter
    ? page.getByRole("button", { name: `Use this starter: ${options.starter}`, exact: true })
    : page.getByRole("button", { name: /^Use this starter: / }).nth(options.nth ?? 0);
  await expect(button).toBeVisible();
  await button.click();
  const setupDialog = page.getByRole("dialog", { name: "New template" });
  await expect(setupDialog).toBeVisible();
  await setupDialog.getByRole("button", { name: "Create template", exact: true }).click();
  await expectEditor(page);
  return page.getByLabel("Template name", { exact: true }).inputValue();
}

/** The organization's templates as the fixture API holds them. */
export async function storedTemplates(
  request: APIRequestContext,
): Promise<StoredTemplate[]> {
  const response = await request.get(TEMPLATES_URL);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { data: StoredTemplate[] }).data;
}

/** The stored template with this name (the spec made it, so it must exist). */
export async function storedTemplate(
  request: APIRequestContext,
  name: string,
): Promise<StoredTemplate> {
  const found = (await storedTemplates(request)).find((item) => item.name === name);
  expect(found, `a stored template named "${name}"`).toBeDefined();
  return found as StoredTemplate;
}

/** Saves the template as someone else would (a request, not the editor): bumps its version. Resolves the new version. */
export async function changeElsewhere(
  request: APIRequestContext,
  name: string,
  newName: string,
): Promise<number> {
  const current = await storedTemplate(request, name);
  const response = await request.put(`${TEMPLATES_URL}/${encodeURIComponent(current.id)}`, {
    data: { version: current.version, name: newName },
  });
  expect(response.ok(), "the request that changes the template elsewhere").toBe(true);
  return ((await response.json()) as { version: number }).version;
}

/** The editor's "Edit <block>, row N" buttons for one block type (the canvas has one per block). */
export const blockButtons = (page: Page, label: string): Locator =>
  page.getByRole("button", { name: new RegExp(`^Edit ${label}, row \\d+$`) });

/** The editor's save state line ("Unsaved changes" or "All changes saved"). */
export const saveState = (page: Page, text: "Unsaved changes" | "All changes saved"): Locator =>
  page.getByRole("status").filter({ hasText: text });

/** The toast with this title (the toast region's own live copy is not a match). */
export const toastWithTitle = (page: Page, title: string | RegExp): Locator =>
  page.getByText(title, { exact: typeof title === "string" });

/**
 * axe-core scan of the whole page. Serious and critical violations fail the spec (what the template screens are held to);
 * moderate and minor ones are attached to the test report as an annotation so they are visible and not lost.
 */
export async function expectNoSeriousViolations(page: Page, screen: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const rows = (impacts: (string | null | undefined)[]) =>
    violations
      .filter((violation) => impacts.includes(violation.impact))
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.map((node) => node.target.join(" ")),
        html: violation.nodes.map((node) => node.html),
      }));
  const minor = rows(["moderate", "minor"]);
  if (minor.length > 0)
    test.info().annotations.push({
      type: `axe moderate or minor on ${screen}`,
      description: minor.map((row) => `${row.id} (${row.impact})`).join(", "),
    });
  expect(
    rows(["serious", "critical"]),
    `${screen} has serious or critical accessibility violations`,
  ).toEqual([]);
}

