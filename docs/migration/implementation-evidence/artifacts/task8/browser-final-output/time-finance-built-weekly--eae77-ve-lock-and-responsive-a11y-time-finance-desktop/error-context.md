# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: time-finance.spec.ts >> built weekly allocation, partial receipts, persisted retry, submit approve lock and responsive a11y
- Location: e2e/time-finance.spec.ts:59:1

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
- generic [ref=e2]:
  - link "Skip to content" [ref=e3] [cursor=pointer]:
    - /url: "#main-content"
  - generic [ref=e4]:
    - complementary [ref=e5]:
      - generic [ref=e6]: SoloHQ
      - navigation "Workspace" [ref=e7]:
        - link "Setup" [ref=e8] [cursor=pointer]:
          - /url: /
    - generic [ref=e13]:
      - banner [ref=e14]:
        - generic [ref=e15]: Workspace connection pending
        - generic [ref=e18]:
          - generic [ref=e19]: Theme
          - combobox "Theme" [ref=e20]:
            - option "System theme" [selected]
            - option "Light theme"
            - option "Dark theme"
      - main [ref=e21]:
        - generic [ref=e22]:
          - generic [ref=e24]:
            - heading "SoloHQ setup" [level=1] [ref=e25]
            - paragraph [ref=e26]: Configure the public API address to enable the React workspace.
          - region [ref=e28]:
            - heading "No business data connected" [level=2] [ref=e29]
            - paragraph [ref=e30]: Set VITE_API_BASE_URL to your backend address and rebuild to enable sign-in and organization selection. No business records are loaded before the API is configured.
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
  10  |   "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task8/browser-final-captures";
  11  | const api = "http://127.0.0.1:4185";
  12  | async function login(
  13  |   page: Page,
  14  |   request: APIRequestContext,
  15  |   role = "owner",
  16  |   options: Record<string, unknown> = {},
  17  | ) {
  18  |   await request.post(`${api}/testing/reset`, { data: options });
  19  |   await page.goto("/login");
> 20  |   await page.getByLabel("Email or username").fill(role);
      |                                              ^ Error: locator.fill: Test timeout of 60000ms exceeded.
  21  |   await page.getByLabel(/^Password/).fill("password");
  22  |   await page.getByRole("button", { name: "Sign in", exact: true }).click();
  23  |   await page.getByRole("button", { name: "Open Alpha", exact: true }).click();
  24  |   await expect(page.getByText(role, { exact: true })).toHaveCount(1);
  25  | }
  26  | const state = async (request: APIRequestContext) =>
  27  |   (await request.get(`${api}/testing/state`)).json();
  28  | async function week(page: Page) {
  29  |   await page.goto("/org/21/timesheets");
  30  |   await page.getByLabel("Week containing").fill("2026-10-12");
  31  |   await expect(
  32  |     page.getByRole("table", { name: "Weekly timesheets" }),
  33  |   ).toContainText("Ada Worker");
  34  | }
  35  | async function hub(page: Page, id = 7) {
  36  |   await page.goto(`/org/21/employees/${id}`);
  37  |   await page
  38  |     .getByRole("button", { name: "Financial hub", exact: true })
  39  |     .click();
  40  |   await expect(
  41  |     page.getByRole("heading", { name: "Employee financials", exact: true }),
  42  |   ).toBeVisible();
  43  | }
  44  | async function visual(page: Page, name: string) {
  45  |   await mkdir(artifacts, { recursive: true });
  46  |   await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true });
  47  |   const result = await new AxeBuilder({ page }).analyze();
  48  |   await writeFile(
  49  |     `${artifacts}/${name}-axe.json`,
  50  |     JSON.stringify(result.violations, null, 2),
  51  |   );
  52  |   expect(result.violations).toEqual([]);
  53  |   expect(
  54  |     await page.evaluate(
  55  |       () => document.documentElement.scrollWidth <= innerWidth,
  56  |     ),
  57  |   ).toBe(true);
  58  | }
  59  | test("built weekly allocation, partial receipts, persisted retry, submit approve lock and responsive a11y", async ({
  60  |   page,
  61  |   request,
  62  | }, info) => {
  63  |   test.setTimeout(60000);
  64  |   const errors: string[] = [];
  65  |   page.on("pageerror", (e) => errors.push(e.message));
  66  |   await login(page, request, "owner", { failTuesday: true });
  67  |   await week(page);
  68  |   await expect(page.getByText("KWD", { exact: false }).first()).toBeVisible();
  69  |   await visual(page, `week-${info.project.name}`);
  70  |   await page
  71  |     .getByRole("button", { name: "Log week timesheet", exact: true })
  72  |     .click();
  73  |   const dialog = page.getByRole("dialog");
  74  |   await dialog.getByRole("button", { name: "Quick fill 8h Mon–Sat" }).click();
  75  |   await expect(dialog.getByLabel("Row 1 Sat hours")).toHaveValue("8");
  76  |   await expect(dialog.getByLabel("Row 1 Sun hours")).toHaveValue("");
  77  |   await dialog.getByRole("button", { name: "Clear hours" }).click();
  78  |   await dialog.getByLabel("Row 1 Mon hours").fill("8");
  79  |   await dialog.getByLabel("Row 1 Tue hours").fill("4");
  80  |   await dialog.getByLabel("Row 1 Wed hours").fill("5");
  81  |   await dialog.getByLabel("Row 1 Sun hours").fill("4");
  82  |   await dialog
  83  |     .getByRole("button", { name: "Save timesheet", exact: true })
  84  |     .click();
  85  |   await expect(dialog.getByText(/Some entries failed/)).toBeVisible();
  86  |   await expect(dialog.getByLabel("Row 1 Tue hours")).toHaveValue("");
  87  |   await expect(dialog.getByLabel("Row 1 Wed hours")).toHaveValue("5");
  88  |   await visual(page, `week-partial-${info.project.name}`);
  89  |   const partial = await state(request);
  90  |   const sunday = partial.writes.find(
  91  |     (w: { body: { work_date: string } }) => w.body.work_date === "2026-10-18",
  92  |   );
  93  |   expect(sunday.body).toMatchObject({ regular_hours: 0, overtime_hours: 4 });
  94  |   for (const key of [
  95  |     "cost_rate_minor",
  96  |     "cost_overtime_rate_minor",
  97  |     "billing_rate_minor",
  98  |     "billing_overtime_rate_minor",
  99  |   ])
  100 |     expect(sunday.body).not.toHaveProperty(key);
  101 |   await request.post(`${api}/testing/options`, {
  102 |     data: { failTuesday: false },
  103 |   });
  104 |   await dialog.getByLabel("Row 1 Tue hours").fill("4");
  105 |   await dialog
  106 |     .getByRole("button", { name: "Save timesheet", exact: true })
  107 |     .click();
  108 |   await expect(page.getByRole("dialog")).toHaveCount(0);
  109 |   expect(
  110 |     (await state(request)).timesheets.filter(
  111 |       (e: { work_date: string }) => e.work_date === "2026-10-14",
  112 |     ),
  113 |   ).toHaveLength(1);
  114 |   await page
  115 |     .getByRole("button", { name: "Submit drafts", exact: true })
  116 |     .click();
  117 |   await page
  118 |     .getByRole("button", { name: "Confirm submit", exact: true })
  119 |     .click();
  120 |   await expect(page.getByRole("dialog")).toHaveCount(0);
```