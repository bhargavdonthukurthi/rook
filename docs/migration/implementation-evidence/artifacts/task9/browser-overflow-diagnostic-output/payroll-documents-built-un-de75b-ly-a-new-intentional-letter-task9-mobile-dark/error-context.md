# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built uncertain archive survives failed history reads and fresh review permits only a new intentional letter
- Location: e2e/payroll-documents.spec.ts:650:1

# Error details

```
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
```

# Page snapshot

```yaml
- generic [ref=f1e2]:
  - link "Skip to content" [ref=f1e3] [cursor=pointer]:
    - /url: "#main-content"
  - generic [ref=f1e5]:
    - banner [ref=f1e6]:
      - generic [ref=f1e7]:
        - button "Open navigation" [ref=f1e9] [cursor=pointer]
        - generic [ref=f1e13]:
          - generic [ref=f1e14]: Organization
          - combobox "Organization" [ref=f1e15]:
            - option "Alpha" [selected]
            - option "Beta"
      - generic [ref=f1e16]:
        - button "Sign out" [ref=f1e17] [cursor=pointer]
        - generic [ref=f1e19]:
          - generic [ref=f1e20]: Theme
          - combobox "Theme" [ref=f1e21]:
            - option "System theme" [selected]
            - option "Light theme"
            - option "Dark theme"
    - main [ref=f1e22]:
      - generic [ref=f1e23]:
        - generic [ref=f1e24]:
          - generic [ref=f1e25]:
            - heading "Letters" [level=1] [ref=f1e26]
            - paragraph [ref=f1e27]: Generate and archive business letters, or retrieve their authenticated PDFs.
          - generic [ref=f1e28]:
            - button "Generator" [ref=f1e29] [cursor=pointer]
            - button "History" [ref=f1e31] [cursor=pointer]
        - generic [ref=f1e34]:
          - generic [ref=f1e36]:
            - heading "Letter generator" [level=1] [ref=f1e37]
            - paragraph [ref=f1e38]: All rendered letters are archived before local download.
          - generic [ref=f1e39]:
            - group [ref=f1e40]:
              - generic [ref=f1e41]:
                - heading "Template" [level=2] [ref=f1e42]
                - generic [ref=f1e43]:
                  - generic [ref=f1e44]: Letter type
                  - combobox "Letter type" [disabled] [ref=f1e45]:
                    - option "Experience Letter" [disabled] [selected]
                    - option "Relieving Letter" [disabled]
                    - option "Letter of Recommendation" [disabled]
                    - option "Formal Warning" [disabled]
                    - option "Termination of Employment" [disabled]
                    - option "Letter of Appreciation" [disabled]
                    - option "Promotion & Role Change" [disabled]
                    - option "Salary Revision" [disabled]
                    - option "Undertaking Letter" [disabled]
                - generic [ref=f1e46]:
                  - generic [ref=f1e47]: PDF layout
                  - combobox "PDF layout" [disabled] [ref=f1e48]:
                    - option "Official letterhead" [disabled] [selected]
                    - option "Modern clean" [disabled]
              - generic [ref=f1e49]:
                - heading "Recipient" [level=2] [ref=f1e50]
                - generic [ref=f1e51]:
                  - generic [ref=f1e52]: Existing employee (optional)
                  - combobox "Existing employee (optional)" [disabled] [ref=f1e53]:
                    - option "Custom recipient" [disabled] [selected]
                    - option "Ada Worker" [disabled]
                - generic [ref=f1e54]:
                  - generic [ref=f1e55]: Employee name *
                  - textbox "Employee name" [disabled] [ref=f1e56]: Ada Second
                - generic [ref=f1e57]:
                  - generic [ref=f1e58]: Position
                  - textbox "Position" [disabled] [ref=f1e59]
                - generic [ref=f1e60]:
                  - generic [ref=f1e61]: Joining date
                  - textbox "Joining date" [disabled] [ref=f1e62]: 2025-10-17
                - generic [ref=f1e63]:
                  - generic [ref=f1e64]: Last working day
                  - textbox "Last working day" [disabled] [ref=f1e65]: 2026-10-17
                - generic [ref=f1e66]:
                  - generic [ref=f1e67]: Additional notes (optional)
                  - textbox "Additional notes (optional)" [disabled] [ref=f1e68]
              - generic [ref=f1e69]:
                - heading "Issue details" [level=2] [ref=f1e70]
                - generic [ref=f1e71]:
                  - generic [ref=f1e72]: Issue date
                  - textbox "Issue date" [disabled] [ref=f1e73]: 2026-10-17
                - generic [ref=f1e74]:
                  - generic [ref=f1e75]: Company name
                  - textbox "Company name" [disabled] [ref=f1e76]: Alpha
                - generic [ref=f1e77]:
                  - generic [ref=f1e78]: HR / signatory name
                  - textbox "HR / signatory name" [disabled] [ref=f1e79]
            - status [ref=f1e80]:
              - generic [ref=f1e83]: Letter 2 archived successfully. Local download requested.
            - generic [ref=f1e85]:
              - button "Generate and archive PDF" [disabled] [ref=f1e86]
              - button "Start another letter" [ref=f1e88] [cursor=pointer]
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
  39  |   expect(result.violations).toEqual([]);
  40  |   const overflow=await page.evaluate(()=>({viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,elements:[...document.querySelectorAll("*")].flatMap(element=>{const rect=element.getBoundingClientRect();if(rect.width && rect.height && rect.right > innerWidth+1){const style=getComputedStyle(element);return [{tag:element.tagName,className:element.className,left:rect.left,right:rect.right,width:rect.width,minWidth:style.minWidth,minInlineSize:style.minInlineSize,display:style.display,flexWrap:style.flexWrap}];}return []})}));
  41  |   await writeFile(`${artifacts}/${name}-overflow.json`,JSON.stringify(overflow,null,2));
> 42  |   expect(overflow.scrollWidth <= overflow.viewport).toBe(true);
      |                                                     ^ Error: expect(received).toBe(expected) // Object.is equality
  43  | }
  44  | async function downloadPdf(page: Page, button: string, path: string) {
  45  |   const pending = page.waitForEvent("download");
  46  |   await page.getByRole("button", { name: button, exact: true }).click();
  47  |   await (await pending).saveAs(path);
  48  |   return execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
  49  | }
  50  | test("built payroll calculate selected override notes trace approve uncertain pay and reconciliation", async ({
  51  |   page,
  52  |   request,
  53  | }, info) => {
  54  |   test.setTimeout(90000);
  55  |   await login(page, request);
  56  |   await page.goto("/org/21/payroll/1");
  57  |   await page
  58  |     .getByRole("button", { name: "Calculate payroll", exact: true })
  59  |     .click();
  60  |   await expect(
  61  |     page.getByText("UNAPPROVED_HOURS:", { exact: false }),
  62  |   ).toBeVisible();
  63  |   await page
  64  |     .getByRole("button", { name: "Override unapproved hours", exact: true })
  65  |     .click();
  66  |   await page.getByLabel("Include entry 5").uncheck();
  67  |   await page.getByLabel("Override reason").fill("Approved entry 4 for payout");
  68  |   await page.getByRole("button", { name: "Recalculate with override" }).click();
  69  |   await expect(page.getByRole("dialog")).toHaveCount(0);
  70  |   await expect(
  71  |     page.getByText("MISSING_TIMESHEET_HOURS:", { exact: false }),
  72  |   ).toBeVisible();
  73  |   expect((await state(request)).writes.at(-1).body).toEqual({
  74  |     override_entry_ids: [4],
  75  |     override_reason: "Approved entry 4 for payout",
  76  |   });
  77  |   await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  78  |   await expect(
  79  |     page.getByRole("table", { name: "Payslip calculation trace" }),
  80  |   ).toContainText("AGREEMENT");
  81  |   await page.getByLabel("Payslip notes").fill("Reviewed payroll");
  82  |   await page.getByRole("button", { name: "Save notes", exact: true }).click();
  83  |   await mkdir(artifacts, { recursive: true });
  84  |   const text = await downloadPdf(
  85  |     page,
  86  |     "Download payslip PDF",
  87  |     `${artifacts}/payslip-${info.project.name}.pdf`,
  88  |   );
  89  |   expect(text).toContain("12.345");
  90  |   expect(text).toContain("AGREEMENT");
  91  |   expect(text).toContain("Reviewed payroll");
  92  |   await page.getByRole("link", { name: "Payroll run", exact: true }).click();
  93  |   await page
  94  |     .getByRole("button", { name: "Approve payroll", exact: true })
  95  |     .click();
  96  |   await page
  97  |     .getByRole("button", { name: "Confirm approve", exact: true })
  98  |     .click();
  99  |   await request.post(`${api}/testing/options`, { data: { dropPay: true } });
  100 |   await page
  101 |     .getByRole("button", { name: "Disburse payroll", exact: true })
  102 |     .click();
  103 |   await page
  104 |     .getByRole("button", { name: "Confirm payout", exact: true })
  105 |     .click();
  106 |   await expect(page.getByText(/The payout outcome is uncertain/)).toBeVisible();
  107 |   await page.getByRole("button", { name: "Close dialog" }).click();
  108 |   await page.getByRole("button", { name: "Review server state" }).click();
  109 |   await expect(page.getByText("Persisted payroll reviewed.")).toBeVisible();
  110 |   expect(
  111 |     (await state(request)).writes.filter((w: { path: string }) =>
  112 |       w.path.endsWith("/pay"),
  113 |     ),
  114 |   ).toHaveLength(1);
  115 |   await visual(page, `payroll-${info.project.name}`);
  116 |   await page.goto("/org/21/employees/7");
  117 |   await page
  118 |     .getByRole("button", { name: "Financial hub", exact: true })
  119 |     .click();
  120 |   await expect(
  121 |     page.getByText(/The summary excludes partially repaid advances/),
  122 |   ).toBeVisible();
  123 |   await page.getByRole("button", { name: "Advances", exact: true }).click();
  124 |   await page.getByText("View details ADV-PAY", { exact: true }).click();
  125 |   await expect(page.getByText(/Remaining:/)).toContainText("7.500");
  126 |   await expect(
  127 |     page.getByRole("button", { name: "Repay ADV-PAY", exact: true }),
  128 |   ).toHaveCount(0);
  129 |   await visual(page, `post-payroll-advance-${info.project.name}`);
  130 | });
  131 | test("built nine letter templates, audited worker PII, archive history PDF and deletion", async ({
  132 |   page,
  133 |   request,
  134 | }, info) => {
  135 |   test.setTimeout(120000);
  136 |   await login(page, request);
  137 |   await page.goto("/org/21/letters");
  138 |   const types = [
  139 |     "experience",
  140 |     "relieving",
  141 |     "recommendation",
  142 |     "warning",
```