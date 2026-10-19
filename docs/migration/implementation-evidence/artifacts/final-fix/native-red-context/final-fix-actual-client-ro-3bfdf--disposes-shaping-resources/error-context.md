# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: final-fix.spec.ts >> actual client route exports Arabic statement with native fonts and disposes shaping resources
- Location: e2e/final-fix.spec.ts:4:43

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByTitle('Statement of Account PDF')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByTitle('Statement of Account PDF') with timeout 5000ms
  - waiting for getByTitle('Statement of Account PDF')

```

```yaml
- link "Skip to content":
  - /url: "#main-content"
- complementary:
  - text: SoloHQ
  - navigation "Workspace":
    - link "Projects":
      - /url: /org/21/projects
    - link "Clients":
      - /url: /org/21/clients
    - link "Invoices":
      - /url: /org/21/invoices
    - link "Timesheets":
      - /url: /org/21/timesheets
    - link "Team & Accounts":
      - /url: /org/21/team
    - link "Settings":
      - /url: /org/21/settings
  - paragraph: Browser Owner
  - paragraph: owner
  - link "All organizations":
    - /url: /organizations
- banner:
  - text: Organization
  - combobox "Organization":
    - option "Alpha Workspace" [selected]
    - option "Beta Workspace"
  - button "Sign out"
  - text: Theme
  - combobox "Theme":
    - option "System theme" [selected]
    - option "Light theme"
    - option "Dark theme"
- main:
  - navigation "Breadcrumb":
    - link "Clients":
      - /url: /org/21/clients
  - heading "Arabic Client" [level=1]
  - button "Edit client"
  - link "New invoice":
    - /url: /org/21/invoices/new?clientId=4
  - heading "Profile" [level=2]
  - paragraph: "Legal name: شركة النور"
  - paragraph: · client@example.test · هاتف ١٢٣
  - paragraph: الرياض، شارع الملك
  - paragraph: ·
  - paragraph
  - text: Active
  - heading "Projects" [level=2]
  - region "Client projects":
    - text: Search Client projects
    - searchbox "Search Client projects"
    - button "Reset filters"
    - table "Client projects":
      - caption: Client projects
      - rowgroup:
        - row "Sort by Project Sort by Scope Sort by Status":
          - columnheader "Sort by Project":
            - button "Sort by Project": Project
          - columnheader "Sort by Scope":
            - button "Sort by Scope": Scope
          - columnheader "Sort by Status":
            - button "Sort by Status": Status
      - rowgroup:
        - row "Site Scope Active":
          - cell "Site":
            - link "Site":
              - /url: /org/21/projects/5
          - cell "Scope"
          - cell "Active"
    - text: 1–1 of 1 Rows per page
    - combobox "Rows per page":
      - option "10"
      - option "20" [selected]
      - option "50"
    - button "Previous page" [disabled]: Previous
    - button "Next page" [disabled]: Next
  - heading "Quotes" [level=2]
  - status: Quotes module is disabled.
  - heading "Statement of account" [level=2]
  - region "Client invoices":
    - text: Search Client invoices
    - searchbox "Search Client invoices"
    - button "Reset filters"
    - table "Client invoices":
      - caption: Client invoices
      - rowgroup:
        - row "Sort by Reference Sort by Date Sort by Project Sort by Status Sort by Gross amount":
          - columnheader "Sort by Reference":
            - button "Sort by Reference": Reference
          - columnheader "Sort by Date":
            - button "Sort by Date": Date
          - columnheader "Sort by Project":
            - button "Sort by Project": Project
          - columnheader "Sort by Status":
            - button "Sort by Status": Status
          - columnheader "Sort by Gross amount":
            - button "Sort by Gross amount": Gross amount
      - rowgroup:
        - row "INV-6 Oct 10, 2026 Site Retention held $20.00":
          - cell "INV-6":
            - link "INV-6":
              - /url: /org/21/invoices/6
          - cell "Oct 10, 2026":
            - time: Oct 10, 2026
          - cell "Site"
          - cell "Retention held"
          - cell "$20.00"
        - row "INV-6 Oct 10, 2026 Site Retention held ¥7":
          - cell "INV-6":
            - link "INV-6":
              - /url: /org/21/invoices/9
          - cell "Oct 10, 2026":
            - time: Oct 10, 2026
          - cell "Site"
          - cell "Retention held"
          - cell "¥7"
    - text: 1–2 of 2 Rows per page
    - combobox "Rows per page":
      - option "10"
      - option "20" [selected]
      - option "50"
    - button "Previous page" [disabled]: Previous
    - button "Next page" [disabled]: Next
  - status: Some display currency metadata differs from the stored document currency. Stored document currency is used.
  - region "JPY summary":
    - heading "JPY" [level=3]
    - paragraph: "Total Contracted: ¥0"
    - paragraph: "Total Gross Billed: ¥7"
    - paragraph: "Retention Held: ¥2"
    - paragraph: "Retention Released: ¥0"
    - paragraph: "Net Outstanding: ¥0"
  - region "KWD summary":
    - heading "KWD" [level=3]
    - paragraph: "Total Contracted: KWD 100.000"
    - paragraph: "Total Gross Billed: KWD 0.000"
    - paragraph: "Retention Held: KWD 0.000"
    - paragraph: "Retention Released: KWD 0.000"
    - paragraph: "Net Outstanding: KWD 0.000"
  - region "USD summary":
    - heading "USD" [level=3]
    - paragraph: "Total Contracted: $0.00"
    - paragraph: "Total Gross Billed: $20.00"
    - paragraph: "Retention Held: $2.00"
    - paragraph: "Retention Released: $0.00"
    - paragraph: "Net Outstanding: $2.00"
  - button "View Statement of Account PDF"
  - status: Invoice and quote editing routes are pending the document workflow migration.
  - alert: Unable to complete this action. Please try again.
