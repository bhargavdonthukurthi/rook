# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: payroll-documents.spec.ts >> built pending audited PII reveal is discarded on organization replacement
- Location: e2e/payroll-documents.spec.ts:521:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByRole('heading', { name: 'Team & Accounts', exact: true })
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByRole('heading', { name: 'Team & Accounts', exact: true }) with timeout 5000ms
  - waiting for getByRole('heading', { name: 'Team & Accounts', exact: true })

```

```yaml
- link "Skip to content":
  - /url: "#main-content"
- complementary:
  - text: SoloHQ
  - navigation "Workspace":
    - link "Employees":
      - /url: /org/21/employees
    - link "Timesheets":
      - /url: /org/21/timesheets
    - link "Payroll":
      - /url: /org/21/payroll
    - link "Letters":
      - /url: /org/21/letters
    - link "Doc Stamper":
      - /url: /org/21/doc_stamper
    - link "Team & Accounts":
      - /url: /org/21/team
  - paragraph: Browser User
  - paragraph: owner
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
  - heading "Letters" [level=1]
  - paragraph: Generate and archive business letters, or retrieve their authenticated PDFs.
  - button "Generator"
  - button "History"
  - heading "Letter generator" [level=1]
  - paragraph: All rendered letters are archived before local download.
  - group:
    - heading "Template" [level=2]
    - text: Letter type
    - combobox "Letter type":
      - option "Experience Letter" [selected]
      - option "Relieving Letter"
      - option "Letter of Recommendation"
      - option "Formal Warning"
      - option "Termination of Employment"
      - option "Letter of Appreciation"
      - option "Promotion & Role Change"
      - option "Salary Revision"
      - option "Undertaking Letter"
    - text: PDF layout
    - combobox "PDF layout":
      - option "Official letterhead" [selected]
      - option "Modern clean"
    - heading "Recipient" [level=2]
    - text: Existing employee (optional)
    - combobox "Existing employee (optional)":
      - option "Custom recipient" [selected]
      - option "Ada Worker"
    - text: Employee name
    - textbox "Employee name"
    - text: Position
    - textbox "Position"
    - text: Joining date
    - textbox "Joining date": 2025-10-17
    - text: Last working day
    - textbox "Last working day": 2026-10-17
    - text: Additional notes (optional)
    - textbox "Additional notes (optional)"
    - heading "Issue details" [level=2]
    - text: Issue date
    - textbox "Issue date": 2026-10-17
    - text: Company name
    - textbox "Company name": Alpha
    - text: HR / signatory name
    - textbox "HR / signatory name"
  - button "Generate and archive PDF"
