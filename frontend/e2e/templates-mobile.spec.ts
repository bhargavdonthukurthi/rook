import { test, expect } from "@playwright/test";
import { expectNoHorizontalScroll, watchPageErrors } from "./fixtures/retail";
import {
  blockButtons,
  createFromStarter,
  openGallery,
  saveState,
  signInForTemplates,
  toastWithTitle,
} from "./fixtures/templates";

// The template screens at 375 px wide (the "templates-mobile" project): one pane of the editor at a time.

test("on a phone the gallery fits the screen and the editor adds a block from the Tools pane and saves", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const errors = watchPageErrors(page);
  await signInForTemplates(page, request);
  await openGallery(page);
  await expectNoHorizontalScroll(page);

  await createFromStarter(page, "quote", { starter: "Quotation" });
  await expectNoHorizontalScroll(page);

  // Narrow screens show Tools, Canvas or Inspector; the canvas is the one that opens.
  const views = page.getByRole("group", { name: "Editor view" });
  await expect(views.getByRole("button", { name: "Canvas", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await views.getByRole("button", { name: "Tools", exact: true }).click();
  await expect(views.getByRole("button", { name: "Tools", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: /^Spacer/ }).click();

  // Adding a block takes you back to the canvas, where the new block is.
  await expect(views.getByRole("button", { name: "Canvas", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(blockButtons(page, "Spacer")).toHaveCount(1);
  await expect(saveState(page, "Unsaved changes")).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toastWithTitle(page, "Template saved.")).toBeVisible();
  await expect(saveState(page, "All changes saved")).toBeVisible();
  expect(errors).toEqual([]);
});
