# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: workforce.spec.ts >> owner audited reveal, compensation preservation, lifecycle and authenticated files
- Location: e2e/workforce.spec.ts:92:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator:  getByText('owner', { exact: true })
Expected: visible
Received: hidden
Timeout:  5000ms

Call log:
  - Expect "toBeVisible" getByText('owner', { exact: true }) with timeout 5000ms
  - waiting for getByText('owner', { exact: true })
    14 × locator resolved to <p class="text-secondary">owner</p>
       - unexpected value "hidden"

```

```yaml
- link "Skip to content":
  - /url: "#main-content"
- banner:
  - button "Open navigation"
  - text: Organization
  - combobox "Organization":
    - option "Alpha" [selected]
    - option "Beta"
  - button "Sign out"
  - text: Theme
  - combobox "Theme":
    - option "System theme" [selected]
    - option "Light theme"
    - option "Dark theme"
- main:
  - heading "Team & Accounts" [level=1]
  - paragraph: Organization logins and roles. HR employee records are separate.
  - button "Add member"
  - region "Team members":
    - text: Search Team members
    - searchbox "Search Team members"
    - button "Reset filters"
    - alert:
      - heading "Could not load Team members" [level=2]
      - paragraph: The requested record was not found.
      - button "Try again"
    - text: 0–0 of 0 Rows per page
    - combobox "Rows per page":
      - option "10"
      - option "20" [selected]
      - option "50"
    - button "Previous page" [disabled]: Previous
    - button "Next page" [disabled]: Next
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
  8   | import { mkdir, writeFile } from "node:fs/promises";
  9   | const artifacts =
  10  |   "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task7";
  11  | async function login(
  12  |   page: Page,
  13  |   request: APIRequestContext,
  14  |   role = "owner",
  15  |   settings: Record<string, unknown> = {},
  16  | ) {
  17  |   await request.post("http://127.0.0.1:4184/testing/reset", { data: settings });
  18  |   await page.goto("/login");
  19  |   await page.getByLabel("Email or username").fill(role);
  20  |   await page.getByLabel(/^Password/).fill("password");
  21  |   await page.getByRole("button", { name: "Sign in", exact: true }).click();
  22  |   await page.getByRole("button", { name: "Open Alpha", exact: true }).click();
> 23  |   await expect(page.getByText(role, { exact: true })).toBeVisible();
      |                                                       ^ Error: expect(locator).toBeVisible() failed
  24  |   await page.goto("/org/21/employees/7");
  25  |   await expect(page.getByText(role, { exact: true })).toBeVisible();
  26  |   await expect(
  27  |     page.getByRole("heading", { name: "Ada Worker", exact: true }),
  28  |   ).toBeVisible();
  29  | }
  30  | const state = async (request: APIRequestContext) =>
  31  |   (await request.get("http://127.0.0.1:4184/testing/state")).json();
  32  | test("member hidden edit, assignments and quick create keep exact payload and saved receipt", async ({
  33  |   page,
  34  |   request,
  35  | }, info) => {
  36  |   await login(page, request, "member", { failList: true });
  37  |   await page
  38  |     .getByRole("button", { name: "Edit employee", exact: true })
  39  |     .click();
  40  |   await page.getByLabel("Phone", { exact: true }).fill("555");
  41  |   await page
  42  |     .getByRole("button", { name: "Save employee", exact: true })
  43  |     .click();
  44  |   await expect(page.getByRole("dialog")).toHaveCount(0);
  45  |   const edit = (await state(request)).writes[0].body;
  46  |   expect(edit.phone).toBe("555");
  47  |   for (const field of [
  48  |     "salary",
  49  |     "national_id",
  50  |     "passport_number",
  51  |     "date_of_birth",
  52  |   ])
  53  |     expect(edit).not.toHaveProperty(field);
  54  |   expect(edit.meta_json).toMatchObject({
  55  |     unknown: { keep: 1 },
  56  |     bank_name: "Bank",
  57  |   });
  58  |   await page
  59  |     .getByRole("button", { name: "Employment & history", exact: true })
  60  |     .click();
  61  |   await expect(
  62  |     page.getByRole("table", { name: "Assignment history" }),
  63  |   ).toContainText("Engineer");
  64  |   await page
  65  |     .getByRole("link", { name: "Employees", exact: true })
  66  |     .last()
  67  |     .click();
  68  |   await page.getByRole("button", { name: "Add employee", exact: true }).click();
  69  |   await page.getByLabel(/^Full name/).fill("New worker");
  70  |   await page.getByRole("button", { name: "Add staff", exact: true }).click();
  71  |   await expect(
  72  |     page.getByRole("heading", { name: "New worker", exact: true }),
  73  |   ).toBeVisible();
  74  |   const creates = (await state(request)).writes.filter(
  75  |     (w: { method: string; path: string }) =>
  76  |       w.method === "POST" && w.path.endsWith("/employees"),
  77  |   );
  78  |   expect(creates).toHaveLength(1);
  79  |   expect(creates[0].body).not.toHaveProperty("salary");
  80  |   await mkdir(artifacts, { recursive: true });
  81  |   await page.screenshot({
  82  |     path: `${artifacts}/profile-${info.project.name}.png`,
  83  |     fullPage: true,
  84  |   });
  85  |   expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  86  |   expect(
  87  |     await page.evaluate(
  88  |       () => document.documentElement.scrollWidth <= innerWidth,
  89  |     ),
  90  |   ).toBe(true);
  91  | });
  92  | test("owner audited reveal, compensation preservation, lifecycle and authenticated files", async ({
  93  |   page,
  94  |   request,
  95  | }, info) => {
  96  |   test.setTimeout(60000);
  97  |   const errors: string[] = [];
  98  |   page.on("pageerror", (e) => errors.push(e.message));
  99  |   await login(page, request);
  100 |   await page
  101 |     .getByRole("button", { name: "Reveal personal details", exact: true })
  102 |     .click();
  103 |   await expect(page.getByText("BROWSER-SECRET", { exact: true })).toBeVisible();
  104 |   expect(
  105 |     await page.evaluate(() => JSON.stringify({ ...localStorage })),
  106 |   ).not.toContain("BROWSER-SECRET");
  107 |   await page
  108 |     .getByRole("button", { name: "Hide personal details", exact: true })
  109 |     .click();
  110 |   await expect(page.getByText("BROWSER-SECRET", { exact: true })).toHaveCount(
  111 |     0,
  112 |   );
  113 |   await page.getByRole("button", { name: "Compensation", exact: true }).click();
  114 |   await page
  115 |     .getByRole("button", { name: "Edit revision", exact: true })
  116 |     .click();
  117 |   await page.getByLabel("Revision notes", { exact: true }).fill("Appraisal");
  118 |   await page
  119 |     .getByRole("button", { name: "Save revision", exact: true })
  120 |     .click();
  121 |   await expect(page.getByRole("dialog")).toHaveCount(0);
  122 |   const payload = (await state(request)).writes[0].body;
  123 |   expect(payload).toMatchObject({
```