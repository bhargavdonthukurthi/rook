# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built payroll calculate selected override notes trace approve uncertain pay and reconciliation
- Location: e2e/payroll-documents.spec.ts:52:1

# Error details

```
Error: expect(received).toHaveLength(expected)

Expected length: 1
Received length: 3
Received array:  [{"body": {"notes": "", "paid_date": "2026-10-17", "payment_reference": "NEFT-BATCH-20261017"}, "method": "POST", "path": "/api/v1/organizations/21/payroll-runs/1/pay"}, {"body": {"notes": "", "paid_date": "2026-10-17", "payment_reference": "NEFT-BATCH-20261017"}, "method": "POST", "path": "/api/v1/organizations/21/payroll-runs/1/pay"}, {"body": {"notes": "", "paid_date": "2026-10-17", "payment_reference": "NEFT-BATCH-20261017"}, "method": "POST", "path": "/api/v1/organizations/21/payroll-runs/1/pay"}]
```

# Page snapshot

```yaml
- generic [ref=f1e2]:
  - link "Skip to content" [ref=f1e3] [cursor=pointer]:
    - /url: "#main-content"
  - generic [ref=f1e4]:
    - complementary [ref=f1e5]:
      - generic [ref=f1e6]: SoloHQ
      - navigation "Workspace" [ref=f1e7]:
        - link "Employees" [ref=f1e8] [cursor=pointer]:
          - /url: /org/21/employees
        - link "Timesheets" [ref=f1e14] [cursor=pointer]:
          - /url: /org/21/timesheets
        - link "Payroll" [ref=f1e19] [cursor=pointer]:
          - /url: /org/21/payroll
        - link "Letters" [ref=f1e24] [cursor=pointer]:
          - /url: /org/21/letters
        - link "Doc Stamper" [ref=f1e29] [cursor=pointer]:
          - /url: /org/21/doc_stamper
        - link "Team & Accounts" [ref=f1e34] [cursor=pointer]:
          - /url: /org/21/team
      - generic [ref=f1e41]:
        - paragraph [ref=f1e42]: Browser User
        - paragraph [ref=f1e43]: owner
        - link "All organizations" [ref=f1e44] [cursor=pointer]:
          - /url: /organizations
    - generic [ref=f1e45]:
      - banner [ref=f1e46]:
        - generic [ref=f1e49]:
          - generic [ref=f1e50]: Organization
          - combobox "Organization" [ref=f1e51]:
            - option "Alpha" [selected]
            - option "Beta"
        - generic [ref=f1e52]:
          - button "Sign out" [ref=f1e53] [cursor=pointer]
          - generic [ref=f1e55]:
            - generic [ref=f1e56]: Theme
            - combobox "Theme" [ref=f1e57]:
              - option "System theme" [selected]
              - option "Light theme"
              - option "Dark theme"
      - main [ref=f1e58]:
        - generic [ref=f1e59]:
          - generic [ref=f1e60]:
            - generic [ref=f1e61]:
              - navigation "Breadcrumb" [ref=f1e62]:
                - link "Payroll" [ref=f1e63] [cursor=pointer]:
                  - /url: /org/21/payroll
              - heading "October Payroll" [level=1] [ref=f1e64]
              - paragraph [ref=f1e65]: PAY-1 · 2026-10-01 – 2026-10-31 · Pay date 2026-11-05
            - button "Refresh payroll" [ref=f1e67] [cursor=pointer]
          - generic [ref=f1e70]:
            - generic [ref=f1e71]: Paid
            - generic [ref=f1e75]:
              - generic [ref=f1e76]:
                - heading "Gross pay" [level=2] [ref=f1e78]
                - generic [ref=f1e79]: KWD 15.000
              - generic [ref=f1e80]:
                - heading "Deductions" [level=2] [ref=f1e82]
                - generic [ref=f1e83]: KWD 2.655
              - generic [ref=f1e84]:
                - heading "Reimbursements" [level=2] [ref=f1e86]
                - generic [ref=f1e87]: KWD 0.000
              - generic [ref=f1e88]:
                - heading "Net pay" [level=2] [ref=f1e90]
                - generic [ref=f1e91]: KWD 12.345
            - paragraph [ref=f1e92]: "Payment reference: NEFT-BATCH-20261017 · 2026-10-17"
            - status [ref=f1e93]:
              - generic [ref=f1e96]: Persisted payroll reviewed.
            - generic [ref=f1e98]:
              - heading "Exceptions and overrides" [level=2] [ref=f1e100]
              - paragraph [ref=f1e101]: "MISSING_TIMESHEET_HOURS: Missing hours remain"
              - paragraph [ref=f1e102]: "Override by user 7: Approved entry 4 for payout · Entries 4 · 2026-10-16"
            - region "Payslips" [ref=f1e103]:
              - generic [ref=f1e104]:
                - generic [ref=f1e105]:
                  - generic [ref=f1e106]: Search Payslips
                  - searchbox "Search Payslips" [ref=f1e107]
                - button "Reset filters" [ref=f1e108] [cursor=pointer]
              - table [ref=f1e111]:
                - caption [ref=f1e112]: Payslips
                - rowgroup [ref=f1e113]:
                  - row [ref=f1e114]:
                    - columnheader [ref=f1e115]:
                      - button "Sort by Employee" [ref=f1e116] [cursor=pointer]: Employee ↕
                    - columnheader [ref=f1e117]:
                      - button "Sort by Code" [ref=f1e118] [cursor=pointer]: Code ↕
                    - columnheader [ref=f1e119]:
                      - button "Sort by Payslip" [ref=f1e120] [cursor=pointer]: Payslip ↕
                    - columnheader [ref=f1e121]:
                      - button "Sort by Status" [ref=f1e122] [cursor=pointer]: Status ↕
                    - columnheader [ref=f1e123]:
                      - button "Sort by Net pay" [ref=f1e124] [cursor=pointer]: Net pay ↕
                - rowgroup [ref=f1e125]:
                  - row [ref=f1e126]:
                    - cell [ref=f1e127]:
                      - link "Ada Worker" [ref=f1e128] [cursor=pointer]:
                        - /url: /org/21/payroll/1/payslips/1
                    - cell "EMP-7" [ref=f1e129]
                    - cell "PS-1" [ref=f1e130]
                    - cell "Paid" [ref=f1e131]
                    - cell "KWD 12.345" [ref=f1e136]
              - generic [ref=f1e137]:
                - generic [ref=f1e138]: 1–1 of 1
                - generic [ref=f1e139]:
                  - text: Rows per page
                  - combobox "Rows per page" [ref=f1e140]:
                    - option "10"
                    - option "20" [selected]
                    - option "50"
                - button "Previous page" [disabled] [ref=f1e141]:
                  - generic [ref=f1e142]: Previous
                - button "Next page" [disabled] [ref=f1e143]:
                  - generic [ref=f1e144]: Next
```

