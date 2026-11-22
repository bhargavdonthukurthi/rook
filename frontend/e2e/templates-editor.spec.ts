import { test, expect } from "@playwright/test";
import { watchPageErrors } from "./fixtures/retail";
import {
  blockButtons,
  changeElsewhere,
  createFromStarter,
  expectEditor,
  saveState,
  signInForTemplates,
  storedTemplate,
  storedTemplates,
  toastWithTitle,
} from "./fixtures/templates";

// The template editor (/org/21/documents/templates/:id) for a template made from the Quotation starter.
// That starter holds no Spacer, no Divider and exactly one Rich text section, so the specs can count what they add.

test("a block is added from the palette by click and by keyboard, and the rich text block takes bold text and a variable", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await expect(saveState(page, "All changes saved")).toBeVisible();

  // Click adds the block at the end of the page and selects it.
  await expect(blockButtons(page, "Spacer")).toHaveCount(0);
  await page.getByRole("button", { name: /^Spacer/ }).click();
  await expect(blockButtons(page, "Spacer")).toHaveCount(1);
  await expect(saveState(page, "Unsaved changes")).toBeVisible();

  // Enter (or Space) on a focused palette button adds it as well.
  await expect(blockButtons(page, "Divider")).toHaveCount(0);
  await page.getByRole("button", { name: /^Divider/ }).focus();
  await page.keyboard.press("Enter");
  await expect(blockButtons(page, "Divider")).toHaveCount(1);

  // Edit the rich text section in the Tiptap editor of the inspector: type, bold, then insert a variable.
  await blockButtons(page, "Rich text section").click();
  const content = page.getByRole("textbox", { name: "Content", exact: true });
  await content.click();
  await content.press("ControlOrMeta+a");
  await content.pressSequentially("Net 30 days. Ref ");
  await content.press("ControlOrMeta+a");
  await page
    .getByRole("toolbar", { name: "Text formatting" })
    .getByRole("button", { name: "Bold", exact: true })
    .click();
  await expect(
    page.getByRole("toolbar", { name: "Text formatting" }).getByRole("button", { name: "Bold", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  // Collapse the selection to its end so the variable is added after the text and does not replace it.
  await content.press("End");
  await page.getByRole("combobox", { name: "Insert variable", exact: true }).click();
  await page.getByRole("option", { name: /^Reference number/ }).click();
  const preview = page.getByTestId("rich-text-preview");
  await expect(preview).toContainText("Net 30 days. Ref {{doc.reference}}");
  await expect(preview.locator("strong")).toContainText("Net 30 days.");

  // Saving keeps the whole design: the new blocks and the formatted text are still there after a reload.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toastWithTitle(page, "Template saved.")).toBeVisible();
  await expect(saveState(page, "All changes saved")).toBeVisible();
  await page.reload();
  await expectEditor(page);
  await expect(blockButtons(page, "Spacer")).toHaveCount(1);
  await expect(blockButtons(page, "Divider")).toHaveCount(1);
  await blockButtons(page, "Rich text section").click();
  await expect(page.getByTestId("rich-text-preview")).toContainText(
    "Net 30 days. Ref {{doc.reference}}",
  );
  expect(errors).toEqual([]);
});

test("the Block actions group moves, duplicates and deletes a block, and Undo in the toast brings it back", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });

  // The document title is alone in row 2 of the starter.
  const title = blockButtons(page, "Document title");
  await expect(title).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Edit Document title, row 2" })).toBeVisible();
  await page.getByRole("button", { name: "Edit Document title, row 2" }).click();
  const actions = page.getByRole("group", { name: "Block actions" });
  await expect(actions).toBeVisible();

  await actions.getByRole("button", { name: "Move down", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Document title, row 3" })).toBeVisible();
  await actions.getByRole("button", { name: "Move up", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Document title, row 2" })).toBeVisible();

  // Duplicate puts a copy in a new row below and selects the copy.
  await actions.getByRole("button", { name: "Duplicate", exact: true }).click();
  await expect(title).toHaveCount(2);

  // Delete asks nothing; the toast offers Undo (the toast's button, not the toolbar's).
  await actions.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(title).toHaveCount(1);
  const toast = page.getByRole("status").filter({ hasText: /\(row \d+\) deleted\./ });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(title).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("Enter in the name field does not save; Ctrl+Enter does, and a reload keeps the change", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  const stored = await storedTemplate(request, "Quotation");
  expect(stored.version).toBe(1);

  const name = page.getByLabel("Template name", { exact: true });
  await name.fill("Renamed quotation");
  await expect(saveState(page, "Unsaved changes")).toBeVisible();

  // Enter in a text box must not save half-typed settings.
  await name.press("Enter");
  await expect(saveState(page, "Unsaved changes")).toBeVisible();
  await expect(toastWithTitle(page, "Template saved.")).toHaveCount(0);
  expect((await storedTemplate(request, "Quotation")).version).toBe(1);

  // Ctrl+Enter (Cmd+Enter on a Mac) is the keyboard way to save.
  await name.press("ControlOrMeta+Enter");
  await expect(toastWithTitle(page, "Template saved.")).toBeVisible();
  await expect(saveState(page, "All changes saved")).toBeVisible();
  expect((await storedTemplate(request, "Renamed quotation")).version).toBe(2);

  await page.reload();
  await expectEditor(page);
  await expect(page.getByLabel("Template name", { exact: true })).toHaveValue("Renamed quotation");
  expect(errors).toEqual([]);
});

test("history: every save keeps a version and an older one can be restored as a new current version", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const errors = watchPageErrors(page);
  // The editor asks before leaving with unsaved changes (it can hold some after a restore, see the fixme below); accept it.
  page.on("dialog", (dialog) => void dialog.accept());
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });

  // Two saves on top of the first version (made when the template was created).
  await page.getByRole("button", { name: /^Spacer/ }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveState(page, "All changes saved")).toBeVisible();
  await page.getByRole("button", { name: /^Divider/ }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveState(page, "All changes saved")).toBeVisible();
  expect((await storedTemplate(request, "Quotation")).version).toBe(3);

  await page.getByRole("button", { name: "History", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Version history" });
  const versions = history.getByRole("list", { name: "Saved versions" }).getByRole("listitem");
  await expect(versions).toHaveCount(3);
  await expect(versions.first()).toContainText("Version 3");
  await expect(versions.first()).toContainText("Current");

  // Restore version 1: it is written as a NEW version (4) and becomes the current one.
  await history.getByRole("button", { name: "Restore version 1", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: "Restore version 1?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Restore this version" }).click();
  await expect(toastWithTitle(page, "Version 1 is now the current version.")).toBeVisible();
  await expect(history).toBeHidden();
  expect((await storedTemplate(request, "Quotation")).version).toBe(4);

  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(versions).toHaveCount(4);
  await expect(versions.first()).toContainText("Version 4");
  await expect(versions.first()).toContainText("Current");
  await expect(versions.nth(1)).not.toContainText("Current");
  await page.keyboard.press("Escape");

  // A reload shows the restored design: version 1 had neither the spacer nor the divider.
  await page.reload();
  await expectEditor(page);
  await expect(blockButtons(page, "Spacer")).toHaveCount(0);
  await expect(blockButtons(page, "Divider")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// Found by hand with the fixture server (2026-11-22): after a save in the same session the editor keeps its edit steps, so
// restoring from the History panel while "All changes saved" shows left the pre-restore design on screen as "Unsaved
// changes" on top of the restored version. Fixed: the panel now drops the edits after every restore.
test("after a restore the editor shows the restored design and nothing unsaved, without a reload", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });
  await page.getByRole("button", { name: /^Spacer/ }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveState(page, "All changes saved")).toBeVisible();

  await page.getByRole("button", { name: "History", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Version history" });
  await history.getByRole("button", { name: "Restore version 1", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Restore version 1?" })
    .getByRole("button", { name: "Restore this version" })
    .click();
  await expect(history).toBeHidden();
  await expect(blockButtons(page, "Spacer")).toHaveCount(0);
  await expect(saveState(page, "All changes saved")).toBeVisible();
});

test("a stale save offers 'Reload latest' and 'Save my copy' and loses no work", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await createFromStarter(page, "quote", { starter: "Quotation" });

  // Someone else saves the template (a request bumps its version) while this editor holds version 1 with an edit.
  await page.getByRole("button", { name: /^Spacer/ }).click();
  await changeElsewhere(request, "Quotation", "Quotation (elsewhere)");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const reload = page.getByRole("button", { name: "Reload latest" });
  const copy = page.getByRole("button", { name: "Save my copy" });
  await expect(reload).toBeVisible();
  await expect(copy).toBeVisible();
  // Nothing was lost: the unsaved spacer is still on the sheet.
  await expect(blockButtons(page, "Spacer")).toHaveCount(1);

  // Reload latest drops the edit and shows what is saved.
  await reload.click();
  await expect(page.getByText(/Reloaded the latest version/)).toBeVisible();
  await expect(page.getByLabel("Template name", { exact: true })).toHaveValue("Quotation (elsewhere)");
  await expect(blockButtons(page, "Spacer")).toHaveCount(0);
  await expect(saveState(page, "All changes saved")).toBeVisible();

  // The same again, this time keeping the work as a copy.
  await page.getByRole("button", { name: /^Divider/ }).click();
  await changeElsewhere(request, "Quotation (elsewhere)", "Quotation (elsewhere 2)");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(copy).toBeVisible();
  await copy.click();
  await expect(toastWithTitle(page, "Template saved as a new template.")).toBeVisible();
  await expectEditor(page);
  await expect(page.getByLabel("Template name", { exact: true })).toHaveValue(/ copy$/);
  await expect(blockButtons(page, "Divider")).toHaveCount(1);
  // The other person's template keeps their version; the copy is a second template.
  const names = (await storedTemplates(request)).map((item) => item.name);
  expect(names).toHaveLength(2);
  expect(names).toContain("Quotation (elsewhere 2)");
  expect(names.some((name) => / copy$/.test(name))).toBe(true);
  expect(errors).toEqual([]);
});
