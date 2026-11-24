import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const fixture = "http://127.0.0.1:4191";
async function openMonthly(
  page: Page,
  request: APIRequestContext,
  settings = {},
) {
  await request.post(`${fixture}/testing/reset`, { data: settings });
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("test-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha", exact: true }).click();
  // Monthly review is a tab of the timesheets page (?view=monthly&month=YYYY-MM).
  await page.goto("/org/21/timesheets?view=monthly");
  await page.getByLabel("Month", { exact: true }).fill("2026-10");
  await expect(
    page.getByRole("table", { name: /monthly employees/i }),
  ).toContainText("Aisha Khan");
  // The fixture only holds October entries; wait for the refetch to actually
  // render them (the name column alone populates from the employee roster).
  await expect(
    page
      .getByRole("table", { name: /monthly employees/i })
      .getByRole("row")
      .filter({ hasText: "Aisha Khan" }),
  ).toContainText("Submitted");
}
const state = async (request: APIRequestContext) =>
  (await request.get(`${fixture}/testing/state`)).json();
test("monthly review selects submitted hours and prepares payroll for chosen staff", async ({
  page,
  request,
}, info) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await openMonthly(page, request);
  const table = page.getByRole("table", { name: /monthly employees/i });
  await expect(
    table.getByRole("row").filter({ hasText: "Aisha Khan" }),
  ).toHaveCount(1);
  await expect(
    table.getByRole("row").filter({ hasText: "Nila Ahmed" }),
  ).toContainText("No entries");
  const reviewBounds = await page
    .getByRole("button", { name: "Review Aisha Khan", exact: true })
    .boundingBox();
  expect(reviewBounds).not.toBeNull();
  expect(reviewBounds!.x).toBeGreaterThanOrEqual(0);
  expect(reviewBounds!.x + reviewBounds!.width).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await expect(
    page.getByRole("checkbox", { name: "Select Aisha Khan", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("heading", { name: "Workforce timesheets", exact: true })
    .click();
  await expect(page).toHaveScreenshot("monthly-review.png", {
    fullPage: true,
    animations: "disabled",
    caret: "hide",
  });
  await page.screenshot({
    path: info.outputPath("monthly-review.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Review Aisha Khan", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Marina fit-out");
  await expect(page.getByRole("dialog")).toContainText("Office renovation");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /close/i })
    .last()
    .click();
  await page
    .getByRole("checkbox", { name: "Select Aisha Khan", exact: true })
    .check();
  await page.getByRole("button", { name: /Approve submitted hours/i }).click();
  await page.getByRole("button", { name: /Confirm approve/i }).click();
  await expect
    .poll(
      async () =>
        (await state(request)).writes.filter((w: { path: string }) =>
          w.path.endsWith("/timesheets/status"),
        ).length,
    )
    .toBe(1);
  const approval = (await state(request)).writes.find((w: { path: string }) =>
    w.path.endsWith("/timesheets/status"),
  );
  expect(approval.body.timesheet_ids).toEqual([1]);
  expect(approval.body.status).toBe("APPROVED");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("checkbox", { name: "Select Aisha Khan", exact: true })
    .check();
  await page
    .getByRole("checkbox", { name: "Select Nila Ahmed", exact: true })
    .check();
  await page
    .getByRole("button", { name: "Prepare payroll", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Nila Ahmed");
  await page.screenshot({
    path: info.outputPath("selected-payroll.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: /Save payroll/i }).click();
  await expect.poll(async () => (await state(request)).runs.length).toBe(1);
  const saved = (await state(request)).runs[0];
  expect(saved.employee_ids).toEqual([7, 9]);
  expect(saved.period_start).toBe("2026-10-01");
  expect(saved.period_end).toBe("2026-10-31");
  expect(saved.status).toBe("DRAFT");
  expect(
    (await state(request)).writes.some((w: { path: string }) =>
      /\/(calculate|approve|pay)$/.test(w.path),
    ),
  ).toBe(false);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const violations = (
    await new AxeBuilder({ page }).analyze()
  ).violations.filter((v) => ["critical", "serious"].includes(v.impact ?? ""));
  expect(violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(runtimeErrors).toEqual([]);
});
test("period changes clear selection and old backends cannot receive selected payroll", async ({
  page,
  request,
}) => {
  await openMonthly(page, request, { oldBackend: true });
  await page
    .getByRole("checkbox", { name: "Select Aisha Khan", exact: true })
    .check();
  await page.getByLabel("Month", { exact: true }).fill("2026-11");
  await expect(
    page.getByRole("checkbox", { name: "Select Aisha Khan", exact: true }),
  ).not.toBeChecked();
  await page
    .getByRole("checkbox", { name: "Select Nila Ahmed", exact: true })
    .check();
  const prepare = page.getByRole("button", {
    name: "Prepare payroll",
    exact: true,
  });
  if (await prepare.isEnabled()) await prepare.click();
  await expect(
    page.getByText(/backend.*update|update.*backend/i).first(),
  ).toBeVisible();
  expect((await state(request)).writes).toEqual([]);
});

test("employee review opens the correct weekly editor and tenant changes clear employee context", async ({
  page,
  request,
}) => {
  await openMonthly(page, request);
  await page
    .getByRole("button", { name: "Review Aisha Khan", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Open week of Oct 12, 2026$/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Weekly Timesheet", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Marina fit-out Mon hours", { exact: true })).toHaveValue(
    "10",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  expect((await state(request)).writes).toEqual([]);
  await page.goto("/org/22/timesheets");
  await page.getByRole("tab", { name: "Monthly review", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Select Aisha Khan", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Prepare payroll", exact: true }),
  ).toHaveCount(0);
});

test("monthly roster headings stay visible during actual roster scrolling", async ({
  page,
  request,
}, info) => {
  // Below 600px the roster renders as stacked cards: the scroll container is not
  // height-constrained, columnheaders are visually hidden and the page scrolls instead,
  // so the sticky-heading invariant only exists on the desktop viewport.
  if (info.project.name === "monthly-mobile-dark") {
    info.skip(true, "mobile card mode has no in-table roster scrolling");
    return;
  }
  await openMonthly(page, request, { largeRoster: true });
  const scroll = page.locator(".timesheets-monthly-table .table-scroll");
  const heading = page
    .getByRole("columnheader")
    .filter({
      has: page.getByRole("button", { name: "Sort by Employee", exact: true }),
    });
  await scroll.scrollIntoViewIfNeeded();
  const before = await heading.boundingBox();
  expect(before).not.toBeNull();
  const firstRow = page.getByRole("button", {
    name: "Review Aisha Khan",
    exact: true,
  });
  const rowBefore = await firstRow.boundingBox();
  await scroll.hover();
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => scroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(200);
  const after = await heading.boundingBox();
  const rowAfter = await firstRow.boundingBox();
  expect(after).not.toBeNull();
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
  expect(rowBefore!.y - rowAfter!.y).toBeGreaterThan(200);
  const bounds = await scroll.boundingBox();
  expect(after!.y).toBeGreaterThanOrEqual(bounds!.y);
  expect(after!.y + after!.height).toBeLessThanOrEqual(
    bounds!.y + bounds!.height,
  );
  await expect(heading).toBeVisible();
});
