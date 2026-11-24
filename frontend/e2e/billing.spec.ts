import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFile, mkdir } from "node:fs/promises";
const artifacts =
  "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task6";
async function login(
  page: Page,
  request: APIRequestContext,
  role = "owner",
  settings: Record<string, unknown> = {},
) {
  await page.goto("/login");
  await page.getByLabel("Email or username").fill(role);
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open Alpha" })).toBeVisible();
  await request.post("http://127.0.0.1:4183/testing/billing-reset", {
    data: settings,
  });
  await page.getByRole("button", { name: "Open Alpha" }).click();
}
const state = async (request: APIRequestContext) =>
  await (
    await request.get("http://127.0.0.1:4183/testing/billing-state")
  ).json();
test("contract SOV changes and progress claim use saved financial state and reusable PDF", async ({
  page,
  request,
}, info) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page, request);
  // Contracts, SOV and claims are the project's Contracts tab.
  await page.goto("/org/21/projects/5?tab=contracts");
  await expect(
    page.getByRole("heading", { name: "Contracts", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Edit contract", exact: true })
    .click();
  await page.getByLabel(/^Original value/).fill("100.123");
  await page
    .getByRole("button", { name: "Save contract", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await state(request)).contractWrites[0]).toMatchObject({
    original_value_minor: 100123,
    currency: "KWD",
    meta_json: { keep: 1 },
  });
  // Row actions name the row: an inline "Edit SOV item <item number>".
  await page
    .getByRole("button", { name: "Edit SOV item 01.01", exact: true })
    .click();
  await page.getByLabel("Progress percent").fill("75");
  await page
    .getByRole("button", { name: "Save SOV item", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Change-order transitions moved into the row kebab; Approve still asks for confirmation.
  await page
    .getByRole("button", {
      name: "Actions for change order CO-01",
      exact: true,
    })
    .click();
  await page.getByRole("menuitem", { name: "Approve", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm change", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await state(request)).contracts[0].revised_value_minor).toBe(105123);
  const violations = (await new AxeBuilder({ page }).analyze()).violations;
  expect(violations).toEqual([]);
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({
    path: `${artifacts}/contracts-${info.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Bill unbilled work", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByLabel("Foundation")).toBeChecked();
  await expect(
    page.getByRole("dialog").getByLabel("Delivery", { exact: true }),
  ).toBeChecked();
  await page
    .getByRole("button", { name: "Generate progress invoice", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "CLAIM1", exact: true }),
  ).toBeVisible();
  const s = await state(request);
  expect(s.claims).toBe(1);
  expect(s.claimsPayloads[0]).toMatchObject({
    contract_item_ids: [2],
    milestone_ids: [7],
    item_progress_percentages: { 2: 75 },
    apply_retention: true,
  });
  expect(s.milestones[0]).toMatchObject({ status: "Billed", invoice_id: 61 });
  expect(s.items[0].billed_amount_minor).toBe(7500);
  await page.route("https://assets.fixture/logo.gif", (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        "base64",
      ),
    }),
  );
  await page.getByRole("button", { name: "View PDF", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Saved PDF" })).toBeVisible();
  const pdf = await page.evaluate(async () => {
    const frame = document.querySelector("iframe");
    if (!frame?.src) throw Error("PDF frame missing");
    return [...new Uint8Array(await (await fetch(frame.src)).arrayBuffer())];
  });
  await writeFile(
    `${artifacts}/claim-${info.project.name}.pdf`,
    Buffer.from(pdf),
  );
  expect(errors).toEqual([]);
});
test("normal quote/milestone/retention editors retain identity and link-only partial recovery; dedicated conversions repeat deliberately", async ({
  page,
  request,
}, info) => {
  test.setTimeout(120000);
  await login(page, request);
  await page.goto("/org/21/quotes/9");
  await page
    .getByRole("button", { name: "Convert to invoice", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Review & Edit", exact: true })
    .click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Finish & link invoice", exact: true })
    .click();
  await expect(page.getByText(/Invoice INV10 is saved/)).toBeVisible();
  await page.screenshot({
    path: `${artifacts}/partial-${info.project.name}.png`,
    fullPage: true,
  });
  const before = (await state(request)).documents.filter(
    (r: { kind: string; id: number }) => r.kind === "invoice" && r.id === 10,
  );
  expect(before).toHaveLength(1);
  await page
    .getByRole("button", { name: "Retry link only", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "INV10", exact: true }),
  ).toBeVisible();
  for (let i = 1; i <= 2; i++) {
    await page.goto("/org/21/quotes/9");
    await page
      .getByRole("button", { name: "Convert to invoice", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Convert Now", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: `INV${40 + i}`, exact: true }),
    ).toBeVisible();
  }
  expect((await state(request)).conversions).toBe(2);
  await page.goto("/org/21/projects/5?tab=milestones");
  // The milestone's Invoice link lives in its row kebab ("Actions for <title>").
  await page
    .getByRole("button", { name: "Actions for Delivery", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Invoice", exact: true }).click();
  await expect(page.getByLabel("Retention percent")).toHaveValue("10");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Finish & link invoice", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "INV11", exact: true }),
  ).toBeVisible();
  expect((await state(request)).milestoneWrites[0]).toMatchObject({
    invoice_id: 11,
    status: "Invoiced",
    meta_json: { keep: 1 },
  });
  await page.goto("/org/21/invoices/7");
  await page
    .getByRole("link", { name: "Claim retention release", exact: true })
    .click();
  // A retention release claim withholds nothing; the editor only renders the
  // retention extra behind "Add retention", so there is no percent field here.
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Finish & link invoice", exact: true })
    .click();
  await expect(page.getByText(/Invoice RET-INV7 is saved/)).toBeVisible();
  await page
    .getByRole("button", { name: "Retry link only", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "RET-INV7", exact: true }),
  ).toBeVisible();
  expect((await state(request)).retentionUpdates).toBe(2);
  await page.goto("/org/21/quotes/9");
  await page
    .getByRole("button", { name: "Create project from quote", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Customer Project", exact: true }),
  ).toBeVisible();
  expect((await state(request)).projectCreates).toBe(1);
});
test("roles, disabled modules and cross-currency reports remain honest", async ({
  page,
  request,
}, info) => {
  await login(page, request, "member", { mixed: true, disabled: true });
  await page.goto("/org/21/quotes/9");
  await expect(
    page.getByRole("heading", { name: "Q9", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Convert to invoice", exact: true }),
  ).toHaveCount(0);
  await page.goto("/org/21/invoices/linked/quote/9");
  await expect(
    page.getByRole("heading", { name: "Page unavailable", exact: true }),
  ).toBeVisible();
  await page.goto("/org/21/projects/5?tab=financials");
  await expect(
    page.getByText(
      /Financial aggregates and derived health metrics are unavailable/,
    ),
  ).toBeVisible();
  // Contract actions live on the Contracts tab; a member must not get them there either.
  await page.goto("/org/21/projects/5?tab=contracts");
  await expect(
    page.getByRole("heading", { name: "Contracts", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Bill unbilled work", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Actions for change order / }),
  ).toHaveCount(0);
  await page.screenshot({
    path: `${artifacts}/mixed-${info.project.name}.png`,
    fullPage: true,
  });
  expect((await state(request)).conversions).toBe(0);
});

test("review1 source503 recovery retains invoice identity and fresh stale routes enforce eligibility", async ({
  page,
  request,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page, request, "owner", { linkFails: false });
  let unavailable = false;
  await page.route("**/api/v1/organizations/21/documents/9", async (route) => {
    if (route.request().method() === "GET" && unavailable)
      await route.fulfill({
        status: 503,
        json: { detail: "Source read unavailable" },
      });
    else await route.continue();
  });
  await page.route("**/api/v1/organizations/21/documents", async (route) => {
    if (route.request().method() === "POST") {
      const response = await route.fetch();
      unavailable = true;
      await route.fulfill({ response });
    } else await route.continue();
  });
  await page.goto("/org/21/invoices/linked/quote/9");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByText(/Latest saved invoice: INV10/)).toBeVisible();
  await expect(
    page.getByText(/Background source refresh failed/),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({
    path: `${artifacts}/fix1-source503-${info.project.name}.png`,
    fullPage: true,
  });
  unavailable = false;
  await page
    .getByRole("button", { name: "Retry source refresh", exact: true })
    .click();
  await expect(page.getByText(/Background source refresh failed/)).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    page.getByText("Document saved.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Finish & link invoice", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "INV10", exact: true }),
  ).toBeVisible();
  expect(
    (await state(request)).documents.filter((r: { id: number }) => r.id === 10),
  ).toHaveLength(1);
  const counts = await (
    await request.get("http://127.0.0.1:4183/testing/counts")
  ).json();
  expect(counts.writes).toBe(2);
  await page.goto("/org/21/projects/5?tab=milestones");
  await page
    .getByRole("button", { name: "Actions for Delivery", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Invoice", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const persisted = await state(request);
  await page.route(
    "**/api/v1/organizations/21/projects/5/milestones",
    (route) =>
      route.fulfill({
        json: persisted.milestones.map((r: object) => ({
          ...r,
          status: "Invoiced",
          invoice_id: 10,
        })),
      }),
  );
  // The cached row still offers Invoice; the linked page must refetch and refuse.
  await page
    .getByRole("button", { name: "Actions for Delivery", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Invoice", exact: true }).click();
  await expect(page.getByText(/Milestone is not Approved/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save draft", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open existing invoice", exact: true }),
  ).toHaveAttribute("href", "/org/21/invoices/10");
  await page.route("**/api/v1/organizations/21/documents/7", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), retention_status: "released" },
    });
  });
  await page.goto("/org/21/invoices/linked/retention/7");
  await expect(
    page.getByText(/Retention is not eligible for release/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save draft", exact: true }),
  ).toHaveCount(0);
  expect((await state(request)).milestoneWrites).toHaveLength(0);
  const finalCounts = await (
    await request.get("http://127.0.0.1:4183/testing/counts")
  ).json();
  expect(finalCounts.writes).toBe(2);
  expect(errors).toEqual([]);
});
