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
  265 |   await expect(page.getByText("Custom stamp: mark.svg", {exact:true})).toBeVisible();
  266 |   await page.getByLabel("Show signature", { exact: true }).uncheck();
  267 |   await page.getByLabel("Show stamp", { exact: true }).uncheck();
  268 |   await mkdir(artifacts, { recursive: true });
  269 |   await downloadPdf(
  270 |     page,
  271 |     "Export stamped PDF",
  272 |     `${artifacts}/stamp-baseline-${info.project.name}.pdf`,
  273 |   );
  274 |   await page.getByRole("button", { name: "Next page", exact: true }).click();
  275 |   await expect(
  276 |     page.getByRole("img", { name: "Document page 2", exact: true }),
  277 |   ).toBeVisible();
  278 |   await page.getByLabel("Show stamp", { exact: true }).check();
  279 |   const move = page.getByRole("button", { name: "Move stamp", exact: true });
  280 |   await move.focus();
  281 |   await page.keyboard.press("ArrowRight");
  282 |   await expect(page.getByLabel("stamp x (%)", { exact: true })).toHaveValue(
  283 |     "56",
  284 |   );
  285 |   await page.keyboard.press("+");
  286 |   await expect(page.getByLabel("stamp width (%)", { exact: true })).toHaveValue(
  287 |     "20",
  288 |   );
  289 |   await downloadPdf(
  290 |     page,
  291 |     "Export stamped PDF",
  292 |     `${artifacts}/stamp-selected-${info.project.name}.pdf`,
  293 |   );
  294 |   for (const name of ["baseline", "selected"])
  295 |     execFileSync("pdftoppm", [
  296 |       "-r",
  297 |       "72",
  298 |       "-png",
  299 |       `${artifacts}/stamp-${name}-${info.project.name}.pdf`,
  300 |       `${artifacts}/${name}-${info.project.name}`,
  301 |     ]);
  302 |   const hash = async (name: string, n: number) =>
  303 |     createHash("sha256")
  304 |       .update(
  305 |         await readFile(`${artifacts}/${name}-${info.project.name}-${n}.png`),
  306 |       )
  307 |       .digest("hex");
  308 |   expect(await hash("selected", 1)).toBe(await hash("baseline", 1));
  309 |   expect(await hash("selected", 3)).toBe(await hash("baseline", 3));
  310 |   expect(await hash("selected", 2)).not.toBe(await hash("baseline", 2));
  311 |   await visual(page, `stamper-${info.project.name}`);
  312 |   expect(errors).toEqual([]);
  313 | });
  314 | test("built viewer/module denial and late payroll response after organization switch", async ({
  315 |   page,
  316 |   request,
  317 | }, info) => {
  318 |   test.setTimeout(60000);
  319 |   await login(page, request, "viewer");
  320 |   await page.goto("/org/21/payroll");
  321 |   await expect(
  322 |     page.getByRole("link", { name: "October Payroll" }),
  323 |   ).toBeVisible();
  324 |   await expect(
  325 |     page.getByRole("button", { name: "New payroll run" }),
  326 |   ).toHaveCount(0);
  327 |   await request.post(`${api}/testing/options`, { data: { modules: [] } });
  328 |   await page.reload();
  329 |   await expect(
> 330 |     page.getByText("This feature is pending React migration."),
      |     ^ Error: expect(locator).toBeVisible() failed
  331 |   ).toBeVisible();
  332 |   await login(page, request, "owner", { status: "APPROVED", holdPay: true });
  333 |   await page.goto("/org/21/payroll/1");
  334 |   await page
  335 |     .getByRole("button", { name: "Disburse payroll", exact: true })
  336 |     .click();
  337 |   await page
  338 |     .getByRole("button", { name: "Confirm payout", exact: true })
  339 |     .click();
  340 |   await page.getByLabel("Organization", {exact:true}).selectOption("22");
  341 |   await request.post(`${api}/testing/release-pay`);
  342 |   await expect(page.getByText("October Payroll", { exact: true })).toHaveCount(
  343 |     0,
  344 |   );
  345 |   await visual(page, `identity-${info.project.name}`);
  346 | });
  347 | 
```