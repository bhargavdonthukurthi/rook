import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { chooseOption } from "./fixtures/select";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { PDFDict, PDFDocument, PDFName, StandardFonts, degrees, rgb } from "pdf-lib";
import { chooseOrganization } from "./fixtures/org-switcher";
const api = "http://127.0.0.1:4185";
const artifacts =
  "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task9/native-captures";
async function login(
  page: Page,
  request: APIRequestContext,
  role = "owner",
  options: Record<string, unknown> = {},
) {
  await request.post(`${api}/testing/reset`, { data: options });
  await page.goto("/login");
  await page.getByLabel("Email or username").fill(role);
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha", exact: true }).click();
  await expectRole(page, role);
}
/** The signed-in role is shown as a capitalised label inside the account menu. */
async function expectRole(page: Page, role: string) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(
    page
      .getByRole("menu")
      .getByText(role.charAt(0).toUpperCase() + role.slice(1), { exact: true }),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
// Exceptions are a readable table ("Pay run exceptions"), not raw "TYPE:" text.
const exceptionsTable = (page: Page) =>
  page.getByRole("table", { name: "Pay run exceptions" });
const state = async (request: APIRequestContext) =>
  (await request.get(`${api}/testing/state`)).json();
async function visual(page: Page, name: string) {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true });
  const result = await new AxeBuilder({ page }).analyze();
  await writeFile(
    `${artifacts}/${name}-axe.json`,
    JSON.stringify(result.violations, null, 2),
  );
  expect(result.violations).toEqual([]);
  const overflow = await page.evaluate(() => ({
    viewport: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    elements: [...document.querySelectorAll("*")].flatMap((element) => {
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height && rect.right > innerWidth + 1) {
        const style = getComputedStyle(element);
        return [
          {
            tag: element.tagName,
            className: element.className,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            minWidth: style.minWidth,
            minInlineSize: style.minInlineSize,
            display: style.display,
            flexWrap: style.flexWrap,
          },
        ];
      }
      return [];
    }),
  }));
  await writeFile(
    `${artifacts}/${name}-overflow.json`,
    JSON.stringify(overflow, null, 2),
  );
  expect(overflow.scrollWidth <= overflow.viewport).toBe(true);
}
// Letters views are Tabs (?tab=history), not buttons.
const historyTab = (page: Page) =>
  page.getByRole("tab", { name: "History", exact: true });
const generatorTab = (page: Page) =>
  page.getByRole("tab", { name: "Generator", exact: true });
// History rows use RowActions: the primary button is named "Download PDF <type> for <recipient> (letter N)".
const downloadLetterButton = (page: Page, id: number) =>
  page.getByRole("button", {
    name: new RegExp(`^Download PDF .*\\(letter ${id}\\)$`),
  });
