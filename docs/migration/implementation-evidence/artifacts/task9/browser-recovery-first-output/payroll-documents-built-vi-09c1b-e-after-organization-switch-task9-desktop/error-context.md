# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built viewer/module denial and late payroll response after organization switch
- Location: e2e/payroll-documents.spec.ts:313:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByText('This feature is pending React migration.')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByText('This feature is pending React migration.') with timeout 5000ms
  - waiting for getByText('This feature is pending React migration.')

```

```yaml
- link "Skip to content":
  - /url: "#main-content"
- complementary:
  - text: SoloHQ
  - navigation "Workspace":
    - link "Team & Accounts":
      - /url: /org/21/team
  - paragraph: Browser User
  - paragraph: viewer
  - link "All organizations":
    - /url: /organizations
- banner:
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
  - heading "Page unavailable" [level=1]
  - alert:
    - heading "Something went wrong" [level=2]
    - paragraph: This page is unavailable in your workspace.
```

# Test source

```ts
  230 |   const errors: string[] = [];
  231 |   page.on("pageerror", (e) => errors.push(e.message));
  232 |   const pdf = await PDFDocument.create(),
  233 |     font = await pdf.embedFont(StandardFonts.Helvetica);
  234 |   for (let i = 0; i < 3; i++) {
  235 |     const p = pdf.addPage([300 + i * 20, 400 + i * 30]);
  236 |     p.drawText(`SOURCE PAGE ${i + 1}`, { x: 20, y: 340, font, size: 14 });
  237 |     p.drawRectangle({
  238 |       x: 20,
  239 |       y: 20,
  240 |       width: 80,
  241 |       height: 40,
  242 |       color: rgb(0.7, 0.8, 0.9),
  243 |     });
  244 |     if (i === 1) p.setRotation(degrees(90));
  245 |   }
  246 |   await page
  247 |     .getByLabel("Upload document", { exact: true })
  248 |     .setInputFiles({
  249 |       name: "source-three.pdf",
  250 |       mimeType: "application/pdf",
  251 |       buffer: Buffer.from(await pdf.save()),
  252 |     });
  253 |   await expect(
  254 |     page.getByRole("img", { name: "Document page 1", exact: true }),
  255 |   ).toBeVisible();
  256 |   await page
  257 |     .getByLabel("Upload custom stamp", { exact: true })
  258 |     .setInputFiles({
  259 |       name: "mark.svg",
  260 |       mimeType: "image/svg+xml",
  261 |       buffer: Buffer.from(
  262 |         '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ff0000"/></svg>',
  263 |       ),
  264 |     });
  265 |   await page.getByLabel("Show signature", { exact: true }).uncheck();
  266 |   await page.getByLabel("Show stamp", { exact: true }).uncheck();
  267 |   await mkdir(artifacts, { recursive: true });
  268 |   await downloadPdf(
  269 |     page,
  270 |     "Export stamped PDF",
  271 |     `${artifacts}/stamp-baseline-${info.project.name}.pdf`,
  272 |   );
  273 |   await page.getByRole("button", { name: "Next page", exact: true }).click();
  274 |   await expect(
  275 |     page.getByRole("img", { name: "Document page 2", exact: true }),
  276 |   ).toBeVisible();
  277 |   await page.getByLabel("Show stamp", { exact: true }).check();
  278 |   const move = page.getByRole("button", { name: "Move stamp", exact: true });
  279 |   await move.focus();
  280 |   await page.keyboard.press("ArrowRight");
  281 |   await expect(page.getByLabel("stamp x (%)", { exact: true })).toHaveValue(
  282 |     "56",
  283 |   );
  284 |   await page.keyboard.press("+");
  285 |   await expect(page.getByLabel("stamp width (%)", { exact: true })).toHaveValue(
  286 |     "20",
  287 |   );
  288 |   await downloadPdf(
  289 |     page,
  290 |     "Export stamped PDF",
  291 |     `${artifacts}/stamp-selected-${info.project.name}.pdf`,
  292 |   );
  293 |   for (const name of ["baseline", "selected"])
  294 |     execFileSync("pdftoppm", [
  295 |       "-r",
  296 |       "72",
  297 |       "-png",
  298 |       `${artifacts}/stamp-${name}-${info.project.name}.pdf`,
  299 |       `${artifacts}/${name}-${info.project.name}`,
  300 |     ]);
  301 |   const hash = async (name: string, n: number) =>
  302 |     createHash("sha256")
  303 |       .update(
  304 |         await readFile(`${artifacts}/${name}-${info.project.name}-${n}.png`),
  305 |       )
  306 |       .digest("hex");
  307 |   expect(await hash("selected", 1)).toBe(await hash("baseline", 1));
  308 |   expect(await hash("selected", 3)).toBe(await hash("baseline", 3));
  309 |   expect(await hash("selected", 2)).not.toBe(await hash("baseline", 2));
  310 |   await visual(page, `stamper-${info.project.name}`);
  311 |   expect(errors).toEqual([]);
  312 | });
  313 | test("built viewer/module denial and late payroll response after organization switch", async ({
  314 |   page,
  315 |   request,
  316 | }, info) => {
  317 |   test.setTimeout(60000);
  318 |   await login(page, request, "viewer");
  319 |   await page.goto("/org/21/payroll");
  320 |   await expect(
  321 |     page.getByRole("link", { name: "October Payroll" }),
  322 |   ).toBeVisible();
  323 |   await expect(
  324 |     page.getByRole("button", { name: "New payroll run" }),
  325 |   ).toHaveCount(0);
  326 |   await request.post(`${api}/testing/options`, { data: { modules: [] } });
  327 |   await page.reload();
  328 |   await expect(
  329 |     page.getByText("This feature is pending React migration."),
> 330 |   ).toBeVisible();
      |     ^ Error: expect(locator).toBeVisible() failed
  331 |   await login(page, request, "owner", { status: "APPROVED", holdPay: true });
  332 |   await page.goto("/org/21/payroll/1");
  333 |   await page
  334 |     .getByRole("button", { name: "Disburse payroll", exact: true })
  335 |     .click();
  336 |   await page
  337 |     .getByRole("button", { name: "Confirm payout", exact: true })
  338 |     .click();
  339 |   await page.getByLabel("Organization", {exact:true}).selectOption("22");
  340 |   await request.post(`${api}/testing/release-pay`);
  341 |   await expect(page.getByText("October Payroll", { exact: true })).toHaveCount(
  342 |     0,
  343 |   );
  344 |   await visual(page, `identity-${info.project.name}`);
  345 | });
  346 | 
```