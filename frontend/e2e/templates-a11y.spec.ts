import { test, expect } from "@playwright/test";
import { watchPageErrors } from "./fixtures/retail";
import {
  blockButtons,
  createFromStarter,
  expectNoSeriousViolations,
  openGallery,
  signInForTemplates,
} from "./fixtures/templates";

// axe-core scans (all default rules) of the template gallery and editor. Serious and critical violations fail a scan; moderate
// and minor ones are added to the test report as an annotation. The scans wait for the real page (data loaded, thumbnails
// drawn or fallen back), not its loading skeleton.

test("the template gallery has no serious accessibility violations", async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await openGallery(page);
  const own = page.getByRole("region", { name: "Your templates" });
  await expect(own.getByRole("heading", { name: "Quotation", level: 3, exact: true })).toBeVisible();
  // Let every card on screen finish drawing its picture, or fall back to its text.
  for (const card of await page.getByRole("article").all()) {
    await card.scrollIntoViewIfNeeded();
    await expect(
      card.getByRole("img", { name: /^Preview of / }).or(card.getByText(/^Contains: /)).first(),
    ).toBeVisible({ timeout: 30_000 });
  }
  await page.waitForLoadState("networkidle");
  await expectNoSeriousViolations(page, "template gallery");
  expect(errors).toEqual([]);
});

test("the template editor has no serious accessibility violations, with a block selected", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await page.waitForLoadState("networkidle");
  await expectNoSeriousViolations(page, "template editor");

  // The inspector of the rich text block holds the Tiptap editor, its toolbar and the variable list.
  await blockButtons(page, "Rich text section").click();
  await expect(page.getByRole("textbox", { name: "Content", exact: true })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Text formatting" })).toBeVisible();
  await expectNoSeriousViolations(page, "template editor with the rich text block selected");

  // The version history dialog over the editor.
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Version history" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Saved versions" })).toBeVisible();
  await expectNoSeriousViolations(page, "template version history");
  expect(errors).toEqual([]);
});
