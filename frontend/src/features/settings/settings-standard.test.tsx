import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, delay } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import type { Role } from "../../api/contracts";
import { optionLabels } from "../../test/select";

// Design-standard behaviour of the settings screens: role-aware navigation, section search,
// embedded taxes table, visible disabled reasons and server errors inside confirmation dialogs.
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() =>
  server.use(
    http.get(`${base}/organizations/:id/tax-rates`, () =>
      HttpResponse.json([]),
    ),
  ),
);
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const linkNames = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole("link")
    .map((link) => link.textContent);

test.each<[Role, string[]]>([
  [
    "owner",
    [
      "Organization Profile",
      "Branding & Assets",
      "General Preferences",
      "Email & SMTP",
      "Email Templates",
      "Outlets & Staff",
      "Counter Payment Modes",
      "Taxes & VAT",
      "Apps & Features",
      "Accounting & Tally",
      "My Sessions & Security",
      "Security & Access",
      "Compliance Centre",
      "Integrations & API",
      "Cleanup",
      "Data & Export",
    ],
  ],
  [
    "admin",
    [
      "Organization Profile",
      "Branding & Assets",
      "General Preferences",
      "Email & SMTP",
      "Email Templates",
      "Outlets & Staff",
      "Counter Payment Modes",
      "Taxes & VAT",
      "Apps & Features",
      "Accounting & Tally",
      "My Sessions & Security",
      "Security & Access",
      "Compliance Centre",
      "Integrations & API",
      "Data & Export",
    ],
  ],
  [
    "member",
    [
      "Organization Profile",
      "Branding & Assets",
      "General Preferences",
      "Outlets & Staff",
      "Counter Payment Modes",
      "Taxes & VAT",
      "Apps & Features",
      "My Sessions & Security",
    ],
  ],
  [
    "viewer",
    [
      "Organization Profile",
      "Branding & Assets",
      "General Preferences",
      "Outlets & Staff",
      "Counter Payment Modes",
      "Taxes & VAT",
      "Apps & Features",
      "My Sessions & Security",
    ],
  ],
])(
  "%s sees only the settings sections the role can use, in nav and mobile selector",
  async (role, expected) => {
    const { user } = await coreSetup(
      "/org/21/settings/profile",
      role,
      ["clients", "projects", "invoices", "quotes", "sales"],
    );
    const nav = await screen.findByRole("navigation", {
      name: "Settings sections",
    });
    expect(linkNames(nav)).toEqual(expected);
    const selector = screen.getByRole("combobox", {
      name: "Settings section",
    });
    expect(await optionLabels(user, selector)).toEqual(expected);
  },
);

test("organization without retail modules does not see Outlets & Staff in settings navigation", async () => {
  await coreSetup("/org/21/settings/profile", "owner", [
    "clients",
    "projects",
    "invoices",
    "quotes",
  ]);
  const nav = await screen.findByRole("navigation", {
    name: "Settings sections",
  });
  expect(linkNames(nav)).not.toContain("Outlets & Staff");
});

test("navigating directly to a section whose module is disabled shows module disabled empty state", async () => {
  await coreSetup("/org/21/settings/outlets", "owner", [
    "clients",
    "projects",
    "invoices",
    "quotes",
  ]);
  expect(
    await screen.findByRole("heading", {
      name: "This module is not enabled",
      level: 2,
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Go to Apps & Features" }),
  ).toHaveAttribute("href", "/org/21/settings/modules");
});

test("section search appears from six sections, filters by name and reports no match", async () => {
  const { user } = await coreSetup(
    "/org/21/settings/profile",
    "owner",
    ["clients", "projects", "invoices", "quotes", "sales"],
  );
  const nav = await screen.findByRole("navigation", {
    name: "Settings sections",
  });
  const search = screen.getByRole("searchbox", {
    name: "Search settings sections",
  });
  await user.type(search, "tax");
  expect(linkNames(nav)).toEqual(["Taxes & VAT"]);
  // Groups with no match disappear with their labels.
  expect(within(nav).queryByText("Business")).toBeNull();
  await user.clear(search);
  expect(within(nav).getAllByRole("link")).toHaveLength(16);
  await user.type(search, "zzz");
  expect(within(nav).queryAllByRole("link")).toHaveLength(0);
  expect(await screen.findByText(/No sections match/)).toBeVisible();
});

test("section search is hidden when the role has fewer than six sections", async () => {
  await coreSetup("/org/21/settings/profile", "viewer");
  await screen.findByRole("navigation", { name: "Settings sections" });
  expect(
    screen.queryByRole("searchbox", { name: "Search settings sections" }),
  ).toBeNull();
});

test("a denied deep link shows a friendly state, makes no section requests and links back", async () => {
  // onUnhandledFrame: "error" fails the test if the denied section fetched its events.
  await coreSetup("/org/21/settings/security", "viewer");
  expect(
    await screen.findByRole("heading", {
      name: "You do not have access to this section",
    }),
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Back to Organization Profile" }),
  ).toHaveAttribute("href", "/org/21/settings/profile");
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  expect(within(nav).queryByRole("link", { name: "Security & Access" })).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
});

test("legacy section aliases still resolve to their section", async () => {
  await coreSetup("/org/21/settings/data_export");
  expect(
    await screen.findByRole("heading", { name: "Data & Export", level: 1 }),
  ).toBeVisible();
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  expect(
    within(nav).getByRole("link", { name: "Data & Export" }),
  ).toHaveAttribute("aria-current", "page");
});

test("the taxes table is the embedded variant: no table search or page-size control", async () => {
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () =>
      HttpResponse.json([
        { id: 3, name: "VAT", percent: 5, is_default: true },
        { id: 4, name: "Zero", percent: 0, is_default: false },
      ]),
    ),
  );
  await coreSetup("/org/21/settings/taxes");
  const table = await screen.findByRole("table", { name: "Tax rates" });
  expect(within(table).getByText("Default Rate")).toBeVisible();
  // (The section-search box in the nav is separate from the table's own "Search Tax rates".)
  expect(
    screen.queryByRole("searchbox", { name: "Search Tax rates" }),
  ).toBeNull();
  expect(screen.queryByText("Rows per page")).toBeNull();
});

