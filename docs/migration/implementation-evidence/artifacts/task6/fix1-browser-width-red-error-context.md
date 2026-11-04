# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: billing.spec.ts >> review1 source503 recovery retains invoice identity and fresh stale routes enforce eligibility
- Location: e2e/billing.spec.ts:263:1

# Error details

```
Error: expect(received).toBeLessThanOrEqual(expected)

Expected: <= 390
Received:    544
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
      - status [ref=f1e23]:
        - generic [ref=f1e27]:
          - text: "Background source refresh failed: The service is temporarily unavailable. Try again later. The initialized invoice and saved receipt are retained."
          - button "Retry source refresh" [ref=f1e28] [cursor=pointer]
      - status [ref=f1e30]:
        - generic [ref=f1e33]: Save and edit this invoice as needed. Finish links the latest saved invoice to the source. A saved invoice remains committed if linkage fails.
      - status [ref=f1e35]:
        - generic [ref=f1e38]: "Latest saved invoice: INV10 (#10). Further saves update this invoice; Finish links this identity."
      - generic [ref=f1e40]:
        - generic [ref=f1e41]:
          - heading "Edit invoice" [level=1] [ref=f1e43]
          - link "Back to list" [ref=f1e45] [cursor=pointer]:
            - /url: /org/21/invoices
        - generic [ref=f1e46]:
          - generic [ref=f1e47]: Draft
          - paragraph [ref=f1e51]: "Preview total: KWD 12.000"
          - generic [ref=f1e52]:
            - generic [ref=f1e53]:
              - generic [ref=f1e54]: Document status
              - combobox "Document status" [ref=f1e55]:
                - option "draft" [selected]
                - option "open"
                - option "pending_approval"
                - option "approved"
            - group [ref=f1e56]:
              - generic [ref=f1e57]:
                - heading "Recipient and document" [level=2] [ref=f1e58]
                - group [ref=f1e59]:
                  - generic [ref=f1e60]:
                    - generic [ref=f1e61]: Saved client
                    - combobox "Saved client" [ref=f1e62]:
                      - option "Enter details manually"
                      - option "Legal Client" [selected]
                  - button "Apply selected client details" [ref=f1e63] [cursor=pointer]
                  - generic [ref=f1e65]:
                    - generic [ref=f1e66]: Client name *
                    - textbox "Client name" [ref=f1e67]: Customer
                  - generic [ref=f1e68]:
                    - generic [ref=f1e69]: Client email
                    - textbox "Client email" [ref=f1e70]
                  - generic [ref=f1e71]:
                    - generic [ref=f1e72]: Client address
                    - textbox "Client address" [ref=f1e73]
                  - generic [ref=f1e74]:
                    - generic [ref=f1e75]: Salutation
                    - textbox "Salutation" [ref=f1e76]
                  - generic [ref=f1e77]:
                    - generic [ref=f1e78]: Reference
                    - textbox "Reference" [ref=f1e79]: INV10
                    - paragraph [ref=f1e80]: Leave blank for server numbering.
                  - generic [ref=f1e81]:
                    - generic [ref=f1e82]: Saved project
                    - combobox "Saved project" [ref=f1e83]:
                      - option "No linked project"
                      - option "Site" [selected]
                  - button "Apply selected project name" [ref=f1e84] [cursor=pointer]
                  - generic [ref=f1e86]:
                    - generic [ref=f1e87]: Project name
                    - textbox "Project name" [ref=f1e88]
                  - generic [ref=f1e89]:
                    - generic [ref=f1e90]: Issue date
                    - textbox "Issue date" [ref=f1e91]: 2026-10-12
                  - generic [ref=f1e92]:
                    - generic [ref=f1e93]: Transaction currency
                    - textbox "Transaction currency" [ref=f1e94]: KWD
                - generic [ref=f1e95]:
                  - generic [ref=f1e96]:
                    - generic [ref=f1e97]: Due / validity date
                    - textbox "Due / validity date" [ref=f1e98]: 2026-10-27
                  - generic [ref=f1e99]:
                    - button "Due on receipt" [ref=f1e100] [cursor=pointer]
                    - button "7 days" [ref=f1e102] [cursor=pointer]
                    - button "15 days" [ref=f1e104] [cursor=pointer]
                    - button "30 days" [ref=f1e106] [cursor=pointer]
                  - generic [ref=f1e108]:
                    - generic [ref=f1e109]: Subject
                    - textbox "Subject" [ref=f1e110]
              - generic [ref=f1e111]:
                - heading "Line items" [level=2] [ref=f1e112]
                - group [ref=f1e113]:
                  - generic [ref=f1e114]:
                    - generic [ref=f1e115]: Use custom tables
                    - checkbox "Use custom tables" [ref=f1e116]
                    - paragraph [ref=f1e117]: Switching keeps both modes on this device. Only the selected mode is saved.
                  - generic [ref=f1e118]:
                    - generic [ref=f1e119]: Items table label
                    - textbox "Items table label" [ref=f1e120]
                  - region "Item 1" [ref=f1e121]:
                    - generic [ref=f1e122]:
                      - generic [ref=f1e123]: Item 1 description
                      - textbox "Item 1 description" [ref=f1e124]: Work
                    - generic [ref=f1e125]:
                      - generic [ref=f1e126]: Item 1 type
                      - combobox "Item 1 type" [ref=f1e127]:
                        - option "Quantity × rate" [selected]
                        - option "Flat fee"
                        - option "Description only"
                    - generic [ref=f1e128]:
                      - generic [ref=f1e129]: Item 1 quantity
                      - textbox "Item 1 quantity" [ref=f1e130]: "1"
                    - generic [ref=f1e131]:
                      - generic [ref=f1e132]: Item 1 rate
                      - textbox "Item 1 rate" [ref=f1e133]: "12"
                    - button "Remove item 1" [ref=f1e134] [cursor=pointer]
                  - button "Add line item" [ref=f1e136] [cursor=pointer]
              - generic [ref=f1e138]:
                - heading "Taxes and adjustments" [level=2] [ref=f1e139]
                - group [ref=f1e140]:
                  - generic [ref=f1e141]:
                    - generic [ref=f1e142]: Tax percent
                    - textbox "Tax percent" [ref=f1e143]: "0"
                  - generic [ref=f1e144]:
                    - button "No tax" [ref=f1e145] [cursor=pointer]
                    - button "VAT (5%)" [ref=f1e147] [cursor=pointer]
                  - generic [ref=f1e149]:
                    - generic [ref=f1e150]: Retention percent
                    - textbox "Retention percent" [ref=f1e151]: "0"
                  - generic [ref=f1e152]:
                    - generic [ref=f1e153]: Discount
                    - textbox "Discount" [ref=f1e154]: "0"
                  - generic [ref=f1e155]:
                    - generic [ref=f1e156]: Discount is a percentage
                    - checkbox "Discount is a percentage" [checked] [ref=f1e157]
                  - generic [ref=f1e158]:
                    - generic [ref=f1e159]: Shipping charges
                    - textbox "Shipping charges" [ref=f1e160]: "0"
                  - generic [ref=f1e161]:
                    - generic [ref=f1e162]: Adjustment
                    - textbox "Adjustment" [ref=f1e163]: "0"
                  - generic [ref=f1e164]:
                    - generic [ref=f1e165]: Round off
                    - textbox "Round off" [ref=f1e166]: "0"
                - generic [ref=f1e167]:
                  - generic [ref=f1e168]: Retention release date
                  - textbox "Retention release date" [ref=f1e169]
              - generic [ref=f1e170]:
                - heading "Terms and PDF" [level=2] [ref=f1e171]
                - generic [ref=f1e172]:
                  - generic [ref=f1e173]:
                    - generic [ref=f1e174]: Notes
                    - textbox "Notes" [ref=f1e175]
                  - generic [ref=f1e176]:
                    - generic [ref=f1e177]: Payment terms
                    - textbox "Payment terms" [ref=f1e178]
                  - region "Bank details" [ref=f1e179]:
                    - button "Show bank details" [ref=f1e180] [cursor=pointer]
                    - generic [ref=f1e182]:
                      - generic [ref=f1e183]:
                        - generic [ref=f1e184]: Bank field 1
                        - textbox "Bank field 1" [ref=f1e185]
                      - generic [ref=f1e186]:
                        - generic [ref=f1e187]: Bank value 1
                        - textbox "Bank value 1" [ref=f1e188]
                      - button "Remove bank field 1" [disabled] [ref=f1e189]
                    - button "Add bank field" [ref=f1e191] [cursor=pointer]
                  - generic [ref=f1e193]:
                    - generic [ref=f1e194]: PDF template
                    - combobox "PDF template" [ref=f1e195]:
                      - option "Letterhead" [selected]
                      - option "Modern"
                  - generic [ref=f1e196]:
                    - generic [ref=f1e197]: Show subtotal
                    - checkbox "Show subtotal" [ref=f1e198]
                  - button "Add extra field" [ref=f1e199] [cursor=pointer]
          - status [ref=f1e201]:
            - generic [ref=f1e204]: Document saved.
          - generic [ref=f1e206]:
            - button "Finish & link invoice" [ref=f1e207] [cursor=pointer]
            - button "Preview PDF" [ref=f1e209] [cursor=pointer]
            - button "Save draft" [ref=f1e211] [cursor=pointer]
            - button "Save & issue" [ref=f1e213] [cursor=pointer]
```

