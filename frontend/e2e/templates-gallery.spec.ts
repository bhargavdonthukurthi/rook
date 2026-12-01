import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { chooseOption } from "./fixtures/select";
import { watchPageErrors } from "./fixtures/retail";
import {
  createFromStarter,
  expectEditor,
  openGallery,
  signInForTemplates,
  toastWithTitle,
} from "./fixtures/templates";

// The document template gallery (/org/21/documents/templates) against the fixture API's in-memory template library.

test("customising a starter makes a '(custom)' template of your own and opens it in the editor", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await openGallery(page);

  // The organization has no templates yet; the starters are built in and only offer View and Use.
  await expect(
    page.getByRole("heading", { name: "No quote templates of your own yet" }),
  ).toBeVisible();
  const starters = page.getByRole("region", { name: "Starters" });
  await expect(starters.getByRole("heading", { name: "Quotation", level: 3, exact: true })).toBeVisible();

  // View opens the starter read-only; Customise makes a template of your own from it.
  await page.getByRole("link", { name: "View Quotation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "View template" })).toBeVisible();
  await expect(page.getByLabel("Template name", { exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Customise this starter" }).click();

  await expect(toastWithTitle(page, "Template created.")).toBeVisible();
  await expectEditor(page);
  await expect(page).toHaveURL(/\/org\/21\/documents\/templates\/(?!quotation(?:\?|$))[^/?]+$/);
  await expect(page.getByLabel("Template name", { exact: true })).toHaveValue(
    "Quotation (custom)",
  );

  // The gallery now lists it under "Your templates"; the starter stays as it was.
  await openGallery(page);
  const own = page.getByRole("region", { name: "Your templates" });
  await expect(own.getByRole("heading", { name: "Quotation (custom)", level: 3 })).toBeVisible();
  await expect(starters.getByRole("heading", { name: "Quotation", level: 3, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("search filters templates and starters, and sort changes the order of your templates", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  // Two templates of your own: Quotation, then Blank. Quotation becomes the default, so it is first under "Default first".
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await createFromStarter(page, "quote", { starter: "Blank" });
  await openGallery(page);
  const own = page.getByRole("region", { name: "Your templates" });
  const starters = page.getByRole("region", { name: "Starters" });
  const names = own.getByRole("heading", { level: 3 });
  await expect(names).toHaveCount(2);

  await page.getByRole("button", { name: "Use as default: Quotation", exact: true }).click();
  await expect(toastWithTitle(page, "Quotation is now the default for new quotes.")).toBeVisible();
  await expect(names).toHaveText(["Quotation", "Blank template"]);

  await chooseOption(page.getByRole("combobox", { name: "Sort by" }), "Name A to Z");
  await expect(names).toHaveText(["Blank template", "Quotation"]);
  await chooseOption(page.getByRole("combobox", { name: "Sort by" }), "Default first");
  await expect(names).toHaveText(["Quotation", "Blank template"]);

  // Search looks at template and starter names, ignoring case.
  await page.getByLabel("Search templates by name").fill("QUOT");
  await expect(names).toHaveText(["Quotation"]);
  await expect(starters.getByRole("heading", { name: "Quotation", level: 3, exact: true })).toBeVisible();
  await expect(starters.getByRole("heading", { name: "Blank", level: 3, exact: true })).toHaveCount(0);

  await page.getByLabel("Search templates by name").fill("zzzz");
  await expect(page.getByRole("heading", { name: 'No templates match "zzzz"' })).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(names).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("every card shows its thumbnail or falls back to its text details, without errors", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await openGallery(page);

  // A card is drawn once it is on screen: either the picture of the page, or (when it could not be drawn) the plain text
  // card that lists what the design contains. Pixels are not compared.
  const own = page.getByRole("region", { name: "Your templates" });
  const starters = page.getByRole("region", { name: "Starters" });
  const cards = [
    own.getByRole("article").first(),
    starters.getByRole("article").first(),
    starters.getByRole("article").nth(1),
  ];
  for (const card of cards) {
    await card.scrollIntoViewIfNeeded();
    await expect(
      card.getByRole("img", { name: /^Preview of / }).or(card.getByText(/^Contains: /)).first(),
    ).toBeVisible({ timeout: 30_000 });
  }
  expect(errors).toEqual([]);
});

test("export saves a template file and import makes it a new template", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await openGallery(page);

  // Export: the card's actions menu downloads `<name>.rook-template.json`.
  await page.getByRole("button", { name: "Actions for Quotation", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Quotation.rook-template.json");
  const path = testInfo.outputPath("Quotation.rook-template.json");
  await file.saveAs(path);
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
    format: "rook-template",
    version: 1,
    kind: "quote",
    name: "Quotation",
  });

  // Import: the same file is a NEW template; its name is taken, so it gets "(imported)".
  await page.getByRole("button", { name: "Import template", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import template" });
  await expect(dialog.getByRole("button", { name: "Import template", exact: true })).toBeDisabled();
  await dialog.getByLabel("Choose file for Template file").setInputFiles(path);
  await expect(
    dialog.getByText('Ready to import "Quotation" as a quote template.'),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Import template", exact: true }).click();
  await expect(toastWithTitle(page, "Template imported.")).toBeVisible();
  await expectEditor(page);
  await expect(page.getByLabel("Template name", { exact: true })).toHaveValue(
    "Quotation (imported)",
  );
  expect(errors).toEqual([]);
});
