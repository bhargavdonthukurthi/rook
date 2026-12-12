import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { chooseOption } from "./fixtures/select";
const artifacts =
  "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task8/browser-final-captures";
const api = "http://127.0.0.1:4185";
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
  await page.getByRole("button", { name: /Account menu/ }).click();
  await expect(
    page
      .getByRole("menu")
      .getByText(role.charAt(0).toUpperCase() + role.slice(1), { exact: true }),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
const breadcrumbEmployees = (page: Page) =>
  page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Employees", exact: true });
const state = async (request: APIRequestContext) =>
  (await request.get(`${api}/testing/state`)).json();
async function week(page: Page) {
  // Weekly entry is a tab of the timesheets page (?view=weekly); the date jump is "Jump to date".
  await page.goto("/org/21/timesheets?view=weekly");
  await page.getByLabel("Jump to date").fill("2026-10-12");
  await expect(
    page.getByRole("table", { name: "Weekly timesheets" }),
  ).toContainText("Ada Worker");
}
async function hub(page: Page, id = 7) {
  await page.goto(`/org/21/employees/${id}`);
  await page.getByRole("tab", { name: "Financial Hub", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Employee financials", exact: true }),
  ).toBeVisible();
}
async function visual(page: Page, name: string) {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true });
  const result = await new AxeBuilder({ page }).analyze();
  await writeFile(
    `${artifacts}/${name}-axe.json`,
    JSON.stringify(result.violations, null, 2),
  );
  expect(result.violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}
test("built weekly allocation, partial receipts, persisted retry, submit approve lock and responsive a11y", async ({
  page,
  request,
}, info) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page, request, "owner", { failTuesday: true });
  await week(page);
  await expect(page.getByText("KWD", { exact: false }).first()).toBeVisible();
  await visual(page, `week-${info.project.name}`);
  await page.getByRole("button", { name: /^Log Week Timesheet$/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /Fill first row: 8 h Mon–Sat/ })
    .click();
  await expect(dialog.getByLabel("Site Sat hours")).toHaveValue("8");
  await expect(dialog.getByLabel("Site Sun hours")).toHaveValue("");
  await dialog.getByRole("button", { name: "Clear all hours" }).click();
  await dialog.getByLabel("Site Mon hours").fill("8");
  await dialog.getByLabel("Site Tue hours").fill("4");
  await dialog.getByLabel("Site Wed hours").fill("5");
  await dialog.getByLabel("Site Sun hours").fill("4");
  await dialog
    .getByRole("button", { name: "Save Timesheet", exact: true })
    .click();
  await expect(dialog.getByText(/Some entries failed/)).toBeVisible();
  await expect(dialog.getByLabel("Site Tue hours")).toHaveValue("");
  await expect(dialog.getByLabel("Site Wed hours")).toHaveValue("5");
  await visual(page, `week-partial-${info.project.name}`);
  const partial = await state(request);
  const sunday = partial.writes.find(
    (w: { body: { work_date: string } }) => w.body.work_date === "2026-10-18",
  );
  expect(sunday.body).toMatchObject({ regular_hours: 0, overtime_hours: 4 });
  for (const key of [
    "cost_rate_minor",
    "cost_overtime_rate_minor",
    "billing_rate_minor",
    "billing_overtime_rate_minor",
  ])
    expect(sunday.body).not.toHaveProperty(key);
  await request.post(`${api}/testing/options`, {
    data: { failTuesday: false },
  });
  await dialog.getByLabel("Site Tue hours").fill("4");
  await dialog
    .getByRole("button", { name: "Save Timesheet", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    (await state(request)).timesheets.filter(
      (e: { work_date: string }) => e.work_date === "2026-10-14",
    ),
  ).toHaveLength(1);
  // Bulk submit/approve/lock go through a confirmation alertdialog that states count and hours.
  await page.getByRole("button", { name: /^Submit Drafts \(\d+\)$/ }).click();
  await page
    .getByRole("button", { name: "Confirm submit", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByRole("button", { name: /^Approve All \(\d+\)$/ }).click();
  await page
    .getByRole("button", { name: "Confirm approve", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  // Locking a week is a row action in the worker's kebab menu.
  await page
    .getByRole("button", { name: "Actions for Ada Worker", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Lock week", exact: true }).click();
  await page.getByRole("button", { name: "Confirm lock", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "Weekly timesheets" }),
  ).toContainText("Locked");
  await expect(
    page.getByRole("button", { name: /^Edit Ada Worker/ }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});
test("built advance and loan workflows retain authoritative precision, metadata, supported dates and notes", async ({
  page,
  request,
}, info) => {
  test.setTimeout(60000);
  await login(page, request, "owner", { legacyLoanCurrency: true });
  await hub(page);
  await expect(
    page.getByText(/Records use different currencies/),
  ).toBeVisible();
  await visual(page, `finance-${info.project.name}`);
  await page.getByRole("tab", { name: "Advances", exact: true }).click();
  await page.getByRole("button", { name: "Edit ADV-1", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Amount (KWD)")).toHaveValue("12.345");
  await dialog.getByLabel(/^Purpose/).fill("New travel");
  await dialog
    .getByRole("button", { name: "Save advance", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await state(request)).writes[0].body).toMatchObject({
    amount_minor: 12345,
    meta_json: { unknown: { keep: 1 }, purpose: "New travel" },
  });
  await page.getByRole("button", { name: "Actions for ADV-1", exact: true }).click();
  await page.getByRole("menuitem", { name: "Disburse", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(/A payment reference is not recorded/),
  ).toBeVisible();
  await dialog.getByLabel("Disbursal date").fill("2026-10-16");
  await dialog
    .getByRole("button", { name: "Confirm disburse", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Repay ADV-1", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Repayment amount (KWD)").fill("12.346");
  await dialog
    .getByRole("button", { name: "Confirm repay", exact: true })
    .click();
  await expect(
    dialog.getByText("Cannot exceed outstanding balance."),
  ).toBeVisible();
  await dialog.getByLabel("Repayment amount (KWD)").fill("12.345");
  await dialog.getByLabel("Repayment date").fill("2026-10-17");
  await dialog.getByLabel("Notes", { exact: true }).fill("Receipt notes");
  await dialog
    .getByRole("button", { name: "Confirm repay", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await state(request)).writes.at(-1).body).toMatchObject({
    amount_minor: 12345,
    repayment_date: "2026-10-17",
    notes: "Receipt notes",
  });
  await page.getByRole("tab", { name: "Loans", exact: true }).click();
  await page.getByRole("button", { name: "New loan", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Principal amount (KWD)").fill("100.001");
  await dialog.getByLabel("Term months").fill("3");
  await dialog.getByLabel(/^Purpose/).fill("Tools");
  await dialog.getByRole("button", { name: "Save loan", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const loanState = await state(request),
    created = loanState.loans.find((r: { id: number }) => r.id !== 2);
  expect(created.monthly_installment_minor).toBe(33333);
  expect(loanState.writes.at(-1).body).not.toHaveProperty(
    "monthly_installment_minor",
  );
  await page
    .getByRole("button", { name: `Edit ${created.loan_number}`, exact: true })
    .click();
  await expect(page.getByLabel("Principal amount (KWD)")).toHaveAttribute(
    "readonly",
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("button", {
      name: `Actions for ${created.loan_number}`,
      exact: true,
    })
    .click();
  await page.getByRole("menuitem", { name: "Disburse", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm disburse", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Repay LN-2", exact: true }).click();
  await expect(page.getByLabel("Repayment amount (KWD)")).toHaveValue("0.123");
  await page.getByLabel("Repayment amount (KWD)").fill("0.124");
  await page
    .getByRole("button", { name: "Confirm repay", exact: true })
    .click();
  await expect(
    page.getByText("Cannot exceed outstanding balance."),
  ).toBeVisible();
  await page.getByLabel("Repayment amount (KWD)").fill("0.122");
  await page
    .getByRole("button", { name: "Confirm repay", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const repaid = await state(request);
  expect(repaid.writes.at(-1).body.amount_minor).toBe(122);
  expect(repaid.loans.find((r: { id: number }) => r.id === 2)).toMatchObject({
    status: "ACTIVE",
    balance_minor: 1,
  });
});
test("built reimbursement create edit submit reject approve pay and 0-decimal original currency", async ({
  page,
  request,
}, info) => {
  test.setTimeout(60000);
  await login(page, request);
  await hub(page);
  await page.getByRole("tab", { name: "Reimbursements", exact: true }).click();
  await expect(
    page.getByRole("table", { name: "Employee reimbursements" }),
  ).toContainText("¥1,234");
  await page.getByRole("button", { name: "New claim", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^Claim title/).fill("Site fuel");
  await dialog.getByLabel("Amount (KWD)").fill("1.234");
  await chooseOption(dialog.getByLabel("Expense category"), "FUEL");
  await chooseOption(dialog.getByLabel("Attributed project"), "Site");
  await dialog.getByLabel("Billable to client").check();
  await dialog
    .getByLabel("Receipt link (URL)")
    .fill("https://example.test/receipt.pdf");
  await dialog.getByLabel("Description / item details").fill("Fuel receipt");
  await dialog.getByRole("button", { name: "Save claim", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const claim = (await state(request)).claims.find(
    (r: { id: number }) => r.id !== 3,
  );
  expect(claim).toMatchObject({
    amount_minor: 1234,
    project_id: 5,
    is_billable: true,
  });
  // Edit is the row's inline primary; Submit/Reject/Approve/Pay live in the row kebab.
  await page
    .getByRole("button", { name: `Actions for ${claim.claim_number}`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Submit", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm submit", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: `Actions for ${claim.claim_number}`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Reject", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Confirm reject", exact: true })
    .click();
  expect((await state(request)).writes.at(-1).path).toContain("/submit");
  await dialog.getByLabel(/^Rejection reason/).fill("Missing receipt");
  await dialog
    .getByRole("button", { name: "Confirm reject", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for EXP-3", exact: true }).click();
  await page.getByRole("menuitem", { name: "Submit", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm submit", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for EXP-3", exact: true }).click();
  await page.getByRole("menuitem", { name: "Approve", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm approve", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for EXP-3", exact: true }).click();
  await page.getByRole("menuitem", { name: "Pay", exact: true }).click();
  await chooseOption(page.getByLabel("Payment method"), "Included in payroll");
  await page.getByLabel("Paid date").fill("2026-10-18");
  await page
    .getByLabel("Notes", { exact: true })
    .fill("Payroll reference note");
  await page.getByRole("button", { name: "Confirm pay", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await state(request)).writes.at(-1).body).toMatchObject({
    payment_method: "PAYROLL",
    paid_date: "2026-10-18",
    notes: "Payroll reference note",
  });
  await visual(page, `claims-${info.project.name}`);
});
test("built role/module gates preserve viewer identity through refresh/reload and avoid disabled feature reads", async ({
  page,
  request,
}) => {
  await login(page, request, "viewer", { modules: ["projects"] });
  await week(page);
  await page.reload();
  await expectRole(page, "viewer");
  await expect(
    page.getByRole("button", { name: /^Log Week Timesheet$/i }),
  ).toHaveCount(0);
  let fixture = await state(request);
  expect(
    fixture.requests.filter((r: { path: string }) =>
      r.path.includes("/employees"),
    ),
  ).toHaveLength(0);
  expect(
    fixture.requests.every((r: { role: string }) => r.role === "viewer"),
  ).toBe(true);
  await page.goto("/org/21/employees/7");
  await expect(
    page.getByText("This page is unavailable in your workspace."),
  ).toBeVisible();
  fixture = await state(request);
  expect(
    fixture.requests.filter((r: { path: string }) =>
      /advances|loans|reimbursements|financial-summary|ledger/.test(r.path),
    ),
  ).toHaveLength(0);
  await request.post(`${api}/testing/options`, { data: { modules: [] } });
  await page.goto("/org/21/timesheets");
  await expect(
    page.getByText("This page is unavailable in your workspace."),
  ).toBeVisible();
});
test("built member finance controls use actual backend roles and never read manager-only compensation", async ({
  page,
  request,
}) => {
  await login(page, request, "member");
  await hub(page);
  await page.reload();
  await page.getByRole("tab", { name: "Financial Hub", exact: true }).click();
  await expectRole(page, "member");
  await page.getByRole("tab", { name: "Loans", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "New loan", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Repay LN-2", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Advances", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Request advance", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit ADV-1", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Reimbursements", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Edit EXP-3", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Delete EXP-3", exact: true }),
  ).toHaveCount(0);
  expect(
    (await state(request)).requests.filter((r: { path: string }) =>
      r.path.includes("/compensations"),
    ),
  ).toHaveLength(0);
});
test("built late repayment remains scoped to old employee and cannot close replacement finance form", async ({
  page,
  request,
}) => {
  test.setTimeout(60000);
  await login(page, request, "owner", { holdRepay: true });
  await hub(page, 8);
  await breadcrumbEmployees(page).click();
  await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  await page.getByRole("tab", { name: "Financial Hub", exact: true }).click();
  await page.getByRole("tab", { name: "Loans", exact: true }).click();
  await page.getByRole("button", { name: "Repay LN-2", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm repay", exact: true })
    .click();
  await expect.poll(async () => (await state(request)).heldRepay).toBe(true);
  // The held repay leaves the page guarded; confirm leaving on each history step when asked.
  const leavePage = page.getByRole("button", { name: "Leave page", exact: true });
  await page.goBack();
  await leavePage
    .waitFor({ state: "visible", timeout: 3000 })
    .then(() => leavePage.click())
    .catch(() => {});
  await page.goBack();
  await leavePage
    .waitFor({ state: "visible", timeout: 3000 })
    .then(() => leavePage.click())
    .catch(() => {});
  await expect(
    page.getByRole("heading", { name: "Bea Worker", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Financial Hub", exact: true }).click();
  await page.getByRole("tab", { name: "Loans", exact: true }).click();
  await page.getByRole("button", { name: "New loan", exact: true }).click();
  await page.getByLabel(/^Purpose/).fill("Bea only");
  const completed = page.waitForResponse(
    (r) => r.url().endsWith("/loans/2/repay") && r.status() === 200,
  );
  await request.post(`${api}/testing/release-repay`);
  await completed;
  await expect
    .poll(async () => (await state(request)).completedRepay)
    .toBe(true);
  await expect(page).toHaveURL(/\/org\/21\/employees\/8(\?|$)/);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByLabel(/^Purpose/)).toHaveValue("Bea only");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  // The touched purpose field asks "Discard changes?" before the dialog closes.
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Bea Worker", exact: true }),
  ).toBeVisible();
  expect(
    (await state(request)).writes.filter((w: { path: string }) =>
      w.path.endsWith("/loans/2/repay"),
    ),
  ).toHaveLength(1);
});

test("review recovery: lost partial repayment remains blocked across route close and reopen", async ({
  page,
  request,
}) => {
  await login(page, request, "owner", {
    partialLoan: true,
    lostRepayOnce: true,
  });
  await hub(page);
  await page.getByRole("tab", { name: "Loans", exact: true }).click();
  await page.getByRole("button", { name: "Repay LN-2", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm repay", exact: true })
    .click();
  await expect(
    page.getByText(/action did not return a confirmed result/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await breadcrumbEmployees(page).click();
  await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  await page.getByRole("tab", { name: "Financial Hub", exact: true }).click();
  await page.getByRole("tab", { name: "Loans", exact: true }).click();
  await page.getByRole("button", { name: "Repay LN-2", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Confirm repay", exact: true }),
  ).toBeDisabled();
  expect(
    (await state(request)).writes.filter((w: { path: string }) =>
      w.path.endsWith("/repay"),
    ),
  ).toHaveLength(1);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await request.post(`${api}/testing/options`, {
    data: { failFinanceReads: false },
  });
  await page
    .getByRole("button", { name: "Refresh financials", exact: true })
    .click();
  await page.getByRole("button", { name: "Repay LN-2", exact: true }).click();
  await expect(page.getByText(/Outstanding balance:.*66.67/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Confirm repay", exact: true }),
  ).toBeEnabled();
  expect((await state(request)).loans[0].balance_minor).toBe(6667);
  expect(
    (await state(request)).writes.filter((w: { path: string }) =>
      w.path.endsWith("/repay"),
    ),
  ).toHaveLength(1);
});

test("review recovery: lost created request requires fresh persisted list before another create", async ({
  page,
  request,
}) => {
  await login(page, request, "owner", { lostCreateOnce: true });
  await hub(page);
  await page.getByRole("tab", { name: "Advances", exact: true }).click();
  await page
    .getByRole("button", { name: "Request advance", exact: true })
    .click();
  await page.getByLabel("Amount (KWD)").fill("2");
  await page.getByLabel(/^Purpose/).fill("Lost request");
  await page.getByRole("button", { name: "Save advance", exact: true }).click();
  await expect(
    page.getByText(/save did not return a confirmed result/),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Close and review records", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Request advance", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Save advance", exact: true }),
  ).toBeDisabled();
  expect((await state(request)).writes).toHaveLength(1);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await request.post(`${api}/testing/options`, {
    data: { failFinanceReads: false },
  });
  await page
    .getByRole("button", { name: "Refresh financials", exact: true })
    .click();
  const persisted = (await state(request)).advances.find(
    (r: { purpose: string }) => r.purpose === "Lost request",
  );
  await expect(
    page.getByRole("button", {
      name: `Edit ${persisted.advance_number}`,
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Request advance", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Save advance", exact: true }),
  ).toBeEnabled();
  expect((await state(request)).writes).toHaveLength(1);
});

test("review recovery: committed weekly create survives failed refresh and close reopen without second POST", async ({
  page,
  request,
}) => {
  await login(page, request, "owner", { failRefresh: true });
  await week(page);
  await page.getByRole("button", { name: /^Log Week Timesheet$/i }).click();
  await page.getByLabel("Site Tue hours").fill("4");
  await page
    .getByRole("button", { name: "Save Timesheet", exact: true })
    .click();
  await expect(
    page.getByText(/Reload persisted rows before saving again/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: /^Log Week Timesheet$/i }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/2026-10-13.*Saved.*#42/)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Save Timesheet", exact: true }),
  ).toHaveCount(0);
  await request.post(`${api}/testing/options`, {
    data: { failRefresh: false },
  });
  await dialog
    .getByRole("button", { name: "Reload persisted rows", exact: true })
    .click();
  await expect(dialog.getByLabel("Site Tue hours")).toHaveValue("4");
  await dialog.getByLabel("Site Wed hours").fill("3");
  await dialog
    .getByRole("button", { name: "Save Timesheet", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const saved = await state(request);
  expect(
    saved.timesheets.filter(
      (r: { work_date: string }) => r.work_date === "2026-10-13",
    ),
  ).toHaveLength(1);
  expect(
    saved.writes.filter(
      (w: { path: string; body: { work_date: string } }) =>
        w.path.endsWith("/timesheets") && w.body.work_date === "2026-10-13",
    ),
  ).toHaveLength(1);
});