```

# Test source

```ts
  1  | import { test, expect } from "@playwright/test";
  2  | import { writeFile } from "node:fs/promises";
  3  | import { execFileSync } from "node:child_process";
  4  | for (const script of ["Latin", "Arabic"]) test(`actual client route exports ${script} statement with native fonts and disposes shaping resources`, async ({ page }, info) => {
  5  |   const errors: string[] = [];
  6  |   page.on("pageerror", (e) => errors.push(e.message));
  7  |   // Local fixture records only; production statement spec/font/shaper/renderer run unchanged.
  8  |   if (script === "Arabic") await page.route("**/api/v1/organizations/21/clients", async (route) => {
  9  |     const response = await route.fetch();
  10 |     const clients = await response.json();
  11 |     await route.fulfill({ response, json: clients.map((c: Record<string, unknown>) => ({ ...c, name: "شركة النور", address: "الرياض، شارع الملك", phone: "هاتف ١٢٣", meta_json: { display_name: "Arabic Client" } })) });
  12 |   });
  13 |   await page.goto("/login");
  14 |   await page.getByLabel("Email or username").fill("owner");
  15 |   await page.getByLabel(/^Password/).fill("password");
  16 |   await page.getByRole("button", { name: "Sign in", exact: true }).click();
  17 |   await page.getByRole("button", { name: "Open Alpha Workspace" }).click();
  18 |   await page.goto("/org/21/clients/4");
  19 |   const fontCount = await page.evaluate(() => document.fonts.size);
  20 |   await page.getByRole("button", { name: "View Statement of Account PDF" }).click();
> 21 |   await expect(page.getByTitle("Statement of Account PDF")).toBeVisible();
     |                                                             ^ Error: expect(locator).toBeVisible() failed
  22 |   const url = await page.getByTitle("Statement of Account PDF").getAttribute("src");
  23 |   const bytes = await page.evaluate(async (src) => Array.from(new Uint8Array(await (await fetch(src!)).arrayBuffer())), url);
  24 |   expect(bytes.slice(0, 4)).toEqual([37, 80, 68, 70]);
  25 |   const path = info.outputPath(`statement-${script.toLowerCase()}.pdf`);
  26 |   await writeFile(path, new Uint8Array(bytes));
  27 |   const text = execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
  28 |   expect(text).toContain("STATEMENT OF ACCOUNT");
  29 |   expect(text).toContain("SUMMARY BY CURRENCY");
  30 |   expect(text).toContain("INV-6");
  31 |   if (script === "Latin") expect(text).toContain("Legal Client");
  32 |   else { expect(text).not.toContain("شركة"); expect(execFileSync("pdfimages", ["-list", path], { encoding: "utf8" })).toMatch(/image/); }
  33 |   await writeFile(info.outputPath("extracted-text.txt"), text);
  34 |   execFileSync("pdftoppm", ["-f", "1", "-singlefile", "-scale-to", "1200", "-png", path, info.outputPath("statement")]);
  35 |   expect(await page.evaluate(() => document.fonts.size)).toBe(fontCount);
  36 |   await page.getByRole("button", { name: "Close dialog" }).click();
  37 |   expect(await page.evaluate(async (src) => { try { await fetch(src!); return false; } catch { return true; } }, url)).toBe(true);
  38 |   expect(errors).toEqual([]);
  39 | });
  40 | 
```