# Test source

```ts
  192 |     invoice_id: 11,
  193 |     status: "Invoiced",
  194 |     meta_json: { keep: 1 },
  195 |   });
  196 |   await page.goto("/org/21/invoices/7");
  197 |   await page
  198 |     .getByRole("link", { name: "Claim retention release", exact: true })
  199 |     .click();
  200 |   await expect(page.getByLabel("Retention percent")).toHaveValue("0");
  201 |   await page.getByRole("button", { name: "Save draft", exact: true }).click();
  202 |   await expect(
  203 |     page.getByText("Document saved.", { exact: true }),
  204 |   ).toBeVisible();
  205 |   await page
  206 |     .getByRole("button", { name: "Finish & link invoice", exact: true })
  207 |     .click();
  208 |   await expect(page.getByText(/Invoice RET-INV7 is saved/)).toBeVisible();
  209 |   await page
  210 |     .getByRole("button", { name: "Retry link only", exact: true })
  211 |     .click();
  212 |   await expect(
  213 |     page.getByRole("heading", { name: "RET-INV7", exact: true }),
  214 |   ).toBeVisible();
  215 |   expect((await state(request)).retentionUpdates).toBe(2);
  216 |   await page.goto("/org/21/quotes/9");
  217 |   await page
  218 |     .getByRole("button", { name: "Create project from quote", exact: true })
  219 |     .click();
  220 |   await page
  221 |     .getByRole("button", { name: "Create project", exact: true })
  222 |     .click();
  223 |   await expect(
  224 |     page.getByRole("heading", { name: "Customer Project", exact: true }),
  225 |   ).toBeVisible();
  226 |   expect((await state(request)).projectCreates).toBe(1);
  227 | });
  228 | test("roles, disabled modules and cross-currency reports remain honest", async ({
  229 |   page,
  230 |   request,
  231 | }, info) => {
  232 |   await login(page, request, "member", { mixed: true, disabled: true });
  233 |   await page.goto("/org/21/quotes/9");
  234 |   await expect(
  235 |     page.getByRole("heading", { name: "Q9", exact: true }),
  236 |   ).toBeVisible();
  237 |   await expect(
  238 |     page.getByRole("button", { name: "Convert to invoice", exact: true }),
  239 |   ).toHaveCount(0);
  240 |   await page.goto("/org/21/invoices/linked/quote/9");
  241 |   await expect(
  242 |     page.getByRole("heading", { name: "Page unavailable", exact: true }),
  243 |   ).toBeVisible();
  244 |   await page.goto("/org/21/projects/5");
  245 |   await expect(
  246 |     page.getByText(
  247 |       /Financial aggregates and derived health metrics are unavailable/,
  248 |     ),
  249 |   ).toBeVisible();
  250 |   await expect(
  251 |     page.getByRole("button", { name: "Bill unbilled work", exact: true }),
  252 |   ).toHaveCount(0);
  253 |   await expect(
  254 |     page.getByRole("button", { name: "Approve change order", exact: true }),
  255 |   ).toHaveCount(0);
  256 |   await page.screenshot({
  257 |     path: `${artifacts}/mixed-${info.project.name}.png`,
  258 |     fullPage: true,
  259 |   });
  260 |   expect((await state(request)).conversions).toBe(0);
  261 | });
  262 | 
  263 | test("review1 source503 recovery retains invoice identity and fresh stale routes enforce eligibility", async ({
  264 |   page,
  265 |   request,
  266 | }, info) => {
  267 |   const errors: string[] = [];
  268 |   page.on("pageerror", (e) => errors.push(e.message));
  269 |   await login(page, request, "owner", { linkFails: false });
  270 |   let unavailable = false;
  271 |   await page.route("**/api/v1/organizations/21/documents/9", async (route) => {
  272 |     if (route.request().method() === "GET" && unavailable)
  273 |       await route.fulfill({
  274 |         status: 503,
  275 |         json: { detail: "Source read unavailable" },
  276 |       });
  277 |     else await route.continue();
  278 |   });
  279 |   await page.route("**/api/v1/organizations/21/documents", async (route) => {
  280 |     if (route.request().method() === "POST") {
  281 |       const response = await route.fetch();
  282 |       unavailable = true;
  283 |       await route.fulfill({ response });
  284 |     } else await route.continue();
  285 |   });
  286 |   await page.goto("/org/21/invoices/linked/quote/9");
  287 |   await page.getByRole("button", { name: "Save draft", exact: true }).click();
  288 |   await expect(page.getByText(/Latest saved invoice: INV10/)).toBeVisible();
  289 |   await expect(
  290 |     page.getByText(/Background source refresh failed/),
  291 |   ).toBeVisible();
> 292 |   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      |                                                                         ^ Error: expect(received).toBeLessThanOrEqual(expected)
  293 |   await page.screenshot({
  294 |     path: `${artifacts}/fix1-source503-${info.project.name}.png`,
  295 |     fullPage: true,
  296 |   });
  297 |   unavailable = false;
  298 |   await page
  299 |     .getByRole("button", { name: "Retry source refresh", exact: true })
  300 |     .click();
  301 |   await expect(page.getByText(/Background source refresh failed/)).toHaveCount(
  302 |     0,
  303 |   );
  304 |   await page.getByRole("button", { name: "Save draft", exact: true }).click();
  305 |   await expect(
  306 |     page.getByText("Document saved.", { exact: true }),
  307 |   ).toBeVisible();
  308 |   await page
  309 |     .getByRole("button", { name: "Finish & link invoice", exact: true })
  310 |     .click();
  311 |   await expect(
  312 |     page.getByRole("heading", { name: "INV10", exact: true }),
  313 |   ).toBeVisible();
  314 |   expect(
  315 |     (await state(request)).documents.filter((r: { id: number }) => r.id === 10),
  316 |   ).toHaveLength(1);
  317 |   const counts = await (
  318 |     await request.get("http://127.0.0.1:4183/testing/counts")
  319 |   ).json();
  320 |   expect(counts.writes).toBe(2);
  321 |   await page.goto("/org/21/projects/5");
  322 |   await expect(
  323 |     page.getByRole("link", { name: "Invoice milestone", exact: true }),
  324 |   ).toBeVisible();
  325 |   const persisted = await state(request);
  326 |   await page.route(
  327 |     "**/api/v1/organizations/21/projects/5/milestones",
  328 |     (route) =>
  329 |       route.fulfill({
  330 |         json: persisted.milestones.map((r: object) => ({
  331 |           ...r,
  332 |           status: "Invoiced",
  333 |           invoice_id: 10,
  334 |         })),
  335 |       }),
  336 |   );
  337 |   await page
  338 |     .getByRole("link", { name: "Invoice milestone", exact: true })
  339 |     .click();
  340 |   await expect(page.getByText(/Milestone is not Approved/)).toBeVisible();
  341 |   await expect(
  342 |     page.getByRole("button", { name: "Save draft", exact: true }),
  343 |   ).toHaveCount(0);
  344 |   await expect(
  345 |     page.getByRole("link", { name: "Open existing invoice", exact: true }),
  346 |   ).toHaveAttribute("href", "/org/21/invoices/10");
  347 |   await page.route("**/api/v1/organizations/21/documents/7", async (route) => {
  348 |     const response = await route.fetch();
  349 |     await route.fulfill({
  350 |       response,
  351 |       json: { ...(await response.json()), retention_status: "released" },
  352 |     });
  353 |   });
  354 |   await page.goto("/org/21/invoices/linked/retention/7");
  355 |   await expect(
  356 |     page.getByText(/Retention is not eligible for release/),
  357 |   ).toBeVisible();
  358 |   await expect(
  359 |     page.getByRole("button", { name: "Save draft", exact: true }),
  360 |   ).toHaveCount(0);
  361 |   expect((await state(request)).milestoneWrites).toHaveLength(0);
  362 |   const finalCounts = await (
  363 |     await request.get("http://127.0.0.1:4183/testing/counts")
  364 |   ).json();
  365 |   expect(finalCounts.writes).toBe(2);
  366 |   expect(errors).toEqual([]);
  367 | });
  368 | 
```