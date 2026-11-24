import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdir, writeFile } from "node:fs/promises";
const artifacts =
  "../.superpowers/sdd/2026-10-10-solohq-react-migration/artifacts/task7";
async function login(
  page: Page,
  request: APIRequestContext,
  role = "owner",
  settings: Record<string, unknown> = {},
) {
  await request.post("http://127.0.0.1:4184/testing/reset", { data: settings });
  await page.goto("/login");
  await page.getByLabel("Email or username").fill(role);
  await page.getByLabel(/^Password/).fill("password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Open Alpha", exact: true }).click();
  await page.goto("/org/21/employees/7");
  await expect(
    page.getByRole("heading", { name: "Ada Worker", exact: true }),
  ).toBeVisible();
  // The signed-in role is shown as a capitalised label inside the account menu.
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(
    page
      .getByRole("menu")
      .getByText(role.charAt(0).toUpperCase() + role.slice(1), { exact: true }),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
// Profile sections are tabs (?tab=); "Documents & Compliance" may carry a count/expiry badge.
const documentsTab = (page: Page) =>
  page.getByRole("tab", { name: /^Documents & Compliance/ });
// Lifecycle actions (terminate, restore, delete) live in the profile header's Actions menu.
async function lifecycle(page: Page, item: string) {
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
const breadcrumbEmployees = (page: Page) =>
  page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Employees", exact: true });
// The personal-details reveal button reads "Reveal personal details" on the profile and
// "Reveal sensitive details" inside the edit dialog.
const revealPii = /^Reveal (?:personal|sensitive) details$/;
const state = async (request: APIRequestContext) =>
  (await request.get("http://127.0.0.1:4184/testing/state")).json();
test("member hidden edit, assignments and quick create keep exact payload and saved receipt", async ({
  page,
  request,
}, info) => {
  await login(page, request, "member", { failList: true });
  await page
    .getByRole("button", { name: "Edit employee", exact: true })
    .click();
  await page.getByLabel("Phone", { exact: true }).fill("555");
  await page
    .getByRole("button", { name: "Save employee", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const edit = (await state(request)).writes[0].body;
  expect(edit.phone).toBe("555");
  for (const field of [
    "salary",
    "national_id",
    "passport_number",
    "date_of_birth",
  ])
    expect(edit).not.toHaveProperty(field);
  expect(edit.meta_json).toMatchObject({
    unknown: { keep: 1 },
    bank_name: "Bank",
  });
  await page
    .getByRole("tab", { name: "Employment & History", exact: true })
    .click();
  await expect(
    page.getByRole("table", { name: "Assignment history" }),
  ).toContainText("Engineer");
  await breadcrumbEmployees(page).click();
  await page.getByRole("button", { name: "Add employee", exact: true }).click();
  await page.getByLabel(/^Full name/).fill("New worker");
  await page.getByRole("button", { name: "Add staff", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "New worker", exact: true }),
  ).toBeVisible();
  const creates = (await state(request)).writes.filter(
    (w: { method: string; path: string }) =>
      w.method === "POST" && w.path.endsWith("/employees"),
  );
  expect(creates).toHaveLength(1);
  expect(creates[0].body).not.toHaveProperty("salary");
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({
    path: `${artifacts}/profile-${info.project.name}.png`,
    fullPage: true,
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("owner audited reveal, compensation preservation, lifecycle and authenticated files", async ({
  page,
  request,
}, info) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page, request);
  await page.getByRole("button", { name: revealPii }).click();
  await expect(page.getByText("BROWSER-SECRET", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage })),
  ).not.toContain("BROWSER-SECRET");
  await page
    .getByRole("button", { name: "Hide personal details", exact: true })
    .click();
  await expect(page.getByText("BROWSER-SECRET", { exact: true })).toHaveCount(
    0,
  );
  await page
    .getByRole("tab", { name: "Compensation & Pay", exact: true })
    .click();
  // The row's inline Edit is named after the revision ("Edit <pay type> revision from <date>").
  await page.getByRole("button", { name: /^Edit .* revision from / }).click();
  await page.getByLabel("Revision notes", { exact: true }).fill("Appraisal");
  await page
    .getByRole("button", { name: "Save revision", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const payload = (await state(request)).writes[0].body;
  expect(payload).toMatchObject({
    rate_minor: 12501,
    overtime_rate_minor: 999,
    pay_group_id: 4,
    effective_from: "2026-01-01",
    effective_to: "2026-12-31",
    meta_json: { unknown: 9, lop_divisor: "26" },
    components: [
      {
        name: "Travel",
        component_type: "BENEFIT",
        amount_minor: 1234,
        percentage: 7,
        frequency: "ONE_TIME",
        is_taxable: false,
        meta_json: { keep: 2 },
      },
    ],
  });
  await page.getByRole("button", { name: "Add revision", exact: true }).click();
  await page.getByLabel("Effective from", { exact: true }).fill("2026-01-01");
  await expect(
    page.getByText(
      "Saving will replace the existing revision with the same start date.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  // The touched form asks "Discard changes?" before closing; confirm so the dialog really closes.
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await lifecycle(page, "Terminate employment");
  await page.getByLabel(/^Leaving date/).fill("2026-10-15");
  await page
    .getByLabel("Termination reason", { exact: true })
    .fill("Contract end");
  await page
    .getByRole("button", { name: "Confirm termination", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // After termination the menu offers Restore instead of Terminate employment.
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Restore", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Terminate employment", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm restore", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Terminate employment", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await documentsTab(page).click();
  await page
    .getByLabel("Choose file for Upload employee verification file")
    .setInputFiles({
      name: "proof.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4 fixture"),
    });
  await expect(page.getByText(/proof.pdf uploaded/)).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Employee documents" }),
  ).toContainText("proof.pdf");
  await page
    .getByRole("button", { name: "Download proof.pdf", exact: true })
    .last()
    .click();
  await expect(page.getByRole("dialog", { name: "File ready" })).toBeVisible();
  const blobUrl = await page
    .getByRole("link", { name: "Save proof.pdf", exact: true })
    .getAttribute("href");
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Save proof.pdf", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("proof.pdf");
  await page.getByRole("button", { name: "Close file", exact: true }).click();
  expect(
    await page.evaluate(async (href) => {
      try {
        await fetch(href!);
        return false;
      } catch {
        return true;
      }
    }, blobUrl),
  ).toBe(true);
  await page.getByRole("button", { name: "Add document", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Passport metadata");
  await page.getByLabel("Document number", { exact: true }).fill("AA1234");
  await page.getByLabel("Expiry date", { exact: true }).fill("2027-10-15");
  await page
    .getByRole("button", { name: "Register document", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("table", { name: "Employee documents" }),
  ).toContainText("•••• 1234");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({
    path: `${artifacts}/files-${info.project.name}.png`,
    fullPage: true,
  });
  await writeFile(
    `${artifacts}/requests-${info.project.name}.json`,
    JSON.stringify(await state(request), null, 2),
  );
  expect(errors).toEqual([]);
});
test("viewer controls and absent employee module suppress privileged workflows", async ({
  page,
  request,
}) => {
  await login(page, request, "viewer");
  for (const name of [
    "Edit employee",
    // Lifecycle actions (terminate, restore, delete) sit behind this menu.
    "Actions",
  ])
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  await expect(page.getByRole("button", { name: revealPii })).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "Compensation & Pay", exact: true }),
  ).toHaveCount(0);
  await documentsTab(page).click();
  await expect(
    page.getByLabel("Choose file for Upload employee verification file"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add document", exact: true }),
  ).toHaveCount(0);
  await request.post("http://127.0.0.1:4184/testing/reset", {
    data: { noModule: true },
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Page unavailable", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Ada Worker", exact: true }),
  ).toHaveCount(0);
  expect(
    (await state(request)).requests.filter((r: { path: string }) =>
      r.path.includes("/employees"),
    ),
  ).toHaveLength(0);
});
for (const [zone, instant, expected] of [
  ["Asia/Kolkata", "2026-10-14T19:00:00Z", "2026-10-15"],
  ["America/Los_Angeles", "2026-10-15T02:00:00Z", "2026-10-14"],
] as const) {
  test.describe(zone, () => {
    test.use({ timezoneId: zone });
    test("local calendar defaults match quick/full add, termination, revision and as-of date", async ({
      page,
      request,
    }) => {
      await page.clock.install({ time: new Date(instant) });
      await login(page, request);
      await lifecycle(page, "Terminate employment");
      await expect(page.getByLabel(/^Leaving date/)).toHaveValue(expected);
      await page.keyboard.press("Escape");
      await page
        .getByRole("tab", { name: "Compensation & Pay", exact: true })
        .click();
      await expect(page.getByLabel("Agreement as of")).toHaveValue(expected);
      await page
        .getByRole("button", { name: "Add revision", exact: true })
        .click();
      await expect(
        page.getByLabel("Effective from", { exact: true }),
      ).toHaveValue(expected);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await breadcrumbEmployees(page).click();
      await page
        .getByRole("button", { name: "Add employee", exact: true })
        .click();
      await expect(
        page.getByLabel("Joining date", { exact: true }),
      ).toHaveValue(expected);
      await page
        .getByRole("button", { name: "Open detailed form", exact: true })
        .click();
      await page.getByRole("tab", { name: "Employment", exact: true }).click();
      await expect(
        page.getByLabel("Joining date", { exact: true }),
      ).toHaveValue(expected);
    });
  });
}
test("fix round 1 repeated PII reveal resets fresh fields and hide-save omits them", async ({
  page,
  request,
}) => {
  await login(page, request, "owner", { repeatPii: true });
  await page
    .getByRole("button", { name: "Edit employee", exact: true })
    .click();
  await page.getByLabel("Phone", { exact: true }).fill("555");
  await page.getByRole("button", { name: revealPii }).click();
  await expect(page.getByLabel("Revealed salary", { exact: true })).toHaveValue(
    "12.501",
  );
  for (const [label, value] of [
    ["Revealed salary", "999"],
    ["Revealed National ID", "DISCARDED-ID"],
    ["Revealed Passport number", "DISCARDED-PASSPORT"],
    ["Revealed Date of birth", "1979-01-01"],
  ])
    await page.getByLabel(label!, { exact: true }).fill(value!);
  await page
    .getByRole("button", { name: "Hide personal details", exact: true })
    .click();
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue("555");
  await page.getByRole("button", { name: revealPii }).click();
  for (const [label, value] of [
    ["Revealed salary", "44.123"],
    ["Revealed National ID", "FRESH-ID-2"],
    ["Revealed Passport number", "FRESH-PASSPORT-2"],
    ["Revealed Date of birth", "1981-02-03"],
  ])
    await expect(page.getByLabel(label!, { exact: true })).toHaveValue(value!);
  await page
    .getByRole("button", { name: "Save employee", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await state(request)).writes[0].body).toMatchObject({
    phone: "555",
    salary: 44.123,
    national_id: "FRESH-ID-2",
    passport_number: "FRESH-PASSPORT-2",
    date_of_birth: "1981-02-03",
  });
  await page
    .getByRole("button", { name: "Edit employee", exact: true })
    .click();
  await page.getByLabel("Phone", { exact: true }).fill("777");
  await page.getByRole("button", { name: revealPii }).click();
  await expect(page.getByLabel("Revealed salary", { exact: true })).toHaveValue(
    "44.123",
  );
  for (const [label, value] of [
    ["Revealed salary", "999"],
    ["Revealed National ID", "DISCARDED-ID"],
    ["Revealed Passport number", "DISCARDED-PASSPORT"],
    ["Revealed Date of birth", "1979-01-01"],
  ])
    await page.getByLabel(label!, { exact: true }).fill(value!);
  await page
    .getByRole("button", { name: "Hide personal details", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Save employee", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const hidden = (await state(request)).writes[1].body;
  expect(hidden.phone).toBe("777");
  for (const key of [
    "salary",
    "national_id",
    "passport_number",
    "date_of_birth",
  ])
    expect(hidden).not.toHaveProperty(key);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage })),
  ).not.toContain("FRESH-ID");
});
test("fix round 1 late committed delete leaves the replacement employee route current", async ({
  page,
  request,
}) => {
  await login(page, request, "owner", { delayDelete: true, aReportsToB: true });
  await page.goto("/org/21/employees/8");
  await page.getByRole("link", { name: "Ada Worker", exact: true }).click();
  await expect(page).toHaveURL(/\/employees\/7$/);
  await lifecycle(page, "Delete");
  const deletedResponse = page.waitForResponse(
    (r) =>
      r.request().method() === "DELETE" && r.url().endsWith("/employees/7"),
  );
  await page
    .getByRole("button", { name: "Confirm delete", exact: true })
    .click();
  await expect
    .poll(async () => (await state(request)).deletePending)
    .toBe(true);
  const backRead = page.waitForResponse(
    (r) => r.request().method() === "GET" && r.url().endsWith("/employees/8"),
  );
  await page.goBack();
  await backRead;
  await expect(
    page.getByRole("heading", { name: "Bea Worker", exact: true }),
  ).toBeVisible();
  const refreshedB = page.waitForResponse(
    (r) => r.request().method() === "GET" && r.url().endsWith("/employees/8"),
  );
  await request.post("http://127.0.0.1:4184/testing/release-delete");
  expect((await deletedResponse).status()).toBe(204);
  await refreshedB;
  await expect
    .poll(async () => (await state(request)).deleteCompleted)
    .toBe(true);
  await expect(page).toHaveURL(/\/employees\/8$/);
  await expect(
    page.getByRole("heading", { name: "Bea Worker", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});