test("closing a dirty tax dialog asks before discarding the edit", async () => {
  const { user } = await coreSetup("/org/21/settings/taxes");
  await user.click(await screen.findByRole("button", { name: "Add tax rate" }));
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Name/), "Draft");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  const discard = await screen.findByRole("alertdialog", {
    name: "Discard changes?",
  });
  await user.click(
    within(discard).getByRole("button", { name: "Keep editing" }),
  );
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(
    within(screen.getByRole("dialog")).getByLabelText(/^Name/),
  ).toHaveValue("Draft");
});

test("a UAE profile explains why Save is unavailable while tax settings load", async () => {
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, async () => {
      await delay("infinite");
      return HttpResponse.json([]);
    }),
  );
  await coreSetup("/org/21/settings/profile", "owner", undefined, {
    ...coreOrg,
    meta_json: { ...coreOrg.meta_json, country: "AE" },
  });
  const name = await screen.findByLabelText(/^Legal company name/);
  fireEvent.change(name, { target: { value: "Gulf Works LLC" } });
  const save = screen.getByRole("button", { name: "Save changes" });
  expect(save).toBeDisabled();
  expect(
    await screen.findByText(/Save is unavailable while tax settings load/),
  ).toBeVisible();
  expect(save).toHaveAccessibleDescription(
    /Save is unavailable while tax settings load/,
  );
});

test("a failed profile submit summarises the problems with a jump link", async () => {
  const { user } = await coreSetup(
    "/org/21/settings/profile",
    "owner",
    undefined,
    { ...coreOrg, founded_year: "bad-year" },
  );
  const name = await screen.findByLabelText(/^Legal company name/);
  fireEvent.change(name, { target: { value: "Summary LLC" } });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText(/There is 1 problem to fix/)).toBeVisible();
  expect(screen.getByRole("link", { name: /Founded year/ })).toBeVisible();
});

test("offboarding shows the server failure inside the confirmation dialog and stays open", async () => {
  const { user } = await coreSetup("/org/21/settings/data");
  server.use(
    http.delete(`${base}/organizations/21`, () =>
      HttpResponse.json({ detail: "Offboarding is locked" }, { status: 409 }),
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: "Delete organization" }),
  );
  const dialog = await screen.findByRole("alertdialog");
  await user.type(
    within(dialog).getByLabelText('Type "alpha" to confirm'),
    "alpha",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm offboarding" }),
  );
  await waitFor(() =>
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      /conflicts with the current record/,
    ),
  );
  expect(screen.getByRole("alertdialog")).toBeVisible();
});

test("audit and API key timestamps render through DateText", async () => {
  server.use(
    http.get(`${base}/organizations/21/events`, () =>
      HttpResponse.json([
        {
          id: 1,
          event_type: "auth.login_success",
          actor_name: "One",
          created_at: "2026-10-10T12:00:00Z",
        },
      ]),
    ),
  );
  await coreSetup("/org/21/settings/security");
  const table = await screen.findByRole("table", { name: "Audit events" });
  const time = within(table).getByText(/2026/);
  expect(time.tagName).toBe("TIME");
  expect(time).toHaveAttribute("datetime", "2026-10-10T12:00:00Z");
});

test("unified internal settings search finds sub-card fields and jumps directly to the section anchor", async () => {
  const { user } = await coreSetup("/org/21/settings/profile", "owner");
  const internalSearch = await screen.findByRole("searchbox", {
    name: "Find any setting",
  });
  await user.type(internalSearch, "bank details");

  const matchLink = await screen.findByRole("link", {
    name: /Settlement bank account/i,
  });
  expect(matchLink).toHaveAttribute(
    "href",
    "/org/21/settings/general?focus=general-bank",
  );

  await user.click(matchLink);
  expect(
    await screen.findByRole("heading", { name: "Settlement account" }),
  ).toBeVisible();
});
