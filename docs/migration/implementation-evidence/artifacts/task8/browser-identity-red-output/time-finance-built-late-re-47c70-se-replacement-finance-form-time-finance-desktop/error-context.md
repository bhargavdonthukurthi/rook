# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: time-finance.spec.ts >> built late repayment remains scoped to old employee and cannot close replacement finance form
- Location: e2e/time-finance.spec.ts:392:1

# Error details

```
Error: expect(locator).toHaveCount(expected) failed

Locator:  getByRole('heading', { name: 'Bea Worker', exact: true })
Expected: 1
Received: 0
Timeout:  5000ms

Call log:
  - Expect "toHaveCount" getByRole('heading', { name: 'Bea Worker', exact: true }) with timeout 5000ms
  - waiting for getByRole('heading', { name: 'Bea Worker', exact: true })
    14 × locator resolved to 0 elements
       - unexpected value "0"

```

# Page snapshot

```yaml
- generic:
  - generic:
    - link [aria-hidden]:
      - /url: "#main-content"
      - text: Skip to content
    - generic:
      - complementary [aria-hidden]:
        - generic: SoloHQ
        - navigation:
          - link:
            - /url: /org/21/projects
            - generic: Projects
          - link:
            - /url: /org/21/employees
            - generic: Employees
          - link:
            - /url: /org/21/timesheets
            - generic: Timesheets
          - link:
            - /url: /org/21/payroll
            - generic: Payroll
          - link:
            - /url: /org/21/team
            - generic: Team & Accounts
        - generic:
          - paragraph: Browser User
          - paragraph: owner
          - link:
            - /url: /organizations
            - text: All organizations
      - generic:
        - banner [aria-hidden]:
          - generic:
            - generic:
              - generic:
                - generic: Organization
                - combobox
          - generic:
            - button:
              - generic: Sign out
            - generic:
              - generic: Theme
              - combobox
        - main:
          - generic:
            - generic [aria-hidden]:
              - generic:
                - navigation:
                  - link:
                    - /url: /org/21/employees
                    - text: Employees
                - heading [level=1]: Bea Worker
                - paragraph: EMP-7 · ·
              - generic:
                - generic:
                  - button:
                    - generic: Edit employee
                  - button:
                    - generic: Terminate
                  - button:
                    - generic: Archive
                  - button:
                    - generic: Delete
            - generic [aria-hidden]: Active
            - group [aria-hidden]:
              - button:
                - generic: Overview
              - button:
                - generic: Employment & history
              - button:
                - generic: Compensation
              - button:
                - generic: Documents & compliance
              - button:
                - generic: Financial hub
            - generic:
              - generic:
                - generic:
                  - generic [aria-hidden]:
                    - heading [level=2]: Employee financials
                  - group [aria-hidden]:
                    - button:
                      - generic: Overview & ledger
                    - button:
                      - generic: Advances
                    - button:
                      - generic: Loans
                    - button:
                      - generic: Reimbursements
                    - button:
                      - generic: Refresh financials
                  - generic [aria-hidden]:
                    - button:
                      - generic: New loan
                  - region "Employee loans":
                    - generic [aria-hidden]:
                      - generic:
                        - generic: Search Employee loans
                        - searchbox
                      - button:
                        - generic: Reset filters
                    - generic [aria-hidden]:
                      - table:
                        - caption: Employee loans
                        - rowgroup:
                          - row:
                            - columnheader:
                              - button: Reference ↕
                            - columnheader:
                              - button: Type ↕
                            - columnheader: Principal
                            - columnheader: Status
                            - columnheader: Details
                            - columnheader: Actions
                    - generic [aria-hidden]:
                      - heading [level=2]: No Employee loans yet
                      - paragraph: Records will appear here when they are available.
                    - generic:
                      - generic: 0–0 of 0
                      - generic [aria-hidden]:
                        - text: Rows per page
                        - combobox
                      - button [disabled] [aria-hidden]:
                        - generic: Previous
                      - button [disabled] [aria-hidden]:
                        - generic: Next
                - link [aria-hidden]:
                  - /url: /org/21/timesheets?employee_id=8
                  - text: View worker timesheets
  - dialog [ref=f1e2]:
    - heading "New loan" [level=2] [ref=f1e3]
    - paragraph [ref=f1e4]: Amounts in KWD. Saving uses authoritative server calculations.
    - generic [ref=f1e6]:
      - heading "Loan details" [level=1] [ref=f1e9]
      - generic [ref=f1e10]:
        - group [ref=f1e11]:
          - generic [ref=f1e12]:
            - generic [ref=f1e13]: Currency
            - textbox "Currency" [ref=f1e14]: KWD
          - generic [ref=f1e15]:
            - generic [ref=f1e16]: Loan type
            - combobox "Loan type" [ref=f1e17]:
              - option "PERSONAL" [selected]
              - option "HOUSING"
              - option "VEHICLE"
              - option "EDUCATION"
              - option "EMERGENCY"
              - option "OTHER"
          - generic [ref=f1e18]:
            - generic [ref=f1e19]: Principal amount (KWD)
            - textbox "Principal amount (KWD)" [ref=f1e20]
          - generic [ref=f1e21]:
            - generic [ref=f1e22]: Annual interest percent
            - textbox "Annual interest percent" [ref=f1e23]: "0"
          - generic [ref=f1e24]:
            - generic [ref=f1e25]: Term months
            - textbox "Term months" [ref=f1e26]: "12"
          - status [ref=f1e27]:
            - generic [ref=f1e31]:
              - paragraph [ref=f1e32]: "Informational EMI preview: KWD 0.000"
              - paragraph [ref=f1e33]: "Preview total repayable: KWD 0.000"
              - paragraph [ref=f1e34]: The server calculates saved installments separately. Zero-rate installment division truncates minor units; interest installments use server rounding. Repayments are capped by the returned balance.
          - generic [ref=f1e35]:
            - generic [ref=f1e36]: Request date
            - textbox "Request date" [ref=f1e37]: 2026-10-15
          - generic [ref=f1e38]:
            - generic [ref=f1e39]: Start deduction date
            - textbox "Start deduction date" [ref=f1e40]
          - generic [ref=f1e41]:
            - generic [ref=f1e42]: Purpose *
            - textbox "Purpose" [active] [ref=f1e43]: Bea only
          - generic [ref=f1e44]:
            - generic [ref=f1e45]: Additional notes
            - textbox "Additional notes" [ref=f1e46]
        - generic [ref=f1e47]:
          - button "Save loan" [ref=f1e48] [cursor=pointer]
          - button "Cancel" [ref=f1e50] [cursor=pointer]
    - button "Close dialog" [ref=f1e52] [cursor=pointer]
```

