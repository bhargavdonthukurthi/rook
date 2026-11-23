import { test, expect } from "@playwright/test";
import { watchPageErrors } from "./fixtures/retail";
import { TEMPLATES_API, signInForTemplates } from "./fixtures/templates";

/**
 * The letter composer (`/org/21/letters/compose`) against e2e/retail-server.mjs, which playwright.templates.config.ts starts
 * with RETAIL_LETTER_MODULES=1 (letters and employees modules, saved letters kept in memory). Written without being able to
 * run a browser on the authoring machine: it is type-checked only and must be run in CI before it is trusted.
 */
const LETTERS_URL = `${TEMPLATES_API}/api/v1/organizations/21/letters`;

test("compose a letter for an employee, see the PDF, save it and open it again from the list", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await page.goto("/org/21/letters");
  await page.getByRole("link", { name: "Compose a letter" }).click();
  await expect(page).toHaveURL(/\/org\/21\/letters\/compose$/);
  await expect(page.getByRole("heading", { name: "Compose a letter", level: 1 })).toBeVisible();

  // A built-in starter, an employee from the mock roster, and the live PDF beside the form.
  await page.getByRole("combobox", { name: "Template" }).click();
  await page.getByRole("option", { name: "Offer letter" }).click();
  await page.getByRole("combobox", { name: /^Employee/ }).click();
  await page.getByRole("option", { name: /Priya Nair/ }).click();
  await expect(page.getByLabel("Designation")).toHaveValue("Store manager");
  await page.getByLabel("Offered role").fill("Senior cashier");
  await expect(page.getByRole("region", { name: "Preview" }).locator("object, iframe").first()).toBeVisible();

  await page.getByRole("textbox", { name: "Letter text" }).click();
  await page.keyboard.type(" Welcome aboard.");

  await page.getByRole("button", { name: "Save to records" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/letter=\d+/);
  await expect(page.getByRole("button", { name: "Update saved letter" })).toBeVisible();

  const saved = (await (await request.get(LETTERS_URL)).json()) as {
    employee_id: number;
    letter_type: string;
    template_id: string;
  }[];
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ employee_id: 1, letter_type: "offer", template_id: "starter-letter-offer" });

  // The saved letter is in the history list and re-opens with its text.
  await page.goto("/org/21/letters?tab=history");
  await page.getByRole("button", { name: /^Actions for .*Priya Nair/ }).click();
  await page.getByRole("menuitem", { name: "Open in composer" }).click();
  await expect(page).toHaveURL(/compose\?letter=\d+/);
  await expect(page.getByLabel("Offered role")).toHaveValue("Senior cashier");
  await expect(page.getByRole("textbox", { name: "Letter text" })).toContainText("Welcome aboard.");
  expect(errors).toEqual([]);
});

test("leaving the composer with unsaved changes asks first, and a viewer cannot save", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  page.on("dialog", (dialog) => void dialog.accept());
  await signInForTemplates(page, request);
  await page.goto("/org/21/letters/compose?template=offer");
  await page.getByLabel("Reference (optional)").fill("LTR-1");
  await page.getByRole("link", { name: "Letters", exact: true }).first().click();
  await expect(page.getByRole("alertdialog", { name: "Leave without saving?" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("Reference (optional)")).toHaveValue("LTR-1");

  await page.getByRole("link", { name: "Letters", exact: true }).first().click();
  await expect(page.getByRole("alertdialog", { name: "Leave without saving?" })).toBeVisible();
  await page.getByRole("button", { name: "Leave page" }).click();
  await expect(page).toHaveURL(/\/letters$/);

  await request.post(`${TEMPLATES_API}/testing/template-role`, { data: { role: "viewer" } });
  await page.goto("/org/21/letters/compose?template=offer");
  await expect(page.getByRole("button", { name: "Download PDF" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Save to records" })).toBeDisabled();
  await expect(page.getByText(/not save it to the records/)).toBeVisible();
});

test("on a phone one pane shows at a time", async ({ page, request }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await signInForTemplates(page, request);
  await page.goto("/org/21/letters/compose?template=offer");
  await expect(page.getByRole("button", { name: "Compose", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Preview" })).toHaveCount(0);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByRole("region", { name: "Preview" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
