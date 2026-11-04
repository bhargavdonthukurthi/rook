# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: workforce.spec.ts >> viewer controls and absent employee module suppress privileged workflows
- Location: e2e/workforce.spec.ts:221:1

# Error details

```
Error: expect(locator).toHaveCount(expected) failed

Locator:  getByRole('button', { name: 'Edit employee', exact: true })
Expected: 0
Received: 1
Timeout:  5000ms

Call log:
  - Expect "toHaveCount" getByRole('button', { name: 'Edit employee', exact: true }) with timeout 5000ms
  - waiting for getByRole('button', { name: 'Edit employee', exact: true })
    14 × locator resolved to 1 element
       - unexpected value "1"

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
            - navigation "Breadcrumb" [ref=f1e26]:
              - link "Employees" [ref=f1e27] [cursor=pointer]:
                - /url: /org/21/employees
            - heading "Ada Worker" [level=1] [ref=f1e28]
            - paragraph [ref=f1e29]: EMP-7 · Engineer · Engineering
          - generic [ref=f1e31]:
            - button "Edit employee" [ref=f1e32] [cursor=pointer]
            - button "Terminate" [ref=f1e34] [cursor=pointer]
            - button "Archive" [ref=f1e36] [cursor=pointer]
            - button "Delete" [ref=f1e38] [cursor=pointer]
        - generic [ref=f1e40]: Active
        - group "Employee profile sections" [ref=f1e44]:
          - button "Overview" [ref=f1e45] [cursor=pointer]
          - button "Employment & history" [ref=f1e47] [cursor=pointer]
          - button "Compensation" [ref=f1e49] [cursor=pointer]
          - button "Documents & compliance" [ref=f1e51] [cursor=pointer]
        - generic [ref=f1e55]:
          - generic [ref=f1e56]:
            - heading "Personal and contact" [level=2] [ref=f1e58]
            - generic [ref=f1e59]:
              - generic [ref=f1e60]:
                - term [ref=f1e61]: name
                - definition [ref=f1e62]: Ada Worker
              - generic [ref=f1e63]:
                - term [ref=f1e64]: first name
                - definition [ref=f1e65]: Ada
              - generic [ref=f1e66]:
                - term [ref=f1e67]: last name
                - definition [ref=f1e68]: Worker
              - generic [ref=f1e69]:
                - term [ref=f1e70]: middle name
                - definition [ref=f1e71]: Not set
              - generic [ref=f1e72]:
                - term [ref=f1e73]: preferred name
                - definition [ref=f1e74]: Not set
              - generic [ref=f1e75]:
                - term [ref=f1e76]: email
                - definition [ref=f1e77]: ada@example.test
              - generic [ref=f1e78]:
                - term [ref=f1e79]: personal email
                - definition [ref=f1e80]: Not set
              - generic [ref=f1e81]:
                - term [ref=f1e82]: phone
                - definition [ref=f1e83]: Not set
              - generic [ref=f1e84]:
                - term [ref=f1e85]: alternate phone
                - definition [ref=f1e86]: Not set
              - generic [ref=f1e87]:
                - term [ref=f1e88]: role
                - definition [ref=f1e89]: Engineer
              - generic [ref=f1e90]:
                - term [ref=f1e91]: department
                - definition [ref=f1e92]: Engineering
              - generic [ref=f1e93]:
                - term [ref=f1e94]: nationality
                - definition [ref=f1e95]: Not set
              - generic [ref=f1e96]:
                - term [ref=f1e97]: contractor type
                - definition [ref=f1e98]: Not set
              - generic [ref=f1e99]:
                - term [ref=f1e100]: employee code
                - definition [ref=f1e101]: EMP-7
              - generic [ref=f1e102]:
                - term [ref=f1e103]: work location
                - definition [ref=f1e104]: Not set
              - generic [ref=f1e105]:
                - term [ref=f1e106]: address
                - definition [ref=f1e107]: Not set
              - generic [ref=f1e108]:
                - term [ref=f1e109]: termination reason
                - definition [ref=f1e110]: Not set
          - generic [ref=f1e111]:
            - heading "Employment and identity" [level=2] [ref=f1e113]
            - generic [ref=f1e114]:
              - generic [ref=f1e115]:
                - term [ref=f1e116]: Status
                - definition [ref=f1e117]:
                  - generic [ref=f1e118]: Active
              - generic [ref=f1e122]:
                - term [ref=f1e123]: Worker type
                - definition [ref=f1e124]: employee
              - generic [ref=f1e125]:
                - term [ref=f1e126]: Employment type
                - definition [ref=f1e127]: FULL_TIME
              - generic [ref=f1e128]:
                - term [ref=f1e129]: Manager
                - definition [ref=f1e130]: None
              - generic [ref=f1e131]:
                - term [ref=f1e132]: Salary / base rate
                - definition [ref=f1e133]: Hidden
              - generic [ref=f1e134]:
                - term [ref=f1e135]: national id
                - definition [ref=f1e136]: Hidden
              - generic [ref=f1e137]:
                - term [ref=f1e138]: passport number
                - definition [ref=f1e139]: Hidden
              - generic [ref=f1e140]:
                - term [ref=f1e141]: joining date
                - definition [ref=f1e142]:
                  - time [ref=f1e143]: Jan 1, 2026
              - generic [ref=f1e144]:
                - term [ref=f1e145]: probation end date
                - definition [ref=f1e146]: Not set
              - generic [ref=f1e147]:
                - term [ref=f1e148]: notice start date
                - definition [ref=f1e149]: Not set
              - generic [ref=f1e150]:
                - term [ref=f1e151]: leaving date
                - definition [ref=f1e152]: Not set
              - generic [ref=f1e153]:
                - term [ref=f1e154]: date of birth
                - definition [ref=f1e155]: Hidden
              - generic [ref=f1e156]:
                - term [ref=f1e157]: passport expiry
                - definition [ref=f1e158]: Not set
            - button "Reveal personal details" [ref=f1e159] [cursor=pointer]
          - generic [ref=f1e161]:
            - heading "Emergency contacts and payout" [level=2] [ref=f1e163]
            - generic [ref=f1e164]:
              - generic [ref=f1e165]:
                - term [ref=f1e166]: emergency contact name
                - definition [ref=f1e167]: Not set
              - generic [ref=f1e168]:
                - term [ref=f1e169]: emergency contact phone
                - definition [ref=f1e170]: Not set
              - generic [ref=f1e171]:
                - term [ref=f1e172]: emergency contact relation
                - definition [ref=f1e173]: Not set
              - generic [ref=f1e174]:
                - term [ref=f1e175]: bank name
                - definition [ref=f1e176]: Bank
              - generic [ref=f1e177]:
                - term [ref=f1e178]: account number
                - definition [ref=f1e179]: Not set
              - generic [ref=f1e180]:
                - term [ref=f1e181]: ifsc code
                - definition [ref=f1e182]: Not set
              - generic [ref=f1e183]:
                - term [ref=f1e184]: upi id
                - definition [ref=f1e185]: Not set
```

