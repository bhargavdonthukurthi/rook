# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built archive success local download failure retries bytes only and denied history download stays explicit
- Location: e2e/payroll-documents.spec.ts:473:1

# Error details

```
Error: expect(received).toEqual(expected) // deep equality

- Expected  -  1
+ Received  + 84

- Array []
+ Array [
+   Object {
+     "description": "Ensure links have discernible text",
+     "help": "Links must have discernible text",
+     "helpUrl": "https://dequeuniversity.com/rules/axe/4.13/link-name?application=playwright",
+     "id": "link-name",
+     "impact": "serious",
+     "nodes": Array [
+       Object {
+         "all": Array [],
+         "any": Array [
+           Object {
+             "data": null,
+             "id": "has-visible-text",
+             "impact": "serious",
+             "message": "Element does not have text that is visible to screen readers",
+             "relatedNodes": Array [],
+           },
+           Object {
+             "data": null,
+             "id": "aria-label",
+             "impact": "serious",
+             "message": "aria-label attribute does not exist or is empty",
+             "relatedNodes": Array [],
+           },
+           Object {
+             "data": null,
+             "id": "aria-labelledby",
+             "impact": "serious",
+             "message": "aria-labelledby attribute does not exist, references elements that do not exist or references elements that are empty",
+             "relatedNodes": Array [],
+           },
+           Object {
+             "data": Object {
+               "messageKey": "noAttr",
+             },
+             "id": "non-empty-title",
+             "impact": "serious",
+             "message": "Element has no title attribute",
+             "relatedNodes": Array [],
+           },
+         ],
+         "failureSummary": "Fix all of the following:
+   Element is in tab order and does not have accessible text
+
+ Fix any of the following:
+   Element does not have text that is visible to screen readers
+   aria-label attribute does not exist or is empty
+   aria-labelledby attribute does not exist, references elements that do not exist or references elements that are empty
+   Element has no title attribute",
+         "html": "<a href=\"blob:http://127.0.0.1:4178/17afd4f8-f7fd-41e0-a454-8d1dab3b97ba\" download=\"experience_Ada_Worker.pdf\"></a>",
+         "impact": "serious",
+         "none": Array [
+           Object {
+             "data": null,
+             "id": "focusable-no-name",
+             "impact": "serious",
+             "message": "Element is in tab order and does not have accessible text",
+             "relatedNodes": Array [],
+           },
+         ],
+         "target": Array [
+           "a[download=\"experience_Ada_Worker.pdf\"]",
+         ],
+       },
+     ],
+     "tags": Array [
+       "cat.name-role-value",
+       "wcag2a",
+       "wcag244",
+       "wcag412",
+       "section508",
+       "section508.22.a",
+       "TTv5",
+       "TT6.a",
+       "EN-301-549",
+       "EN-9.2.4.4",
+       "EN-9.4.1.2",
+       "ACT",
+       "RGAAv4",
+       "RGAA-6.2.1",
+     ],
+   },
+ ]
```

# Page snapshot

```yaml
- generic [active] [ref=f1e1]:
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
                - heading "Letters" [level=1] [ref=f1e62]
                - paragraph [ref=f1e63]: Generate and archive business letters, or retrieve their authenticated PDFs.
              - generic [ref=f1e64]:
                - button "Generator" [ref=f1e65] [cursor=pointer]
                - button "History" [ref=f1e67] [cursor=pointer]
            - generic [ref=f1e69]:
              - region "Letter history" [ref=f1e70]:
                - generic [ref=f1e71]:
                  - generic [ref=f1e72]:
                    - generic [ref=f1e73]: Search Letter history
                    - searchbox "Search Letter history" [ref=f1e74]
                  - button "Reset filters" [ref=f1e75] [cursor=pointer]
                - table [ref=f1e78]:
                  - caption [ref=f1e79]: Letter history
                  - rowgroup [ref=f1e80]:
                    - row [ref=f1e81]:
                      - columnheader [ref=f1e82]:
                        - button "Sort by Recipient" [ref=f1e83] [cursor=pointer]: Recipient ↕
                      - columnheader [ref=f1e84]:
                        - button "Sort by Subject" [ref=f1e85] [cursor=pointer]: Subject ↕
                      - columnheader [ref=f1e86]:
                        - button "Sort by Type" [ref=f1e87] [cursor=pointer]: Type ↕
                      - columnheader [ref=f1e88]:
                        - button "Sort by Issued" [ref=f1e89] [cursor=pointer]: Issued ↕
                      - columnheader [ref=f1e90]:
                        - button "Sort by Signatory" [ref=f1e91] [cursor=pointer]: Signatory ↕
                      - columnheader "Actions" [ref=f1e92]
                  - rowgroup [ref=f1e93]:
                    - row [ref=f1e94]:
                      - cell "Ada Worker" [ref=f1e95]
                      - cell "Experience Letter" [ref=f1e96]
                      - cell "experience" [ref=f1e97]
                      - cell [ref=f1e98]:
                        - time [ref=f1e99]: Oct 17, 2026
                      - cell [ref=f1e100]
                      - cell [ref=f1e101]:
                        - button "Download letter 1" [ref=f1e102] [cursor=pointer]:
                          - generic [ref=f1e103]: Download PDF
                        - button "Delete letter 1" [ref=f1e104] [cursor=pointer]:
                          - generic [ref=f1e105]: Delete
                - generic [ref=f1e106]:
                  - generic [ref=f1e107]: 1–1 of 1
                  - generic [ref=f1e108]:
                    - text: Rows per page
                    - combobox "Rows per page" [ref=f1e109]:
                      - option "10"
                      - option "20" [selected]
                      - option "50"
                  - button "Previous page" [disabled] [ref=f1e110]:
                    - generic [ref=f1e111]: Previous
                  - button "Next page" [disabled] [ref=f1e112]:
                    - generic [ref=f1e113]: Next
              - alert [ref=f1e114]:
                - generic [ref=f1e117]: You do not have permission to perform this action.
  - link:
    - /url: blob:http://127.0.0.1:4178/17afd4f8-f7fd-41e0-a454-8d1dab3b97ba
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
> 39  |   expect(result.violations).toEqual([]);
      |                             ^ Error: expect(received).toEqual(expected) // deep equality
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
```