// The percent inputs sit in a closed "Fine-tune" disclosure that closes again when a document reloads.
async function openCoordinates(page: Page) {
  const summary = page.locator("summary", {
    hasText: "Fine-tune coordinates & sizing (%)",
  });
  if (
    !(await summary.evaluate(
      (element) => (element.parentElement as HTMLDetailsElement).open,
    ))
  )
    await summary.click();
  await expect(page.getByLabel("stamp x (%)", { exact: true })).toBeVisible();
}
async function downloadPdf(page: Page, button: string, path: string) {
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: button, exact: true }).click();
  await (await pending).saveAs(path);
  return execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
}
test("built payroll calculate selected override notes trace approve uncertain pay and reconciliation", async ({
  page,
  request,
}, info) => {
  test.setTimeout(90000);
  await login(page, request);
  await page.goto("/org/21/payroll/1");
  await page
    .getByRole("button", { name: "Calculate payroll", exact: true })
    .click();
  await expect(
    exceptionsTable(page).getByText("Unapproved hours", { exact: true }).first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Override unapproved hours", exact: true })
    .click();
  // Entries are preselected; the checkbox is named "Select <worker> <date> (entry N)".
  await page
    .getByRole("dialog")
    .getByRole("checkbox", { name: /^Select Ada Worker.*\(entry 5\)$/ })
    .uncheck();
  await page.getByLabel("Override reason").fill("Approved entry 4 for payout");
  await page.getByRole("button", { name: "Recalculate with override" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    exceptionsTable(page).getByText("Missing timesheet hours", {
      exact: true,
    }),
  ).toBeVisible();
  expect((await state(request)).writes.at(-1).body).toEqual({
    override_entry_ids: [4],
    override_reason: "Approved entry 4 for payout",
  });
  await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  // The raw calculation trace is under the "Audit trace" tab.
  await page.getByRole("tab", { name: "Audit trace", exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Payslip calculation trace" }),
  ).toContainText("AGREEMENT");
  await page.getByLabel("Payslip notes").fill("Reviewed payroll");
  await page.getByRole("button", { name: "Save notes", exact: true }).click();
  await mkdir(artifacts, { recursive: true });
  const text = await downloadPdf(
    page,
    "Download payslip PDF",
    `${artifacts}/payslip-${info.project.name}.pdf`,
  );
  expect(text).toContain("12.345");
  // The employee-facing PDF drops the internal rate source trace (payslip-spec.test.ts).
  expect(text).toContain("Earnings");
  expect(text).not.toContain("AGREEMENT");
  expect(text).toContain("Reviewed payroll");
  await page.getByRole("link", { name: "Pay run", exact: true }).click();
  await page
    .getByRole("button", { name: "Approve payroll", exact: true })
    .click();
  // Exceptions remain after the override, so the review step needs an acknowledgement.
  const approveDialog = page.getByRole("dialog", { name: "Approve pay run" });
  await approveDialog
    .getByRole("checkbox", { name: /^I have reviewed the/ })
    .check();
  await approveDialog
    .getByRole("button", { name: "Confirm approve", exact: true })
    .click();
  await request.post(`${api}/testing/options`, { data: { dropPay: true } });
  await page
    .getByRole("button", { name: "Disburse payroll", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Confirm payout", exact: true })
    .click();
  await expect(
    page.getByText(/could not confirm whether the payout went through/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "Check saved pay run" }).click();
  await expect(
    page.getByText("The saved pay run has been checked. You can continue."),
  ).toBeVisible();
  expect(
    (await state(request)).writes.filter((w: { path: string }) =>
      w.path.endsWith("/pay"),
    ),
  ).toHaveLength(1);
  await visual(page, `payroll-${info.project.name}`);
  await page.goto("/org/21/employees/7");
  await page.getByRole("tab", { name: "Financial Hub", exact: true }).click();
  await expect(
    page.getByText(/Partially repaid advances are not included in these totals/),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Advances", exact: true }).click();
  await page.getByText("View details ADV-PAY", { exact: true }).click();
  await expect(
    page.locator(".detail-field").filter({ hasText: "Remaining" }),
  ).toContainText("7.500");
  await expect(
    page.getByRole("button", { name: "Repay ADV-PAY", exact: true }),
  ).toHaveCount(0);
  await visual(page, `post-payroll-advance-${info.project.name}`);
});
test("built nine letter templates, audited worker PII, archive history PDF and deletion", async ({
  page,
  request,
}, info) => {
  test.setTimeout(120000);
  await login(page, request);
  await page.goto("/org/21/letters");
  const letterLabels: Record<string, string> = {
    experience: "Experience Letter",
    relieving: "Relieving Letter",
    recommendation: "Letter of Recommendation",
    warning: "Formal Warning",
    termination: "Termination of Employment",
    appreciation: "Letter of Appreciation",
    promotion: "Promotion & Role Change",
    salaryRevision: "Salary Revision",
    undertaking: "Undertaking Letter",
  };
  const types = [
    "experience",
    "relieving",
    "recommendation",
    "warning",
    "termination",
    "appreciation",
    "promotion",
    "salaryRevision",
    "undertaking",
  ];
  await mkdir(artifacts, { recursive: true });
  for (const type of types) {
    await chooseOption(
      page.getByLabel("Letter type", { exact: true }),
      letterLabels[type]!,
    );
    if (type === "undertaking")
      await page
        .getByLabel("Contractor / Client name", { exact: false })
        .fill("Contractor LLC");
    else {
      await page
        .getByLabel("Employee name", { exact: false })
        .fill("Ada Worker");
      await page.getByLabel("Position", { exact: true }).fill("Engineer");
      if (type === "promotion")
        await page.getByLabel("New role / title").fill("Lead");
      if (type === "salaryRevision")
        await page.getByLabel("New annual salary").fill("123.456");
    }
    const pending = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Generate and archive PDF", exact: true })
      .click();
    const result = await pending;
    const path = `${artifacts}/letter-${type}-${info.project.name}.pdf`;
    await result.saveAs(path);
    const text = execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
    expect(text).toContain(
      type === "undertaking" ? "all the liabilities and claims" : "Ada Worker",
    );
    if (type === "undertaking") {
      expect(text).toContain("PASSPORT-REAL-7");
      expect(text).not.toContain("NATIONAL-REAL-7");
    }
    if (type === "salaryRevision") expect(text).toContain("123.456");
    await page
      .getByRole("button", { name: "Start another letter", exact: true })
      .click();
  }
  expect((await state(request)).letters).toHaveLength(9);
  await historyTab(page).click();
  const history = page.getByRole("table", {
    name: "Letter history",
    exact: true,
  });
  await expect(history).toBeVisible();
  // Types read as registry labels, never as raw keys such as "salaryRevision".
  await expect(
    history.getByText("Salary revision", { exact: true }),
  ).toBeVisible();
  await expect(history.getByText("salaryRevision")).toHaveCount(0);
  await visual(page, `history-${info.project.name}`);
  const download = page.waitForEvent("download");
  await downloadLetterButton(page, 9).click();
  await (
    await download
  ).saveAs(`${artifacts}/history-undertaking-${info.project.name}.pdf`);
  // Delete lives in the row's kebab menu and confirms in an alert dialog.
  await page
    .getByRole("button", { name: /^Actions for .*\(letter 9\)$/ })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete letter", exact: true })
    .click();
  await expect(downloadLetterButton(page, 9)).toHaveCount(0);
  expect((await state(request)).letters).toHaveLength(8);
});
test("built hidden worker warning has cancel/blank continue and no masked identifiers in PDF", async ({
  page,
  request,
}, info) => {
  test.setTimeout(60000);
  await login(page, request, "member");
  await page.goto("/org/21/letters");
  await chooseOption(
    page.getByLabel("Letter type", { exact: true }),
    "Undertaking Letter",
  );
  await page
    .getByLabel("Contractor / Client name", { exact: false })
    .fill("Contractor");
  await page.getByRole("button", { name: "Generate and archive PDF" }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName(
    "ID numbers are hidden",
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await state(request)).letters).toHaveLength(0);
  await page.getByRole("button", { name: "Generate and archive PDF" }).click();
  await mkdir(artifacts, { recursive: true });
  const text = await downloadPdf(
    page,
    "Generate anyway",
    `${artifacts}/undertaking-blank-${info.project.name}.pdf`,
  );
  expect(text).not.toContain("••");
  expect(text).not.toContain("PASSPORT-REAL");
  expect(
    (await state(request)).requests.filter((r: { path: string }) =>
      r.path.endsWith("/pii"),
    ),
  ).toHaveLength(0);
});
test("built stamper accepts bounded SVG, selected rotated PDF page, drag keyboard and unchanged nonselected pages", async ({
  page,
  request,
}, info) => {
  test.setTimeout(120000);
  await login(page, request);
  await page.goto("/org/21/doc_stamper");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 3; i++) {
    const p = pdf.addPage([300 + i * 20, 400 + i * 30]);
    p.drawText(`SOURCE PAGE ${i + 1}`, { x: 20, y: 340, font, size: 14 });
    p.drawRectangle({
      x: 20,
      y: 20,
      width: 80,
      height: 40,
      color: rgb(0.7, 0.8, 0.9),
    });
    if (i === 1) p.setRotation(degrees(90));
  }
  await page.getByLabel("Upload document", { exact: true }).setInputFiles({
    name: "source-three.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await pdf.save()),
  });
  await expect(
    page.getByRole("img", { name: "Document page 1", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Upload custom stamp", { exact: true }).setInputFiles({
    name: "mark.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ff0000"/></svg>',
    ),
  });
  await expect(
    page.getByText("Custom stamp: mark.svg", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("Show signature", { exact: true }).uncheck();
  await page.getByLabel("Show stamp", { exact: true }).uncheck();
  await mkdir(artifacts, { recursive: true });
  await downloadPdf(
    page,
    "Export stamped PDF",
    `${artifacts}/stamp-baseline-${info.project.name}.pdf`,
  );
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(
    page.getByRole("img", { name: "Document page 2", exact: true }),
  ).toBeVisible();
  // Both marks default to the previewed page.
  await expect(page.getByLabel("Company stamp pages", { exact: true })).toHaveValue(
    "Current page (2)",
  );
  await openCoordinates(page);
  await page.getByLabel("Show stamp", { exact: true }).check();
  const move = page.getByRole("button", { name: "Move stamp", exact: true });
  await move.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("stamp x (%)", { exact: true })).toHaveValue(
    "56",
  );
  await page.keyboard.press("+");
  await expect(page.getByLabel("stamp width (%)", { exact: true })).toHaveValue(
    "20",
  );
  await move.scrollIntoViewIfNeeded();
  const box = await move.boundingBox();
  const canvas = await page
    .getByRole("group", { name: "Stamp placement on page 2", exact: true })
    .boundingBox();
  if (!box || !canvas) throw Error("Placement geometry unavailable");
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(
    box.x + 5 + canvas.width * 0.05,
    box.y + 5 + canvas.height * 0.02,
    { steps: 5 },
  );
  await page.mouse.up();
  expect(
    Number(await page.getByLabel("stamp x (%)", { exact: true }).inputValue()),
  ).toBeCloseTo(61, 0);
  await expect(page.getByLabel("stamp width (%)", { exact: true })).toHaveValue(
    "20",
  );
  await expect(page.getByRole("button", { name: "Resize stamp", exact: true })).toHaveCount(0);
  await downloadPdf(
    page,
    "Export stamped PDF",
    `${artifacts}/stamp-selected-${info.project.name}.pdf`,
  );
  for (const name of ["baseline", "selected"])
    execFileSync("pdftoppm", [
      "-r",
      "72",
      "-png",
      `${artifacts}/stamp-${name}-${info.project.name}.pdf`,
      `${artifacts}/${name}-${info.project.name}`,
    ]);
  const hash = async (name: string, n: number) =>
    createHash("sha256")
      .update(
        await readFile(`${artifacts}/${name}-${info.project.name}-${n}.png`),
      )
      .digest("hex");
  expect(await hash("selected", 1)).toBe(await hash("baseline", 1));
  expect(await hash("selected", 3)).toBe(await hash("baseline", 3));
  expect(await hash("selected", 2)).not.toBe(await hash("baseline", 2));
  await visual(page, `stamper-${info.project.name}`);
  expect(errors).toEqual([]);
});

test("stamper independently applies linked marks and moves without resizing on mobile and desktop", async ({ page, request }) => {
  test.setTimeout(120000);
  await login(page, request);
  await page.goto("/org/21/doc_stamper");
  const source = await PDFDocument.create();
  source.addPage([300, 400]);
  source.addPage([400, 300]).setRotation(degrees(90));
  source.addPage([350, 500]);
  await page.getByLabel("Upload document", { exact: true }).setInputFiles({
    name: "multi-page.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await source.save()),
  });
  await expect(page.getByRole("img", { name: "Document page 1" })).toBeVisible();
  await chooseOption(page.getByLabel("Company stamp pages"), "All pages (3)");
  await chooseOption(page.getByLabel("Signature pages"), "Selected pages");
  const selection = page.getByLabel("Signature selected pages");
  await selection.fill("2-3");
  await expect(page.getByText("SIGNATURE · PREVIEW ONLY")).toBeVisible();

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await openCoordinates(page);
    const move = page.getByRole("button", { name: "Move stamp", exact: true });
    await move.scrollIntoViewIfNeeded();
    const box = await move.boundingBox();
    if (!box) throw Error("Placement geometry unavailable");
    const beforeWidth = await page.getByLabel("stamp width (%)").inputValue();
    const beforeHeight = await page.getByLabel("stamp height (%)").inputValue();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 12, box.y + box.height / 2 - 8, { steps: 3 });
    await page.mouse.up();
    await expect(page.getByLabel("stamp width (%)")).toHaveValue(beforeWidth);
    await expect(page.getByLabel("stamp height (%)")).toHaveValue(beforeHeight);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include(".stamper-split-layout").analyze()).violations).toEqual([]);
  }
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByRole("img", { name: "Document page 2" })).toBeVisible();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export stamped PDF" }).click();
  const path = await (await pending).path();
  if (!path) throw Error("Export download unavailable");
  const output = await PDFDocument.load(await readFile(path));
  expect(output.getPages().map((p) => p.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys().length ?? 0)).toEqual([1, 2, 2]);
});
test("built viewer/module denial and late payroll response after organization switch", async ({
  page,
  request,
}, info) => {
  test.setTimeout(60000);
  await login(page, request, "viewer");
  await page.goto("/org/21/payroll");
  await expect(
    page.getByRole("link", { name: "October Payroll", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "New pay run" })).toHaveCount(
    0,
  );
  await request.post(`${api}/testing/options`, { data: { modules: [] } });
  await page.reload();
  await expect(
    page.getByText("This page is unavailable in your workspace."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await login(page, request, "owner", { status: "APPROVED", holdPay: true });
  await page.goto("/org/21/payroll/1");
  await page
    .getByRole("button", { name: "Disburse payroll", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Confirm payout", exact: true })
    .click();
  await chooseOrganization(page, "Beta");
  await request.post(`${api}/testing/release-pay`);
  await expect(page.getByText("October Payroll", { exact: true })).toHaveCount(
    0,
  );
  await visual(page, `identity-${info.project.name}`);
});

test("built before-header transport replay uses one opaque command identity and one payout effect", async ({
  page,
  request,
}, info) => {
  await page.addInitScript(() => {
    const original = globalThis.fetch;
    (window as unknown as { payDispatches: number }).payDispatches = 0;
    globalThis.fetch = (input, init) => {
      if (String(input).endsWith("/pay") && init?.method === "POST")
        (window as unknown as { payDispatches: number }).payDispatches++;
      return original(input, init);
    };
  });
  await login(page, request, "owner", {
    status: "APPROVED",
    dropPayBeforeHeaders: true,
  });
  await page.goto("/org/21/payroll/1");
  await page
    .getByRole("button", { name: "Disburse payroll", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Confirm payout", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const persisted = await state(request);
  const requests = persisted.requests.filter((r: { path: string }) =>
    r.path.endsWith("/pay"),
  );
  expect(requests.length).toBeGreaterThan(1);
  expect(new Set(requests.map((r: { key: string }) => r.key)).size).toBe(1);
  expect(requests[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(
    persisted.writes.filter((r: { path: string }) => r.path.endsWith("/pay")),
  ).toHaveLength(1);
  expect(
    await page.evaluate(
      () => (window as unknown as { payDispatches: number }).payDispatches,
    ),
  ).toBe(1);
  await writeFile(
    `${artifacts}/transport-replay-${info.project.name}.json`,
    JSON.stringify(
      {
        httpRequests: requests.length,
        jsDispatches: 1,
        businessEffects: 1,
        keys: requests.map((r: { key: string }) => r.key),
      },
      null,
      2,
    ),
  );
});
test("built payroll create schema validation edit cancel and delete retain server metadata", async ({
  page,
  request,
}, info) => {
  await login(page, request);
  await page.goto("/org/21/payroll");
  await page
    .getByRole("button", { name: "New pay run", exact: true })
    .first()
    .click();
  await page.getByLabel("Payroll title", { exact: false }).fill("");
  await page.getByRole("button", { name: "Save payroll", exact: true }).click();
  await expect(
    page.getByLabel("Payroll title", { exact: false }),
  ).toHaveAttribute("aria-invalid", "true");
  expect((await state(request)).writes).toHaveLength(0);
  await page.getByLabel("Payroll title", { exact: false }).fill("Test payroll");
  await page.getByRole("button", { name: "Save payroll", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Test payroll", exact: true }).click();
  await page.getByRole("button", { name: "Edit payroll", exact: true }).click();
  await page.getByLabel("Notes", { exact: true }).fill("Reviewed period");
  await page.getByRole("button", { name: "Save payroll", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Reviewed period", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Actions for Test payroll/ }).click();
  await page.getByRole("menuitem", { name: "Cancel payroll", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm cancel", exact: true })
    .click();
  await expect(
    page.getByText("Cancelled", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Actions for Test payroll/ }).click();
  await page.getByRole("menuitem", { name: "Delete payroll", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm delete", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "Test payroll", exact: true }),
  ).toHaveCount(0);
  expect((await state(request)).runs).toHaveLength(1);
  await visual(page, `payroll-list-${info.project.name}`);
});
test("built archive success local download failure retries bytes only and denied history download stays explicit", async ({
  page,
  request,
}, info) => {
  await page.addInitScript(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (
        this.download.endsWith(".pdf") &&
        (window as unknown as { failLocalSave: boolean }).failLocalSave
      )
        throw Error("Local download unavailable");
      return click.call(this);
    };
  });
  await login(page, request);
  await page.goto("/org/21/letters");
  await page.getByLabel("Employee name", { exact: false }).fill("Ada Worker");
  await page.evaluate(() => {
    (window as unknown as { failLocalSave: boolean }).failLocalSave = true;
  });
  await page
    .getByRole("button", { name: "Generate and archive PDF", exact: true })
    .click();
  await expect(
    page.getByText(/Local download failed; retry downloads the existing PDF/),
  ).toBeVisible();
  expect((await state(request)).letters).toHaveLength(1);
  await page.evaluate(() => {
    (window as unknown as { failLocalSave: boolean }).failLocalSave = false;
  });
  const text = await downloadPdf(
    page,
    "Retry local download",
    `${artifacts}/retry-local-${info.project.name}.pdf`,
  );
  expect(text).toContain("Ada Worker");
  expect((await state(request)).letters).toHaveLength(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await historyTab(page).click();
  await request.post(`${api}/testing/options`, {
    data: { denyDownload: true },
  });
  await downloadLetterButton(page, 1).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await visual(page, `history-denied-${info.project.name}`);
});
test("built pending audited PII reveal is discarded on organization replacement", async ({
  page,
  request,
}, info) => {
  await login(page, request, "owner", { holdReveal: true });
  await page.goto("/org/21/letters");
  await chooseOption(
    page.getByLabel("Letter type", { exact: true }),
    "Undertaking Letter",
  );
  await page
    .getByLabel("Contractor / Client name", { exact: false })
    .fill("Contractor");
  await page
    .getByRole("button", { name: "Generate and archive PDF", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await state(request)).requests.filter((r: { path: string }) =>
          r.path.endsWith("/pii"),
        ).length,
    )
    .toBe(1);
  await chooseOrganization(page, "Beta");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Organization", exact: true }),
  ).toHaveValue("Alpha");
  await expect(
    page.getByLabel("Contractor / Client name", { exact: false }),
  ).toHaveValue("Contractor");
  await chooseOrganization(page, "Beta");
  await page.getByRole("button", { name: "Leave page", exact: true }).click();
  await request.post(`${api}/testing/release-reveal`);
  // Leaving lands on the new org's root, which redirects to its first enabled module (Employees).
  await expect(
    page.getByRole("heading", { name: "Employees", exact: true }),
  ).toBeVisible();
  expect((await state(request)).letters).toHaveLength(0);
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).not.toContain("PASSPORT-REAL");
  await visual(page, `pii-identity-${info.project.name}`);
});

test("built local PNG JPEG inputs preserve image page dimensions and reject unsafe or oversized files", async ({
  page,
  request,
}, info) => {
  await login(page, request);
  await page.goto("/org/21/doc_stamper");
  for (const [type, ext] of [
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
  ]) {
    const encoded = await page.evaluate((type) => {
      const canvas = document.createElement("canvas");
      canvas.width = 120;
      canvas.height = 80;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 120, 80);
      ctx.fillStyle = "navy";
      ctx.fillRect(10, 10, 40, 30);
      return canvas.toDataURL(type).split(",")[1]!;
    }, type!);
    await page.getByLabel("Upload document", { exact: true }).setInputFiles({
      name: `source.${ext}`,
      mimeType: type!,
      buffer: Buffer.from(encoded, "base64"),
    });
    await expect(
      page.getByRole("img", { name: "Document page 1", exact: true }),
    ).toBeVisible();
    await page.getByLabel("Show stamp", { exact: true }).uncheck();
    await page.getByLabel("Show signature", { exact: true }).uncheck();
    const path = `${artifacts}/image-${ext}-${info.project.name}.pdf`;
    await downloadPdf(page, "Export stamped PDF", path);
    const output = await PDFDocument.load(await readFile(path));
    expect(output.getPages().map((p) => p.getSize())).toEqual([
      { width: 120, height: 80 },
    ]);
  }
  await page.getByLabel("Upload custom stamp", { exact: true }).setInputFiles({
    name: "unsafe.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="fetch(\'https://invalid.test\')"/>',
    ),
  });
  await expect(page.getByText(/Unable to read mark/)).toBeVisible();
  const oversized = Buffer.alloc(33);
  Buffer.from([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  ]).copy(oversized);
  oversized.writeUInt32BE(100000, 16);
  oversized.writeUInt32BE(100000, 20);
  await page.getByLabel("Upload document", { exact: true }).setInputFiles({
    name: "too-large.png",
    mimeType: "image/png",
    buffer: oversized,
  });
  await expect(page.getByText(/Unable to read document/)).toBeVisible();
  const pdf = await PDFDocument.create();
  for (let n = 0; n < 101; n++) pdf.addPage([72, 72]);
  await page.getByLabel("Upload document", { exact: true }).setInputFiles({
    name: "101-pages.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.getByText(/Unable to read document/)).toBeVisible();
  expect((await state(request)).writes).toHaveLength(0);
  await visual(page, `file-bounds-${info.project.name}`);
});

test("built uncertain archive survives failed history reads and fresh review permits only a new intentional letter", async ({
  page,
  request,
}, info) => {
  await login(page, request, "owner", { dropArchive: true, denyHistory: true });
  await page.goto("/org/21/letters");
  await page.getByLabel("Employee name", { exact: false }).fill("Ada First");
  await page.getByLabel("Joining date", { exact: true }).fill("");
  await page.getByLabel("Last working day", { exact: true }).fill("");
  await chooseOption(
    page.getByLabel("Letter type", { exact: true }),
    "Promotion & Role Change",
  );
  await page.getByLabel("New role / title", { exact: true }).fill("Lead");
  await page
    .getByRole("button", { name: "Generate and archive PDF", exact: true })
    .click();
  await expect(
    page.getByText(/The archive outcome is uncertain/),
  ).toBeVisible();
  // The failed history read shows the DataTable error state with the server's message,
  // not a fixed "Unable to load letter history." string.
  const historyFailure = async () => {
    await expect(
      page.getByText("Could not load Letter history", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/temporarily unavailable/i)).toBeVisible();
    await expect(page.getByText("Unable to load letter history.")).toHaveCount(
      0,
    );
  };
  await historyTab(page).click();
  await historyFailure();
  await generatorTab(page).click();
  await expect(
    page.getByRole("button", { name: "Generate and archive PDF", exact: true }),
  ).toBeDisabled();
  await historyTab(page).click();
  await historyFailure();
  await request.post(`${api}/testing/options`, {
    data: { dropArchive: false, denyHistory: false },
  });
  await page
    .getByRole("button", { name: "Refresh letter history", exact: true })
    .click();
  await expect(page.getByText("Ada First", { exact: true })).toBeVisible();
  expect((await state(request)).letters).toHaveLength(1);
  await generatorTab(page).click();
  await expect(
    page.getByRole("button", { name: "Generate and archive PDF", exact: true }),
  ).toBeEnabled();
  await page.getByLabel("Employee name", { exact: false }).fill("Ada Second");
  const text = await downloadPdf(
    page,
    "Generate and archive PDF",
    `${artifacts}/review-new-letter-${info.project.name}.pdf`,
  );
  expect(text).toContain("Ada Second");
  const records = (await state(request)).letters;
  expect(records).toHaveLength(2);
  expect(
    records.filter(
      (r: { candidate_name: string }) => r.candidate_name === "Ada First",
    ),
  ).toHaveLength(1);
  await visual(page, `archive-review-${info.project.name}`);
});

test("review fix nonsquare SVG latest-selection races preserve preview and exported placement", async ({
  page,
  request,
}, info) => {
  test.setTimeout(90000);
  await login(page, request);
  await page.addInitScript(() => {
    const original = HTMLImageElement.prototype.decode;
    const held = new Map<string, (() => void)[]>();
    const released = new Set<string>();
    const gates = {
      waiting: [] as string[],
      release: (name: string) => {
        released.add(name);
        held.get(name)?.forEach((resolve) => resolve());
        held.delete(name);
      },
    };
    Object.assign(window, { markDecodeGates: gates });
    HTMLImageElement.prototype.decode = async function () {
      if (this.src.startsWith("blob:")) {
        const text = await (await fetch(this.src)).text();
        const name = /<svg[^>]*id="([^"]+)"/.exec(text)?.[1];
        if (
          name &&
          !released.has(name) &&
          ["Layer_1", "slow-A", "slow-B"].includes(name)
        ) {
          gates.waiting.push(name);
          await new Promise<void>((resolve) =>
            held.set(name, [...(held.get(name) ?? []), resolve]),
          );
        }
      }
      return original.call(this);
    };
  });
  await page.goto("/org/21/doc_stamper");
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 150]);
  await page
    .getByLabel("Upload document", { exact: true })
    .setInputFiles({
      name: "geometry.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await pdf.save()),
    });
  await expect(
    page.getByRole("img", { name: "Document page 1", exact: true }),
  ).toBeVisible();
  const waiting = async () =>
    page.evaluate(
      () =>
        (window as unknown as { markDecodeGates: { waiting: string[] } })
          .markDecodeGates.waiting,
    );
  const release = async (name: string) =>
    page.evaluate(
      (name) =>
        (
          window as unknown as {
            markDecodeGates: { release: (name: string) => void };
          }
        ).markDecodeGates.release(name),
      name,
    );
  await expect
    .poll(
      async () => (await waiting()).filter((name) => name === "Layer_1").length,
    )
    .toBeGreaterThanOrEqual(1);
  const svg = (name: string, color: string) => ({
    name: `${name}.svg`,
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" id="${name}" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="${color}"/></svg>`,
    ),
  });
  await page
    .getByLabel("Upload custom stamp", { exact: true })
    .setInputFiles(svg("custom-C", "#ff0000"));
  await expect(
    page.getByText("Custom stamp: custom-C.svg", { exact: true }),
  ).toBeVisible();
  await release("Layer_1");
  await expect(
    page.getByRole("button", { name: "Export stamped PDF", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText("Custom stamp: custom-C.svg", { exact: true }),
  ).toBeVisible();
  const markPixel = async () =>
    page
      .getByRole("img", { name: "stamp", exact: true })
      .evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return {
          width: c.width,
          height: c.height,
          pixel: [...ctx.getImageData(0, 0, 1, 1).data],
        };
      });
  expect(await markPixel()).toEqual({
    width: 625,
    height: 313,
    pixel: [255, 0, 0, 255],
  });
  await page.getByLabel("Show signature", { exact: true }).uncheck();
  await page
    .getByLabel("Upload custom stamp", { exact: true })
    .setInputFiles(svg("slow-A", "#ff0000"));
  await expect
    .poll(async () => (await waiting()).includes("slow-A"))
    .toBe(true);
  const downloads: string[] = [];
  page.on("download", (download) =>
    downloads.push(download.suggestedFilename()),
  );
  await expect(
    page.getByRole("button", { name: "Export stamped PDF", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Export stamped PDF", exact: true })
    .evaluate((button) =>
      (button.closest("form") as HTMLFormElement).requestSubmit(),
    );
  await page
    .getByLabel("Upload custom stamp", { exact: true })
    .setInputFiles(svg("slow-B", "#0000ff"));
  await expect
    .poll(async () => (await waiting()).includes("slow-B"))
    .toBe(true);
  await release("slow-B");
  await expect(
    page.getByText("Custom stamp: slow-B.svg", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Export stamped PDF", exact: true }),
  ).toBeEnabled();
  expect(downloads).toEqual([]);
  await release("slow-A");
  expect(await markPixel()).toEqual({
    width: 625,
    height: 313,
    pixel: [0, 0, 255, 255],
  });
  await expect(
    page.getByText("Custom stamp: slow-B.svg", { exact: true }),
  ).toBeVisible();
  await openCoordinates(page);
  for (const [field, value] of [
    ["x", "10"],
    ["y", "20"],
    ["width", "40"],
    ["height", "40"],
  ])
    await page.getByLabel(`stamp ${field} (%)`, { exact: true }).fill(value!);
  const path = `${artifacts}/fix1-nonsquare-${info.project.name}.pdf`;
  await downloadPdf(page, "Export stamped PDF", path);
  execFileSync("pdftoppm", [
    "-r",
    "72",
    "-singlefile",
    "-png",
    path,
    `${artifacts}/fix1-nonsquare-${info.project.name}`,
  ]);
  const geometry = JSON.parse(
    execFileSync(
      "python3",
      [
        "-c",
        `from PIL import Image; import json,sys
im=Image.open(sys.argv[1]).convert('RGB');p=im.load();pts=[(x,y) for y in range(im.height) for x in range(im.width) if p[x,y][2]>200 and p[x,y][0]<30 and p[x,y][1]<30];print(json.dumps({'width':im.width,'height':im.height,'bounds':[min(x for x,y in pts),min(y for x,y in pts),max(x for x,y in pts)+1,max(y for x,y in pts)+1]}))`,
        `${artifacts}/fix1-nonsquare-${info.project.name}.png`,
      ],
      { encoding: "utf8" },
    ),
  );
  await writeFile(
    `${artifacts}/fix1-nonsquare-${info.project.name}-geometry.json`,
    JSON.stringify(geometry, null, 2),
  );
  const [left, top, right, bottom] = geometry.bounds;
  expect(left / geometry.width).toBeCloseTo(0.1, 2);
  expect(top / geometry.height).toBeCloseTo(0.2, 2);
  expect((right - left) / geometry.width).toBeCloseTo(0.4, 2);
  expect((bottom - top) / geometry.height).toBeCloseTo(0.4, 2);
  await visual(page, `fix1-mark-races-${info.project.name}`);
});

test("review fix dirty letter History Cancel retains inputs workers and Leave page clears private draft", async ({
  page,
  request,
}, info) => {
  await login(page, request);
  await page.goto("/org/21/letters");
  await page
    .getByLabel("Employee name", { exact: false })
    .fill("Unfinished Ada");
  await chooseOption(
    page.getByLabel("Letter type", { exact: true }),
    "Undertaking Letter",
  );
  await page
    .getByLabel("Contractor / Client name", { exact: false })
    .fill("Private contractor draft");
  await page
    .getByRole("button", { name: "Clear workers", exact: true })
    .click();
  const worker = page.getByRole("checkbox", {
    name: "Ada Worker",
    exact: false,
  });
  await worker.check();
  // Leaving the generator is guarded by the shared route prompt (the custom "Discard unfinished
  // letter?" dialog was removed); History is a URL change, so the blocker owns it.
  await historyTab(page).click();
  await expect(page.getByRole("alertdialog")).toHaveAccessibleName(
    "Leave without saving?",
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(generatorTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(worker).toBeChecked();
  await expect(
    page.getByLabel("Contractor / Client name", { exact: false }),
  ).toHaveValue("Private contractor draft");
  await chooseOption(
    page.getByLabel("Letter type", { exact: true }),
    "Experience Letter",
  );
  await expect(page.getByLabel("Employee name", { exact: false })).toHaveValue(
    "Unfinished Ada",
  );
  await historyTab(page).click();
  await page.getByRole("button", { name: "Leave page", exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Letter history", exact: true }),
  ).toBeVisible();
  await generatorTab(page).click();
  await expect(page.getByLabel("Employee name", { exact: false })).toHaveValue(
    "",
  );
  expect((await state(request)).letters).toHaveLength(0);
  expect(
    (await state(request)).requests.filter((r: { path: string }) =>
      r.path.endsWith("/pii"),
    ),
  ).toHaveLength(0);
  await visual(page, `fix1-dirty-tabs-${info.project.name}`);
});