```

# Test source

```ts
  448 |   await expect(page.getByRole("dialog")).toHaveCount(0);
  449 |   await expect(
  450 |     page.getByText("Reviewed period", { exact: true }),
  451 |   ).toBeVisible();
  452 |   await page
  453 |     .getByRole("button", { name: "Cancel payroll", exact: true })
  454 |     .click();
  455 |   await page
  456 |     .getByRole("button", { name: "Confirm cancel", exact: true })
  457 |     .click();
  458 |   await expect(
  459 |     page.getByText("Cancelled", { exact: true }).first(),
  460 |   ).toBeVisible();
  461 |   await page
  462 |     .getByRole("button", { name: "Delete payroll", exact: true })
  463 |     .click();
  464 |   await page
  465 |     .getByRole("button", { name: "Confirm delete", exact: true })
  466 |     .click();
  467 |   await expect(
  468 |     page.getByRole("link", { name: "Test payroll", exact: true }),
  469 |   ).toHaveCount(0);
  470 |   expect((await state(request)).runs).toHaveLength(1);
  471 |   await visual(page, `payroll-list-${info.project.name}`);
  472 | });
  473 | test("built archive success local download failure retries bytes only and denied history download stays explicit", async ({
  474 |   page,
  475 |   request,
  476 | }, info) => {
  477 |   await page.addInitScript(() => {
  478 |     const click = HTMLAnchorElement.prototype.click;
  479 |     HTMLAnchorElement.prototype.click = function () {
  480 |       if (
  481 |         this.download.endsWith(".pdf") &&
  482 |         (window as unknown as { failLocalSave: boolean }).failLocalSave
  483 |       )
  484 |         throw Error("Local download unavailable");
  485 |       return click.call(this);
  486 |     };
  487 |   });
  488 |   await login(page, request);
  489 |   await page.goto("/org/21/letters");
  490 |   await page.getByLabel("Employee name", { exact: false }).fill("Ada Worker");
  491 |   await page.evaluate(() => {
  492 |     (window as unknown as { failLocalSave: boolean }).failLocalSave = true;
  493 |   });
  494 |   await page
  495 |     .getByRole("button", { name: "Generate and archive PDF", exact: true })
  496 |     .click();
  497 |   await expect(
  498 |     page.getByText(/Local download failed; retry downloads the existing PDF/),
  499 |   ).toBeVisible();
  500 |   expect((await state(request)).letters).toHaveLength(1);
  501 |   await page.evaluate(() => {
  502 |     (window as unknown as { failLocalSave: boolean }).failLocalSave = false;
  503 |   });
  504 |   const text = await downloadPdf(
  505 |     page,
  506 |     "Retry local download",
  507 |     `${artifacts}/retry-local-${info.project.name}.pdf`,
  508 |   );
  509 |   expect(text).toContain("Ada Worker");
  510 |   expect((await state(request)).letters).toHaveLength(1);
  511 |   await page.getByRole("button", { name: "History", exact: true }).click();
  512 |   await request.post(`${api}/testing/options`, {
  513 |     data: { denyDownload: true },
  514 |   });
  515 |   await page
  516 |     .getByRole("button", { name: "Download letter 1", exact: true })
  517 |     .click();
  518 |   await expect(page.getByRole("alert")).toBeVisible();
  519 |   await visual(page, `history-denied-${info.project.name}`);
  520 | });
  521 | test("built pending audited PII reveal is discarded on organization replacement", async ({
  522 |   page,
  523 |   request,
  524 | }, info) => {
  525 |   await login(page, request, "owner", { holdReveal: true });
  526 |   await page.goto("/org/21/letters");
  527 |   await page
  528 |     .getByLabel("Letter type", { exact: true })
  529 |     .selectOption("undertaking");
  530 |   await page
  531 |     .getByLabel("Contractor / Client name", { exact: false })
  532 |     .fill("Contractor");
  533 |   await page
  534 |     .getByRole("button", { name: "Generate and archive PDF", exact: true })
  535 |     .click();
  536 |   await expect
  537 |     .poll(
  538 |       async () =>
  539 |         (await state(request)).requests.filter((r: { path: string }) =>
  540 |           r.path.endsWith("/pii"),
  541 |         ).length,
  542 |     )
  543 |     .toBe(1);
  544 |   await page.getByLabel("Organization", { exact: true }).selectOption("22");
  545 |   await request.post(`${api}/testing/release-reveal`);
  546 |   await expect(
  547 |     page.getByRole("heading", { name: "Team & Accounts", exact: true }),
> 548 |   ).toBeVisible();
      |     ^ Error: expect(locator).toBeVisible() failed
  549 |   expect((await state(request)).letters).toHaveLength(0);
  550 |   expect(
  551 |     await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  552 |   ).not.toContain("PASSPORT-REAL");
  553 |   await visual(page, `pii-identity-${info.project.name}`);
  554 | });
  555 | 
  556 | test("built local PNG JPEG inputs preserve image page dimensions and reject unsafe or oversized files", async ({
  557 |   page,
  558 |   request,
  559 | }, info) => {
  560 |   await login(page, request);
  561 |   await page.goto("/org/21/doc_stamper");
  562 |   for (const [type, ext] of [
  563 |     ["image/png", "png"],
  564 |     ["image/jpeg", "jpg"],
  565 |   ]) {
  566 |     const encoded = await page.evaluate((type) => {
  567 |       const canvas = document.createElement("canvas");
  568 |       canvas.width = 120;
  569 |       canvas.height = 80;
  570 |       const ctx = canvas.getContext("2d")!;
  571 |       ctx.fillStyle = "white";
  572 |       ctx.fillRect(0, 0, 120, 80);
  573 |       ctx.fillStyle = "navy";
  574 |       ctx.fillRect(10, 10, 40, 30);
  575 |       return canvas.toDataURL(type).split(",")[1]!;
  576 |     }, type!);
  577 |     await page
  578 |       .getByLabel("Upload document", { exact: true })
  579 |       .setInputFiles({
  580 |         name: `source.${ext}`,
  581 |         mimeType: type!,
  582 |         buffer: Buffer.from(encoded, "base64"),
  583 |       });
  584 |     await expect(
  585 |       page.getByRole("img", { name: "Document page 1", exact: true }),
  586 |     ).toBeVisible();
  587 |     await page.getByLabel("Show stamp", { exact: true }).uncheck();
  588 |     await page.getByLabel("Show signature", { exact: true }).uncheck();
  589 |     const path = `${artifacts}/image-${ext}-${info.project.name}.pdf`;
  590 |     await downloadPdf(page, "Export stamped PDF", path);
  591 |     const output = await PDFDocument.load(await readFile(path));
  592 |     expect(output.getPages().map((p) => p.getSize())).toEqual([
  593 |       { width: 120, height: 80 },
  594 |     ]);
  595 |   }
  596 |   await page
  597 |     .getByLabel("Upload custom stamp", { exact: true })
  598 |     .setInputFiles({
  599 |       name: "unsafe.svg",
  600 |       mimeType: "image/svg+xml",
  601 |       buffer: Buffer.from(
  602 |         '<svg xmlns="http://www.w3.org/2000/svg" onload="fetch(\'https://invalid.test\')"/>',
  603 |       ),
  604 |     });
  605 |   await expect(page.getByText(/Unable to read mark/)).toBeVisible();
  606 |   const oversized = Buffer.alloc(33);
  607 |   Buffer.from([
  608 |     137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  609 |   ]).copy(oversized);
  610 |   oversized.writeUInt32BE(100000, 16);
  611 |   oversized.writeUInt32BE(100000, 20);
  612 |   await page
  613 |     .getByLabel("Upload document", { exact: true })
  614 |     .setInputFiles({
  615 |       name: "too-large.png",
  616 |       mimeType: "image/png",
  617 |       buffer: oversized,
  618 |     });
  619 |   await expect(page.getByText(/Unable to read document/)).toBeVisible();
  620 |   const pdf = await PDFDocument.create();
  621 |   for (let n = 0; n < 101; n++) pdf.addPage([72, 72]);
  622 |   await page
  623 |     .getByLabel("Upload document", { exact: true })
  624 |     .setInputFiles({
  625 |       name: "101-pages.pdf",
  626 |       mimeType: "application/pdf",
  627 |       buffer: Buffer.from(await pdf.save()),
  628 |     });
  629 |   await expect(page.getByText(/Unable to read document/)).toBeVisible();
  630 |   expect((await state(request)).writes).toHaveLength(0);
  631 |   await visual(page, `file-bounds-${info.project.name}`);
  632 | });
  633 | 
```