# Test source

```ts
  132 |         amount_minor: 1234,
  133 |         percentage: 7,
  134 |         frequency: "ONE_TIME",
  135 |         is_taxable: false,
  136 |         meta_json: { keep: 2 },
  137 |       },
  138 |     ],
  139 |   });
  140 |   await page.getByRole("button", { name: "Add revision", exact: true }).click();
  141 |   await page.getByLabel("Effective from", { exact: true }).fill("2026-01-01");
  142 |   await expect(
  143 |     page.getByText(
  144 |       "Saving will replace the existing revision with the same start date.",
  145 |       { exact: true },
  146 |     ),
  147 |   ).toBeVisible();
  148 |   await page
  149 |     .getByRole("dialog")
  150 |     .getByRole("button", { name: "Cancel", exact: true })
  151 |     .click();
  152 |   await page.getByRole("button", { name: "Terminate", exact: true }).click();
  153 |   await page.getByLabel(/^Leaving date/).fill("2026-10-15");
  154 |   await page
  155 |     .getByLabel("Termination reason", { exact: true })
  156 |     .fill("Contract end");
  157 |   await page
  158 |     .getByRole("button", { name: "Confirm termination", exact: true })
  159 |     .click();
  160 |   await expect(
  161 |     page.getByRole("button", { name: "Restore", exact: true }),
  162 |   ).toBeVisible();
  163 |   await page.getByRole("button", { name: "Restore", exact: true }).click();
  164 |   await page
  165 |     .getByRole("button", { name: "Confirm restore", exact: true })
  166 |     .click();
  167 |   await expect(
  168 |     page.getByRole("button", { name: "Terminate", exact: true }),
  169 |   ).toBeVisible();
  170 |   await page
  171 |     .getByRole("button", { name: "Documents & compliance", exact: true })
  172 |     .click();
  173 |   await page
  174 |     .getByLabel("Upload employee file")
  175 |     .setInputFiles({
  176 |       name: "proof.pdf",
  177 |       mimeType: "application/pdf",
  178 |       buffer: Buffer.from("%PDF-1.4 fixture"),
  179 |     });
  180 |   await expect(page.getByText(/proof.pdf uploaded/)).toBeVisible();
  181 |   await expect(
  182 |     page.getByRole("table", { name: "Employee documents" }),
  183 |   ).toContainText("proof.pdf");
  184 |   await page
  185 |     .getByRole("button", { name: "Download proof.pdf", exact: true })
  186 |     .last()
  187 |     .click();
  188 |   await expect(page.getByRole("dialog", { name: "File ready" })).toBeVisible();
  189 |   const download = page.waitForEvent("download");
  190 |   await page.getByRole("link", { name: "Save proof.pdf", exact: true }).click();
  191 |   expect((await download).suggestedFilename()).toBe("proof.pdf");
  192 |   await page.getByRole("button", { name: "Close file", exact: true }).click();
  193 |   await page.getByRole("button", { name: "Add document", exact: true }).click();
  194 |   await page.getByLabel("Title", { exact: true }).fill("Passport metadata");
  195 |   await page.getByLabel("Document number", { exact: true }).fill("AA1234");
  196 |   await page.getByLabel("Expiry date", { exact: true }).fill("2027-10-15");
  197 |   await page
  198 |     .getByRole("button", { name: "Register document", exact: true })
  199 |     .click();
  200 |   await expect(page.getByRole("dialog")).toHaveCount(0);
  201 |   await expect(
  202 |     page.getByRole("table", { name: "Employee documents" }),
  203 |   ).toContainText("•••• 1234");
  204 |   expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  205 |   expect(
  206 |     await page.evaluate(
  207 |       () => document.documentElement.scrollWidth <= innerWidth,
  208 |     ),
  209 |   ).toBe(true);
  210 |   await mkdir(artifacts, { recursive: true });
  211 |   await page.screenshot({
  212 |     path: `${artifacts}/files-${info.project.name}.png`,
  213 |     fullPage: true,
  214 |   });
  215 |   await writeFile(
  216 |     `${artifacts}/requests-${info.project.name}.json`,
  217 |     JSON.stringify(await state(request), null, 2),
  218 |   );
  219 |   expect(errors).toEqual([]);
  220 | });
  221 | test("viewer controls and absent employee module suppress privileged workflows", async ({
  222 |   page,
  223 |   request,
  224 | }) => {
  225 |   await login(page, request, "viewer");
  226 |   for (const name of [
  227 |     "Edit employee",
  228 |     "Reveal personal details",
  229 |     "Compensation",
  230 |     "Terminate",
  231 |   ])
> 232 |     await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      |                                                                   ^ Error: expect(locator).toHaveCount(expected) failed
  233 |       0,
  234 |     );
  235 |   await page
  236 |     .getByRole("button", { name: "Documents & compliance", exact: true })
  237 |     .click();
  238 |   await expect(page.getByLabel("Upload employee file")).toHaveCount(0);
  239 |   await expect(
  240 |     page.getByRole("button", { name: "Add document", exact: true }),
  241 |   ).toHaveCount(0);
  242 |   await request.post("http://127.0.0.1:4184/testing/reset", {
  243 |     data: { noModule: true },
  244 |   });
  245 |   await page.reload();
  246 |   await expect(
  247 |     page.getByRole("heading", { name: "Ada Worker", exact: true }),
  248 |   ).toHaveCount(0);
  249 |   expect(
  250 |     (await state(request)).requests.filter((r: { path: string }) =>
  251 |       r.path.includes("/employees"),
  252 |     ),
  253 |   ).toHaveLength(0);
  254 | });
  255 | 
```