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
        - link "Team & Accounts" [ref=f1e24] [cursor=pointer]:
          - /url: /org/21/team
      - generic [ref=f1e31]:
        - paragraph [ref=f1e32]: Browser User
        - paragraph [ref=f1e33]: owner
        - link "All organizations" [ref=f1e34] [cursor=pointer]:
          - /url: /organizations
    - generic [ref=f1e35]:
      - banner [ref=f1e36]:
        - generic [ref=f1e39]:
          - generic [ref=f1e40]: Organization
          - combobox "Organization" [ref=f1e41]:
            - option "Alpha" [selected]
            - option "Beta"
        - generic [ref=f1e42]:
          - button "Sign out" [ref=f1e43] [cursor=pointer]
          - generic [ref=f1e45]:
            - generic [ref=f1e46]: Theme
            - combobox "Theme" [ref=f1e47]:
              - option "System theme" [selected]
              - option "Light theme"
              - option "Dark theme"
      - main [ref=f1e48]:
        - generic [ref=f1e49]:
          - generic [ref=f1e50]:
            - generic [ref=f1e51]:
              - navigation "Breadcrumb" [ref=f1e52]:
                - link "Employees" [ref=f1e53] [cursor=pointer]:
                  - /url: /org/21/employees
              - heading "Ada Worker" [level=1] [ref=f1e54]
              - paragraph [ref=f1e55]: EMP-7 · Engineer · Engineering
            - generic [ref=f1e57]:
              - button "Edit employee" [ref=f1e58] [cursor=pointer]
              - button "Terminate" [ref=f1e60] [cursor=pointer]
              - button "Archive" [ref=f1e62] [cursor=pointer]
              - button "Delete" [ref=f1e64] [cursor=pointer]
          - generic [ref=f1e66]: Active
          - group "Employee profile sections" [ref=f1e70]:
            - button "Overview" [ref=f1e71] [cursor=pointer]
            - button "Employment & history" [ref=f1e73] [cursor=pointer]
            - button "Compensation" [ref=f1e75] [cursor=pointer]
            - button "Documents & compliance" [ref=f1e77] [cursor=pointer]
          - generic [ref=f1e81]:
            - generic [ref=f1e82]:
              - heading "Personal and contact" [level=2] [ref=f1e84]
              - generic [ref=f1e85]:
                - generic [ref=f1e86]:
                  - term [ref=f1e87]: name
                  - definition [ref=f1e88]: Ada Worker
                - generic [ref=f1e89]:
                  - term [ref=f1e90]: first name
                  - definition [ref=f1e91]: Ada
                - generic [ref=f1e92]:
                  - term [ref=f1e93]: last name
                  - definition [ref=f1e94]: Worker
                - generic [ref=f1e95]:
                  - term [ref=f1e96]: middle name
                  - definition [ref=f1e97]: Not set
                - generic [ref=f1e98]:
                  - term [ref=f1e99]: preferred name
                  - definition [ref=f1e100]: Not set
                - generic [ref=f1e101]:
                  - term [ref=f1e102]: email
                  - definition [ref=f1e103]: ada@example.test
                - generic [ref=f1e104]:
                  - term [ref=f1e105]: personal email
                  - definition [ref=f1e106]: Not set
                - generic [ref=f1e107]:
                  - term [ref=f1e108]: phone
                  - definition [ref=f1e109]: Not set
                - generic [ref=f1e110]:
                  - term [ref=f1e111]: alternate phone
                  - definition [ref=f1e112]: Not set
                - generic [ref=f1e113]:
                  - term [ref=f1e114]: role
                  - definition [ref=f1e115]: Engineer
                - generic [ref=f1e116]:
                  - term [ref=f1e117]: department
                  - definition [ref=f1e118]: Engineering
                - generic [ref=f1e119]:
                  - term [ref=f1e120]: nationality
                  - definition [ref=f1e121]: Not set
                - generic [ref=f1e122]:
                  - term [ref=f1e123]: contractor type
                  - definition [ref=f1e124]: Not set
                - generic [ref=f1e125]:
                  - term [ref=f1e126]: employee code
                  - definition [ref=f1e127]: EMP-7
                - generic [ref=f1e128]:
                  - term [ref=f1e129]: work location
                  - definition [ref=f1e130]: Not set
                - generic [ref=f1e131]:
                  - term [ref=f1e132]: address
                  - definition [ref=f1e133]: Not set
                - generic [ref=f1e134]:
                  - term [ref=f1e135]: termination reason
                  - definition [ref=f1e136]: Not set
            - generic [ref=f1e137]:
              - heading "Employment and identity" [level=2] [ref=f1e139]
              - generic [ref=f1e140]:
                - generic [ref=f1e141]:
                  - term [ref=f1e142]: Status
                  - definition [ref=f1e143]:
                    - generic [ref=f1e144]: Active
                - generic [ref=f1e148]:
                  - term [ref=f1e149]: Worker type
                  - definition [ref=f1e150]: employee
                - generic [ref=f1e151]:
                  - term [ref=f1e152]: Employment type
                  - definition [ref=f1e153]: FULL_TIME
                - generic [ref=f1e154]:
                  - term [ref=f1e155]: Manager
                  - definition [ref=f1e156]: None
                - generic [ref=f1e157]:
                  - term [ref=f1e158]: Salary / base rate
                  - definition [ref=f1e159]: Hidden
                - generic [ref=f1e160]:
                  - term [ref=f1e161]: national id
                  - definition [ref=f1e162]: Hidden
                - generic [ref=f1e163]:
                  - term [ref=f1e164]: passport number
                  - definition [ref=f1e165]: Hidden
                - generic [ref=f1e166]:
                  - term [ref=f1e167]: joining date
                  - definition [ref=f1e168]:
                    - time [ref=f1e169]: Jan 1, 2026
                - generic [ref=f1e170]:
                  - term [ref=f1e171]: probation end date
                  - definition [ref=f1e172]: Not set
                - generic [ref=f1e173]:
                  - term [ref=f1e174]: notice start date
                  - definition [ref=f1e175]: Not set
                - generic [ref=f1e176]:
                  - term [ref=f1e177]: leaving date
                  - definition [ref=f1e178]: Not set
                - generic [ref=f1e179]:
                  - term [ref=f1e180]: date of birth
                  - definition [ref=f1e181]: Hidden
                - generic [ref=f1e182]:
                  - term [ref=f1e183]: passport expiry
                  - definition [ref=f1e184]: Not set
              - button "Reveal personal details" [ref=f1e185] [cursor=pointer]
            - generic [ref=f1e187]:
              - heading "Emergency contacts and payout" [level=2] [ref=f1e189]
              - generic [ref=f1e190]:
                - generic [ref=f1e191]:
                  - term [ref=f1e192]: emergency contact name
                  - definition [ref=f1e193]: Not set
                - generic [ref=f1e194]:
                  - term [ref=f1e195]: emergency contact phone
                  - definition [ref=f1e196]: Not set
                - generic [ref=f1e197]:
                  - term [ref=f1e198]: emergency contact relation
                  - definition [ref=f1e199]: Not set
                - generic [ref=f1e200]:
                  - term [ref=f1e201]: bank name
                  - definition [ref=f1e202]: Bank
                - generic [ref=f1e203]:
                  - term [ref=f1e204]: account number
                  - definition [ref=f1e205]: Not set
                - generic [ref=f1e206]:
                  - term [ref=f1e207]: ifsc code
                  - definition [ref=f1e208]: Not set
                - generic [ref=f1e209]:
                  - term [ref=f1e210]: upi id
                  - definition [ref=f1e211]: Not set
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