# Test source

```ts
  15  | async function login(
  16  |   page: Page,
  17  |   request: APIRequestContext,
  18  |   role = "owner",
  19  |   options: Record<string, unknown> = {},
  20  | ) {
  21  |   await request.post(`${api}/testing/reset`, { data: options });
  22  |   await page.goto("/login");
  23  |   await page.getByLabel("Email or username").fill(role);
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
> 115 |   ).toHaveLength(1);
      |     ^ Error: expect(received).toHaveLength(expected)
  116 |   await visual(page, `payroll-${info.project.name}`);
  117 | });
  118 | test("built nine letter templates, audited worker PII, archive history PDF and deletion", async ({
  119 |   page,
  120 |   request,
  121 | }, info) => {
  122 |   test.setTimeout(120000);
  123 |   await login(page, request);
  124 |   await page.goto("/org/21/letters");
  125 |   const types = [
  126 |     "experience",
  127 |     "relieving",
  128 |     "recommendation",
  129 |     "warning",
  130 |     "termination",
  131 |     "appreciation",
  132 |     "promotion",
  133 |     "salaryRevision",
  134 |     "undertaking",
  135 |   ];
  136 |   await mkdir(artifacts, { recursive: true });
  137 |   for (const type of types) {
  138 |     await page.getByLabel("Letter type", { exact: true }).selectOption(type);
  139 |     if (type === "undertaking")
  140 |       await page
  141 |         .getByLabel("Contractor / Client name", { exact: false })
  142 |         .fill("Contractor LLC");
  143 |     else {
  144 |       await page
  145 |         .getByLabel("Employee name", { exact: false })
  146 |         .fill("Ada Worker");
  147 |       await page.getByLabel("Position", { exact: true }).fill("Engineer");
  148 |       if (type === "promotion")
  149 |         await page.getByLabel("New role / title").fill("Lead");
  150 |       if (type === "salaryRevision")
  151 |         await page.getByLabel("New annual salary").fill("123.456");
  152 |     }
  153 |     const pending = page.waitForEvent("download");
  154 |     await page
  155 |       .getByRole("button", { name: "Generate and archive PDF", exact: true })
  156 |       .click();
  157 |     const result = await pending;
  158 |     const path = `${artifacts}/letter-${type}-${info.project.name}.pdf`;
  159 |     await result.saveAs(path);
  160 |     const text = execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
  161 |     expect(text).toContain(
  162 |       type === "undertaking" ? "all the liabilities and claims" : "Ada Worker",
  163 |     );
  164 |     if (type === "undertaking") {
  165 |       expect(text).toContain("PASSPORT-REAL-7");
  166 |       expect(text).not.toContain("NATIONAL-REAL-7");
  167 |     }
  168 |     if (type === "salaryRevision") expect(text).toContain("123.456");
  169 |     await page
  170 |       .getByRole("button", { name: "Start another letter", exact: true })
  171 |       .click();
  172 |   }
  173 |   expect((await state(request)).letters).toHaveLength(9);
  174 |   await page.getByRole("button", { name: "History", exact: true }).click();
  175 |   await visual(page, `history-${info.project.name}`);
  176 |   const download = page.waitForEvent("download");
  177 |   await page.getByRole("button", { name: "Download letter 9" }).click();
  178 |   await (
  179 |     await download
  180 |   ).saveAs(`${artifacts}/history-undertaking-${info.project.name}.pdf`);
  181 |   await page.getByRole("button", { name: "Delete letter 9" }).click();
  182 |   await page
  183 |     .getByRole("button", { name: "Delete letter", exact: true })
  184 |     .click();
  185 |   await expect(
  186 |     page.getByRole("button", { name: "Download letter 9" }),
  187 |   ).toHaveCount(0);
  188 | });
  189 | test("built hidden worker warning has cancel/blank continue and no masked identifiers in PDF", async ({
  190 |   page,
  191 |   request,
  192 | }, info) => {
  193 |   test.setTimeout(60000);
  194 |   await login(page, request, "member");
  195 |   await page.goto("/org/21/letters");
  196 |   await page
  197 |     .getByLabel("Letter type", { exact: true })
  198 |     .selectOption("undertaking");
  199 |   await page
  200 |     .getByLabel("Contractor / Client name", { exact: false })
  201 |     .fill("Contractor");
  202 |   await page.getByRole("button", { name: "Generate and archive PDF" }).click();
  203 |   await expect(page.getByRole("dialog")).toHaveAccessibleName(
  204 |     "ID numbers are hidden",
  205 |   );
  206 |   await page.getByRole("button", { name: "Cancel", exact: true }).click();
  207 |   expect((await state(request)).letters).toHaveLength(0);
  208 |   await page.getByRole("button", { name: "Generate and archive PDF" }).click();
  209 |   await mkdir(artifacts, { recursive: true });
  210 |   const text = await downloadPdf(
  211 |     page,
  212 |     "Generate anyway",
  213 |     `${artifacts}/undertaking-blank-${info.project.name}.pdf`,
  214 |   );
  215 |   expect(text).not.toContain("••");
```