# Test source

```ts
  333 |   expect(
  334 |     fixture.requests.every((r: { role: string }) => r.role === "viewer"),
  335 |   ).toBe(true);
  336 |   await page.goto("/org/21/employees/7");
  337 |   await expect(
  338 |     page.getByText("This page is unavailable in your workspace."),
  339 |   ).toBeVisible();
  340 |   fixture = await state(request);
  341 |   expect(
  342 |     fixture.requests.filter((r: { path: string }) =>
  343 |       /advances|loans|reimbursements|financial-summary|ledger/.test(r.path),
  344 |     ),
  345 |   ).toHaveLength(0);
  346 |   await request.post(`${api}/testing/options`, { data: { modules: [] } });
  347 |   await page.goto("/org/21/timesheets");
  348 |   await expect(
  349 |     page.getByText("This page is unavailable in your workspace."),
  350 |   ).toBeVisible();
  351 | });
  352 | test("built member finance controls use actual backend roles and never read manager-only compensation", async ({
  353 |   page,
  354 |   request,
  355 | }) => {
  356 |   await login(page, request, "member");
  357 |   await hub(page);
  358 |   await page.reload();
  359 |   await page
  360 |     .getByRole("button", { name: "Financial hub", exact: true })
  361 |     .click();
  362 |   await expect(page.getByText("member", { exact: true })).toHaveCount(1);
  363 |   await page.getByRole("button", { name: "Loans", exact: true }).click();
  364 |   await expect(
  365 |     page.getByRole("button", { name: "New loan", exact: true }),
  366 |   ).toHaveCount(0);
  367 |   await expect(
  368 |     page.getByRole("button", { name: "Repay LN-2", exact: true }),
  369 |   ).toHaveCount(0);
  370 |   await page.getByRole("button", { name: "Advances", exact: true }).click();
  371 |   await expect(
  372 |     page.getByRole("button", { name: "Request advance", exact: true }),
  373 |   ).toBeVisible();
  374 |   await expect(
  375 |     page.getByRole("button", { name: "Edit ADV-1", exact: true }),
  376 |   ).toHaveCount(0);
  377 |   await page
  378 |     .getByRole("button", { name: "Reimbursements", exact: true })
  379 |     .click();
  380 |   await expect(
  381 |     page.getByRole("button", { name: "Edit EXP-3", exact: true }),
  382 |   ).toBeVisible();
  383 |   await expect(
  384 |     page.getByRole("button", { name: "Delete EXP-3", exact: true }),
  385 |   ).toHaveCount(0);
  386 |   expect(
  387 |     (await state(request)).requests.filter((r: { path: string }) =>
  388 |       r.path.includes("/compensations"),
  389 |     ),
  390 |   ).toHaveLength(0);
  391 | });
  392 | test("built late repayment remains scoped to old employee and cannot close replacement finance form", async ({
  393 |   page,
  394 |   request,
  395 | }) => {
  396 |   test.setTimeout(60000);
  397 |   await login(page, request, "owner", { holdRepay: true });
  398 |   await hub(page, 8);
  399 |   await page
  400 |     .getByRole("link", { name: "Employees", exact: true })
  401 |     .last()
  402 |     .click();
  403 |   await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  404 |   await page
  405 |     .getByRole("button", { name: "Financial hub", exact: true })
  406 |     .click();
  407 |   await page.getByRole("button", { name: "Loans", exact: true }).click();
  408 |   await page.getByRole("button", { name: "Repay LN-2", exact: true }).click();
  409 |   await page
  410 |     .getByRole("button", { name: "Confirm repay", exact: true })
  411 |     .click();
  412 |   await expect.poll(async () => (await state(request)).heldRepay).toBe(true);
  413 |   await page.goBack();
  414 |   await page.goBack();
  415 |   await expect(
  416 |     page.getByRole("heading", { name: "Bea Worker", exact: true }),
  417 |   ).toBeVisible();
  418 |   await page
  419 |     .getByRole("button", { name: "Financial hub", exact: true })
  420 |     .click();
  421 |   await page.getByRole("button", { name: "Loans", exact: true }).click();
  422 |   await page.getByRole("button", { name: "New loan", exact: true }).click();
  423 |   await page.getByLabel(/^Purpose/).fill("Bea only");
  424 |   const completed = page.waitForResponse(
  425 |     (r) => r.url().endsWith("/loans/2/repay") && r.status() === 200,
  426 |   );
  427 |   await request.post(`${api}/testing/release-repay`);
  428 |   await completed;
  429 |   await expect
  430 |     .poll(async () => (await state(request)).completedRepay)
  431 |     .toBe(true);
  432 |   await expect(page).toHaveURL(/\/org\/21\/employees\/8$/);
> 433 |   await expect(page.getByRole("heading", { name: "Bea Worker", exact: true, hidden: true })).toHaveCount(1);
      |                                                                                              ^ Error: expect(locator).toHaveCount(expected) failed
  434 |   await expect(page.getByRole("dialog")).toBeVisible();
  435 |   await expect(page.getByLabel(/^Purpose/)).toHaveValue("Bea only");
  436 |   expect(
  437 |     (await state(request)).writes.filter((w: { path: string }) =>
  438 |       w.path.endsWith("/loans/2/repay"),
  439 |     ),
  440 |   ).toHaveLength(1);
  441 | });
  442 | 
```