import { test, expect } from "@playwright/test";
import { chooseOption } from "./fixtures/select";
import { writeFileSync } from "node:fs";
test("existing quote can explicitly become rates only across editor, detail, list and generated PDF", async ({
  page,
}, info) => {
  let row: Record<string, unknown> = {
    id: 88,
    org_id: 21,
    kind: "quote",
    reference: "Q-RATES",
    recipient: "Azizi Venice",
    status: "draft",
    issue_date: "2026-10-27",
    currency: "AED",
    total_minor: 0,
    items_json: JSON.stringify([
      {
        description: "Cable tray — 150 × 50 mm",
        quantity: 1000,
        unitPrice: 23.76,
      },
    ]),
    meta_json: { unknown: { keep: true } },
  };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/organizations/21/documents/88", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      row = {
        ...row,
        ...body,
        items_json: JSON.stringify(body.items),
        updated_at: "v2",
      };
    }
    await route.fulfill({ json: row });
  });
  await page.route("**/organizations/21/documents/88/transitions", (route) =>
    route.fulfill({
      json: {
        kind: "quote",
        status: "draft",
        allowed: ["approved"],
        money_locked: false,
        can_record_payment: false,
      },
    }),
  );
  await page.route("**/organizations/21/documents?**", (route) =>
    route.fulfill({ json: [row] }),
  );
  await page.goto("/org/21/quotes/88/edit");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await chooseOption(
    page.getByRole("combobox", { name: "Quote pricing" }),
    "Rates only",
  );
  await expect(page.locator(".document-editor-command-total")).toContainText(
    "Rates only",
  );
  await expect(
    page.getByRole("region", { name: "Document totals", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect
    .poll(() => row.meta_json)
    .toMatchObject({
      quote_pricing_mode: "rates_only",
      unknown: { keep: true },
    });
  await page.screenshot({
    path: info.outputPath("editor.png"),
    fullPage: true,
  });
  await page.goto("/org/21/quotes/88");
  // The record highlights panel is the region "<reference> summary".
  const summary = page.getByRole("region", {
    name: "Q-RATES summary",
    exact: true,
  });
  await expect(summary).toContainText("Rates only");
  await expect(summary).not.toContainText("AED 0.00");
  await expect(
    page.getByRole("columnheader", { name: "Amount", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath("detail.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "View PDF", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator('iframe[src^="blob:"]')).toBeAttached({
    timeout: 30000,
  });
  const pdfUrl = await page.locator('iframe[src^="blob:"]').getAttribute("src");
  const pdfBytes = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url!)).arrayBuffer())), pdfUrl);
  writeFileSync(info.outputPath("rates-only.pdf"), Buffer.from(pdfBytes));
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("link", { name: "Quotes", exact: true }).first().click();
  await expect(
    page.getByRole("row").filter({ hasText: "Q-RATES" }),
  ).toContainText("Rates only");
  await page.screenshot({ path: info.outputPath("list.png"), fullPage: true });
  expect(errors).toEqual([]);
});
