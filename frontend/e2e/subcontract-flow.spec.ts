import { test, expect, type Page } from "@playwright/test";
import { chooseOption } from "./fixtures/select";

const api = "http://127.0.0.1:4189";

async function assertNoHorizontalOverflow(page: Page) {
  const ok = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(ok).toBe(true);
}

test("quote to payment subcontracting workflow works cleanly on desktop (1280px) and mobile (375px)", async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await request.post(`${api}/testing/reset`);

  // 1. Sign in and enter AED subcontractor workspace (single-org account auto-enters /org/21)
  await page.goto("/login");
  await page.getByLabel("Email or username").fill("owner");
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/org\/21/);

  // 2. Convert approved rates-only quote -> Pending contract project + DRAFT contract
  await page.goto("/org/21/quotes/70");
  await expect(page.getByRole("heading", { name: "Q-UAE-100" })).toBeVisible();
  await assertNoHorizontalOverflow(page);

  await page
    .getByRole("button", { name: "Create project from quote", exact: true })
    .click();
  const convertDialog = page.getByRole("dialog", {
    name: "Create project from quote",
  });
  await convertDialog.getByLabel(/^Trade/).fill("Mason");
  await convertDialog.getByLabel(/^Normal rate/).fill("45");
  await convertDialog
    .getByRole("button", { name: "Create project", exact: true })
    .click();

  await expect(page).toHaveURL(/\/org\/21\/projects\/10/);
  await expect(page.getByText("Pending contract").first()).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // 3. Authorize with LPO -> activates project & contract
  await page
    .getByRole("button", {
      name: "Authorize with Contract / LPO / LOA",
      exact: true,
    })
    .click();
  const authDialog = page.getByRole("dialog", {
    name: "Authorize project & activate contract",
  });
  await authDialog.getByLabel(/^Reference number/).fill("LPO-UAE-900");
  await authDialog
    .getByRole("button", { name: "Authorize & activate", exact: true })
    .click();

  await expect(page.getByText("Assign project crew")).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // 4. Assign worker on Crew tab
  await page.getByRole("button", { name: "Assign crew", exact: true }).click();
  await page
    .getByRole("button", { name: /^Assign worker/ })
    .click();
  const assignDialog = page.getByRole("dialog", {
    name: "Assign worker to project",
  });
  await chooseOption(
    assignDialog.getByLabel(/^Worker/),
    "Tariq Mason (Mason)",
  );
  if ((await assignDialog.getByLabel(/^Trade/).inputValue()).trim() === "") {
    await assignDialog.getByLabel(/^Trade/).fill("Mason");
  }
  await assignDialog
    .getByRole("button", { name: "Assign worker", exact: true })
    .click();
  await expect(page.getByText("Tariq Mason")).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // 5. Log hours, submit, approve, and client sign-off
  await page.goto("/org/21/timesheets?view=weekly&projectId=10");
  await page.getByLabel("Jump to date").fill("2026-04-06");
  await assertNoHorizontalOverflow(page);

  await page
    .getByRole("button", { name: /^Log Week Timesheet$/i })
    .click();
  const weekDialog = page.getByRole("dialog", { name: "Weekly Timesheet" });
  await chooseOption(
    weekDialog.getByLabel(/^Project for/),
    "Al Futtaim MEP — Masonry Crew",
  );
  await weekDialog.getByLabel(/Mon hours/).fill("8");
  await weekDialog
    .getByRole("button", { name: "Save Timesheet", exact: true })
    .click();
  await expect(weekDialog).toHaveCount(0);

  await page.getByRole("button", { name: "Submit Drafts (1)" }).click();
  await page
    .getByRole("button", { name: "Confirm submit", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Approve All (1)" }).click();
  await page
    .getByRole("button", { name: "Confirm approve", exact: true })
    .click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Client Sign (1)" }).click();
  const signDialog = page.getByRole("dialog");
  await signDialog
    .getByLabel(/Signed by \(client representative\)/)
    .fill("Site Engineer Ahmed");
  await signDialog
    .getByRole("button", { name: "Confirm client sign-off", exact: true })
    .click();
  await expect(signDialog).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "Weekly timesheets" }),
  ).toContainText("Client signed");

  // 6. Invoice signed work from Contracts tab
  await page.goto("/org/21/projects/10?tab=contracts");
  await assertNoHorizontalOverflow(page);
  await page
    .getByRole("button", { name: "Bill unbilled work", exact: true })
    .click();
  const claimDialog = page.getByRole("dialog", { name: "Bill unbilled work" });
  await claimDialog
    .getByRole("button", { name: "Generate progress invoice", exact: true })
    .click();

  await expect(page).toHaveURL(/\/org\/21\/invoices\/801/);
  await expect(page.getByRole("heading", { name: "INV-UAE-801" })).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // 7. Record payment against generated invoice
  await page
    .getByRole("button", { name: "Record payment", exact: true })
    .click();
  const payDialog = page.getByRole("dialog", { name: "Record payment" });
  await payDialog
    .getByRole("button", { name: "Save payment", exact: true })
    .click();
  await expect(payDialog).toHaveCount(0);
  await expect(page.getByText(/Paid.*retention/i)).toBeVisible();

  await page.goto("/org/21/projects/10?tab=financials");
  await expect(page.getByText(/AED\s*360\.00/).first()).toBeVisible();
  await assertNoHorizontalOverflow(page);

  expect(errors).toEqual([]);
});
