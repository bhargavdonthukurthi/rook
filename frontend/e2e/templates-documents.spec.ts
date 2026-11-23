import { test, expect } from "@playwright/test";
import { watchPageErrors } from "./fixtures/retail";
import {
  TEMPLATES_API,
  createFromStarter,
  openGallery,
  signInForTemplates,
  toastWithTitle,
} from "./fixtures/templates";

test("a new invoice starts from the library's default invoice template", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  // Two invoice templates of your own, made from the first two invoice starters.
  const first = await createFromStarter(page, "invoice", { nth: 0 });
  const second = await createFromStarter(page, "invoice", { nth: 1 });
  expect(second).not.toBe(first);

  const design = page.getByRole("combobox", { name: "Document design" });
  for (const chosen of [second, first]) {
    await openGallery(page, "invoice");
    await page.getByRole("button", { name: `Use as default: ${chosen}`, exact: true }).click();
    await expect(toastWithTitle(page, `${chosen} is now the default for new invoices.`)).toBeVisible();
    await expect(
      page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: chosen, level: 3 }) })
        .getByText(/^Default/),
    ).toBeVisible();

    // The document form copies the default into the new invoice and names it in the "Document design" row.
    await page.goto("/org/21/invoices/new");
    await expect(page.getByRole("heading", { name: /^New invoice/i })).toBeVisible();
    await expect(design).toHaveValue(chosen);
  }

  // "Manage templates" leads back to the invoice templates.
  await page.getByRole("link", { name: "Manage templates" }).click();
  await expect(page).toHaveURL(/\/org\/21\/documents\/templates\?kind=invoice/);
  await expect(
    page.getByRole("heading", { name: "Document templates", level: 1 }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("a viewer can look at templates but cannot create, import, change or delete them", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  const name = await createFromStarter(page, "quote", { starter: "Quotation" });
  const editorUrl = page.url();

  // The same fixture user, now a viewer (the fixture API answers the role the next sign-in or reload reads).
  await request.post(`${TEMPLATES_API}/testing/template-role`, { data: { role: "viewer" } });
  await openGallery(page);
  await expect(
    page.getByText("You can look at templates here. Only owners and admins can create or change them."),
  ).toBeVisible();
  for (const label of ["New template", "Import template", "Start from blank"])
    await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);
  const own = page.getByRole("region", { name: "Your templates" });
  await expect(own.getByRole("link", { name: `View ${name}`, exact: true })).toBeVisible();
  for (const prefix of ["Duplicate", "Use", "Actions for", "Delete"])
    await expect(own.getByRole("button", { name: new RegExp(`^${prefix} `) })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Starters" }).getByRole("button", { name: /^Use this starter: / }),
  ).toHaveCount(0);

  // The editor is the read-only view: no Save, no renaming.
  await page.goto(editorUrl);
  await expect(page.getByRole("heading", { name: "View template" })).toBeVisible();
  await expect(page.getByLabel("Template name", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Customise this starter" })).toHaveCount(0);
  await expect(
    page.getByText("You can look at this template. Only owners and admins can change it."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "History", exact: true })).toBeVisible();
  // The palette is there but disabled.
  await expect(page.getByRole("button", { name: /^Spacer/ })).toBeDisabled();
  expect(errors).toEqual([]);
});
