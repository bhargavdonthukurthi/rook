# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built viewer/module denial and late payroll response after organization switch
- Location: e2e/payroll-documents.spec.ts:338:1

# Error details

```
Test timeout of 60000ms exceeded.
```

```
Error: locator.fill: Test timeout of 60000ms exceeded.
Call log:
  - waiting for getByLabel('Email or username')

```

# Page snapshot

```yaml
- generic [ref=f3e2]:
  - link "Skip to content" [ref=f3e3] [cursor=pointer]:
    - /url: "#main-content"
  - generic [ref=f3e4]:
    - complementary [ref=f3e5]:
      - generic [ref=f3e6]: SoloHQ
      - navigation "Workspace" [ref=f3e7]:
        - link "Employees" [ref=f3e8] [cursor=pointer]:
          - /url: /org/21/employees
        - link "Timesheets" [ref=f3e14] [cursor=pointer]:
          - /url: /org/21/timesheets
        - link "Payroll" [ref=f3e19] [cursor=pointer]:
          - /url: /org/21/payroll
        - link "Letters" [ref=f3e24] [cursor=pointer]:
          - /url: /org/21/letters
        - link "Doc Stamper" [ref=f3e29] [cursor=pointer]:
          - /url: /org/21/doc_stamper
        - link "Team & Accounts" [ref=f3e34] [cursor=pointer]:
          - /url: /org/21/team
      - generic [ref=f3e41]:
        - paragraph [ref=f3e42]: Browser User
        - paragraph [ref=f3e43]: viewer
        - link "All organizations" [ref=f3e44] [cursor=pointer]:
          - /url: /organizations
    - generic [ref=f3e45]:
      - banner [ref=f3e46]:
        - generic [ref=f3e49]:
          - generic [ref=f3e50]: Organization
          - combobox "Organization" [ref=f3e51]:
            - option "Alpha" [selected]
            - option "Beta"
        - generic [ref=f3e52]:
          - button "Sign out" [ref=f3e53] [cursor=pointer]
          - generic [ref=f3e55]:
            - generic [ref=f3e56]: Theme
            - combobox "Theme" [ref=f3e57]:
              - option "System theme" [selected]
              - option "Light theme"
              - option "Dark theme"
      - main [ref=f3e58]:
        - generic [ref=f3e59]:
          - generic [ref=f3e61]:
            - heading "Team & Accounts" [level=1] [ref=f3e62]
            - paragraph [ref=f3e63]: Organization logins and roles. HR employee records are separate.
          - region "Team members" [ref=f3e65]:
            - generic [ref=f3e66]:
              - generic [ref=f3e67]:
                - generic [ref=f3e68]: Search Team members
                - searchbox "Search Team members" [ref=f3e69]
              - button "Reset filters" [ref=f3e70] [cursor=pointer]
            - table [ref=f3e73]:
              - caption [ref=f3e74]: Team members
              - rowgroup [ref=f3e75]:
                - row [ref=f3e76]:
                  - columnheader [ref=f3e77]:
                    - button "Sort by Name" [ref=f3e78] [cursor=pointer]: Name ↕
                  - columnheader [ref=f3e79]:
                    - button "Sort by Username" [ref=f3e80] [cursor=pointer]: Username ↕
                  - columnheader [ref=f3e81]:
                    - button "Sort by Email" [ref=f3e82] [cursor=pointer]: Email ↕
                  - columnheader [ref=f3e83]:
                    - button "Sort by Role" [ref=f3e84] [cursor=pointer]: Role ↕
                  - columnheader [ref=f3e85]:
                    - button "Sort by Joined" [ref=f3e86] [cursor=pointer]: Joined ↕
              - rowgroup
            - generic [ref=f3e87]:
              - heading "No Team members yet" [level=2] [ref=f3e91]
              - paragraph [ref=f3e92]: Records will appear here when they are available.
            - generic [ref=f3e93]:
              - generic [ref=f3e94]: 0–0 of 0
              - generic [ref=f3e95]:
                - text: Rows per page
                - combobox "Rows per page" [ref=f3e96]:
                  - option "10"
                  - option "20" [selected]
                  - option "50"
              - button "Previous page" [disabled] [ref=f3e97]:
                - generic [ref=f3e98]: Previous
              - button "Next page" [disabled] [ref=f3e99]:
                - generic [ref=f3e100]: Next
```

# Test source

