# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built stamper accepts bounded SVG, selected rotated PDF page, drag keyboard and unchanged nonselected pages
- Location: e2e/payroll-documents.spec.ts:223:1

# Error details

```
Test timeout of 120000ms exceeded.
```

```
Error: page.waitForEvent: Test timeout of 120000ms exceeded.
=========================== logs ===========================
waiting for event "download"
============================================================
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
          - generic [ref=f1e61]:
            - heading "Document stamper & signer" [level=1] [ref=f1e62]
            - paragraph [ref=f1e63]: Local files only. Preview at 120 DPI; raster PDF export at 150 DPI. Marks apply only to the selected page.
          - generic [ref=f1e64]:
            - generic [ref=f1e65]:
              - heading "Document" [level=2] [ref=f1e66]
              - generic [ref=f1e67]:
                - generic [ref=f1e68]: Upload document
                - button "Upload document" [ref=f1e69]
                - paragraph [ref=f1e70]: PDF, PNG or JPEG · 20 MB · 100 pages · 60 million total export pixels
              - paragraph [ref=f1e71]: source-three.pdf · Page 1 of 3
              - generic [ref=f1e72]:
                - button "Previous page" [disabled] [ref=f1e73]
                - button "Next page" [ref=f1e75] [cursor=pointer]
            - group "Stamp placement on page 1" [ref=f1e77]:
              - img "Document page 1" [ref=f1e78]
            - paragraph [ref=f1e79]: Focus a mark and use arrow keys to move. Hold Shift for larger steps. Use + / − to resize, or the width and height controls below.
            - generic [ref=f1e80]:
              - heading "Company stamp" [level=2] [ref=f1e81]
              - paragraph [ref=f1e82]: Supplied NNT stamp preset
              - generic [ref=f1e83]:
                - generic [ref=f1e84]: Show stamp
                - checkbox "Show stamp" [ref=f1e85]
              - generic [ref=f1e86]:
                - generic [ref=f1e87]: Upload custom stamp
                - button "Upload custom stamp" [ref=f1e88]
              - group [ref=f1e89]:
                - generic [ref=f1e90]:
                  - generic [ref=f1e91]:
                    - generic [ref=f1e92]: stamp x (%)
                    - spinbutton "stamp x (%)" [ref=f1e93]: "55"
                  - generic [ref=f1e94]:
                    - generic [ref=f1e95]: stamp y (%)
                    - spinbutton "stamp y (%)" [ref=f1e96]: "65"
                  - generic [ref=f1e97]:
                    - generic [ref=f1e98]: stamp width (%)
                    - spinbutton "stamp width (%)" [ref=f1e99]: "19"
                  - generic [ref=f1e100]:
                    - generic [ref=f1e101]: stamp height (%)
                    - spinbutton "stamp height (%)" [active] [ref=f1e102]: "13.57"
            - generic [ref=f1e103]:
              - heading "Signature" [level=2] [ref=f1e104]
              - paragraph [ref=f1e105]: Supplied NNT signature preset
              - generic [ref=f1e106]:
                - generic [ref=f1e107]: Show signature
                - checkbox "Show signature" [ref=f1e108]
              - generic [ref=f1e109]:
                - generic [ref=f1e110]: Upload custom signature
                - button "Upload custom signature" [ref=f1e111]
              - group [ref=f1e112]:
                - generic [ref=f1e113]:
                  - generic [ref=f1e114]:
                    - generic [ref=f1e115]: signature x (%)
                    - spinbutton "signature x (%)" [ref=f1e116]: "15"
                  - generic [ref=f1e117]:
                    - generic [ref=f1e118]: signature y (%)
                    - spinbutton "signature y (%)" [ref=f1e119]: "68"
                  - generic [ref=f1e120]:
                    - generic [ref=f1e121]: signature width (%)
                    - spinbutton "signature width (%)" [ref=f1e122]: "19"
                  - generic [ref=f1e123]:
                    - generic [ref=f1e124]: signature height (%)
                    - spinbutton "signature height (%)" [ref=f1e125]: "13.57"
            - alert [ref=f1e126]:
              - generic [ref=f1e129]: Unable to read mark. Use a valid bounded PNG, JPEG or inert SVG within 5 MB.
            - button "Export stamped PDF" [ref=f1e132] [cursor=pointer]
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
  40  |   expect(
  41  |     await page.evaluate(
  42  |       () => document.documentElement.scrollWidth <= innerWidth,
  43  |     ),
  44  |   ).toBe(true);
  45  | }
  46  | async function downloadPdf(page: Page, button: string, path: string) {
> 47  |   const pending = page.waitForEvent("download");
      |                        ^ Error: page.waitForEvent: Test timeout of 120000ms exceeded.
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
  140 |       await page
  141 |         .getByLabel("Contractor / Client name", { exact: false })
  142 |         .fill("Contractor LLC");
  143 |     else {
  144 |       await page
  145 |         .getByLabel("Employee name", { exact: false })
  146 |         .fill("Ada Worker");
  147 |       await page.getByLabel("Position", { exact: true }).fill("Engineer");
```