```ts
  1   | import {
  2   |   test,
  3   |   expect,
  4   |   type Page,
  5   |   type APIRequestContext,
  6   | } from "@playwright/test";
  7   | import AxeBuilder from "@axe-core/playwright";
  8   | import { mkdir, writeFile, readFile } from "node:fs/promises";
  9   | import { execFileSync } from "node:child_process";
  10  | import { createHash } from "node:crypto";
  11  | import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
  12  | const api = "http://127.0.0.1:4185";
  13  | const artifacts =
  14  |   "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task9/native-captures";
  15  | async function login(
  16  |   page: Page,
  17  |   request: APIRequestContext,
  18  |   role = "owner",
  19  |   options: Record<string, unknown> = {},
  20  | ) {
  21  |   await request.post(`${api}/testing/reset`, { data: options });
  22  |   await page.goto("/login");
> 23  |   await page.getByLabel("Email or username").fill(role);
      |                                              ^ Error: locator.fill: Test timeout of 60000ms exceeded.
  24  |   await page.getByLabel(/^Password/).fill("password");
  25  |   await page.getByRole("button", { name: "Sign in", exact: true }).click();
  26  |   await page.getByRole("button", { name: "Open Alpha", exact: true }).click();
  27  |   await expect(page.getByText(role, { exact: true })).toHaveCount(1);
  28  | }
  29  | const state = async (request: APIRequestContext) =>
  30  |   (await request.get(`${api}/testing/state`)).json();
  31  | async function visual(page: Page, name: string) {
  32  |   await mkdir(artifacts, { recursive: true });
  33  |   await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true });
  34  |   const result = await new AxeBuilder({ page }).analyze();
  35  |   await writeFile(
  36  |     `${artifacts}/${name}-axe.json`,
  37  |     JSON.stringify(result.violations, null, 2),
  38  |   );
  39  |   expect(result.violations).toEqual([]);
  40  |   expect(
  41  |     await page.evaluate(
  42  |       () => document.documentElement.scrollWidth <= innerWidth,
  43  |     ),
  44  |   ).toBe(true);
  45  | }
  46  | async function downloadPdf(page: Page, button: string, path: string) {
  47  |   const pending = page.waitForEvent("download");
  48  |   await page.getByRole("button", { name: button, exact: true }).click();
  49  |   await (await pending).saveAs(path);
  50  |   return execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
  51  | }
  52  | test("built payroll calculate selected override notes trace approve uncertain pay and reconciliation", async ({
  53  |   page,
  54  |   request,
  55  | }, info) => {
  56  |   test.setTimeout(90000);
  57  |   await login(page, request);
  58  |   await page.goto("/org/21/payroll/1");
  59  |   await page
  60  |     .getByRole("button", { name: "Calculate payroll", exact: true })
  61  |     .click();
  62  |   await expect(
  63  |     page.getByText("UNAPPROVED_HOURS:", { exact: false }),
  64  |   ).toBeVisible();
  65  |   await page
  66  |     .getByRole("button", { name: "Override unapproved hours", exact: true })
  67  |     .click();
  68  |   await page.getByLabel("Include entry 5").uncheck();
  69  |   await page.getByLabel("Override reason").fill("Approved entry 4 for payout");
  70  |   await page.getByRole("button", { name: "Recalculate with override" }).click();
  71  |   await expect(page.getByRole("dialog")).toHaveCount(0);
  72  |   await expect(
  73  |     page.getByText("MISSING_TIMESHEET_HOURS:", { exact: false }),
  74  |   ).toBeVisible();
  75  |   expect((await state(request)).writes.at(-1).body).toEqual({
  76  |     override_entry_ids: [4],
  77  |     override_reason: "Approved entry 4 for payout",
  78  |   });
  79  |   await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  80  |   await expect(
  81  |     page.getByRole("table", { name: "Payslip calculation trace" }),
  82  |   ).toContainText("AGREEMENT");
  83  |   await page.getByLabel("Payslip notes").fill("Reviewed payroll");
  84  |   await page.getByRole("button", { name: "Save notes", exact: true }).click();
  85  |   await mkdir(artifacts, { recursive: true });
  86  |   const text = await downloadPdf(
  87  |     page,
  88  |     "Download payslip PDF",
  89  |     `${artifacts}/payslip-${info.project.name}.pdf`,
  90  |   );
  91  |   expect(text).toContain("12.345");
  92  |   expect(text).toContain("AGREEMENT");
  93  |   await page.getByRole("link", { name: "Payroll run", exact: true }).click();
  94  |   await page
  95  |     .getByRole("button", { name: "Approve payroll", exact: true })
  96  |     .click();
  97  |   await page
  98  |     .getByRole("button", { name: "Confirm approve", exact: true })
  99  |     .click();
  100 |   await request.post(`${api}/testing/options`, { data: { dropPay: true } });
  101 |   await page
  102 |     .getByRole("button", { name: "Disburse payroll", exact: true })
  103 |     .click();
  104 |   await page
  105 |     .getByRole("button", { name: "Confirm payout", exact: true })
  106 |     .click();
  107 |   await expect(page.getByText(/The payout outcome is uncertain/)).toBeVisible();
  108 |   await page.getByRole("button", { name: "Close dialog" }).click();
  109 |   await page.getByRole("button", { name: "Review server state" }).click();
  110 |   await expect(page.getByText("Persisted payroll reviewed.")).toBeVisible();
  111 |   expect(
  112 |     (await state(request)).writes.filter((w: { path: string }) =>
  113 |       w.path.endsWith("/pay"),
  114 |     ),
  115 |   ).toHaveLength(1);
  116 |   await visual(page, `payroll-${info.project.name}`);
  117 | });
  118 | test("built nine letter templates, audited worker PII, archive history PDF and deletion", async ({
  119 |   page,
  120 |   request,
  121 | }, info) => {
  122 |   test.setTimeout(120000);
  123 |   await login(page, request);
```