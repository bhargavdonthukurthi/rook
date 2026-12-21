import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { lettersApi } from "../../api/letters";
import { ApiError } from "../../api/errors";
import { letterSchema } from "./model";
import { letterStarterById } from "../documents/public";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOrganization } from "../../test/org-switcher";
import { chooseOption } from "../../test/select";
// The native browser suite verifies real PDF bytes. This collection-recovery
// test replaces only document/font rendering and the operating-system save boundary.
vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: async () => new Blob(["pdf"], { type: "application/pdf" }),
  saveLocalPdf: async () => {},
}));
vi.mock("../documents/pdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../documents/pdf")>();
  return {
    ...actual,
    createDocumentPdf: async () => new Blob(["pdf"], { type: "application/pdf" }),
  };
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
test("the documents workspace opens with saved documents and clear creation actions", async () => {
  server.use(http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])));
  await coreSetup("/org/21/letters", "owner", ["letters"]);
  expect(await screen.findByRole("heading", { name: "Business Documents" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Documents" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("link", { name: "New document" })).toHaveAttribute("href", "/org/21/letters/compose?template=starter-letter-other");
  expect(screen.getByRole("link", { name: "Templates" })).toHaveAttribute("href", "/org/21/documents/templates?kind=letter");
});
test("conditional forms omit hidden dates and require undertaking worker selection", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );
  const { user } = await coreSetup("/org/21/letters?tab=generator", "member", [
    "letters",
    "employees",
    "projects",
  ]);
  await chooseOption(
    user,
    await screen.findByLabelText("Letter type"),
    "Promotion & Role Change",
  );
  expect(screen.getByLabelText("New role / title")).toBeVisible();
  expect(screen.queryByLabelText("Joining date")).not.toBeInTheDocument();
  await chooseOption(
    user,
    screen.getByLabelText("Letter type"),
    "Undertaking Letter",
  );
  await user.click(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  );
  await screen.findByText("Select at least one worker.");
  expect(
    screen.getByText("Contractor / Client name is required."),
  ).toBeVisible();
});
test("history includes orphan offer metadata and authenticated download/delete permissions", async () => {
  server.use(
    http.get(`${base}/organizations/:org/letters`, () =>
      HttpResponse.json([
        {
          id: 8,
          org_id: 21,
          candidate_name: "Ada",
          letter_type: "offer",
          subject: "Offer of Employment",
          issue_date: "2026-10-16",
          storage_key: "owned-key",
        },
      ]),
    ),
  );
  await coreSetup("/org/21/letters", "viewer", ["letters"]);
  // Viewers land on History (no dead end) with a note, and the Generator tab is unavailable.
  await screen.findByText("Offer of Employment");
  expect(screen.getByRole("tab", { name: "Documents" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByRole("tab", { name: "Letter generator" })).toBeDisabled();
  expect(screen.getByText(/Your role can read letter history/)).toBeVisible();
  // "offer" is not in the letter_type registry yet, so it shows the shared unknown fallback.
  expect(screen.getByText("Offer letter")).toBeVisible();
  expect(
    screen.getByRole("button", { name: /^Download PDF .*letter 8/ }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /Actions for/ }),
  ).not.toBeInTheDocument();
});

test("switching organizations from a dirty letter waits for leave confirmation and retains edits on cancel", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
  );
  const { user, router } = await coreSetup("/org/21/letters?tab=generator", "owner", [
    "letters",
    "employees",
  ]);
  await user.type(
    await screen.findByLabelText(/^Employee name/),
    "Ada Private Draft",
  );
  await chooseOrganization(user, "Beta");
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleName(
    "Leave without saving?",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText("Organization")).toHaveValue("Alpha");
  expect(screen.getByLabelText(/^Employee name/)).toHaveValue(
    "Ada Private Draft",
  );
  await chooseOrganization(user, "Beta");
  await user.click(await screen.findByRole("button", { name: "Leave page" }));
  expect(
    await screen.findByRole("heading", {
      name: "Employees",
    }),
  ).toBeVisible();
  expect(router.state.location.pathname).toBe("/org/22/employees");
  expect(screen.getByLabelText("Organization")).toHaveValue("Beta");
  expect(screen.queryByDisplayValue("Ada Private Draft")).toBeNull();
});

test("uncertain archive remains blocked through history failure and allows a new letter only after explicit fresh persisted review", async () => {
  const rows: Record<string, unknown>[] = [];
  let deny = false;
  let writes = 0;
  server.use(
    http.get(`${base}/organizations/21/employees`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/letters`, () =>
      deny
        ? HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
        : HttpResponse.json(rows),
    ),
  );
  // Multipart transport is covered in api/payroll-letters.test.ts and native Chrome.
  // Replace that external write boundary; retain real recovery, RHF and collection reads.
  vi.spyOn(lettersApi, "archive").mockImplementation(
    async (_api, _context, metadata) => {
      writes++;
      const saved = letterSchema.parse({
        ...metadata,
        id: writes,
        org_id: 21,
        storage_key: "owned-key",
      });
      rows.push(saved);
      if (writes === 1) {
        deny = true;
        throw new ApiError(0);
      }
      return saved;
    },
  );
  const { user } = await coreSetup("/org/21/letters?tab=generator", "owner", [
    "letters",
    "employees",
  ]);
  await user.type(await screen.findByLabelText(/^Employee name/), "Ada First");
  await user.click(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  );
  await screen.findByText(/The archive outcome is uncertain/);
  await user.click(screen.getByRole("tab", { name: "Documents" }));
  // The real server message is shown instead of a fixed string.
  await screen.findByText("Could not load Saved documents");
  expect(screen.getByText(/temporarily unavailable/i)).toBeVisible();
  expect(screen.queryByText("Unable to load letter history.")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Letter generator" }));
  expect(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("tab", { name: "Documents" }));
  deny = false;
  await user.click(
    await screen.findByRole("button", { name: "Refresh letter history" }),
  );
  await screen.findByText("Ada First");
  expect(writes).toBe(1);
  await user.click(screen.getByRole("tab", { name: "Letter generator" }));
  expect(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  ).toBeEnabled();
  await user.type(screen.getByLabelText(/^Employee name/), "Ada Second");
  await user.click(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  );
  await screen.findByText(/Letter 2 archived successfully/);
  expect(writes).toBe(2);
  expect(rows.filter((row) => row.candidate_name === "Ada First")).toHaveLength(
    1,
  );
});

// The History tab is a URL change, so the generator form's shared unsaved-changes guard owns this prompt.
test("dirty generator history transition requires explicit leave and cancel retains unfinished fields", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );
  const { user } = await coreSetup("/org/21/letters?tab=generator", "owner", [
    "letters",
    "employees",
  ]);
  await user.type(await screen.findByLabelText(/^Employee name/), "Draft Ada");
  await user.type(
    screen.getByLabelText("Additional notes (optional)"),
    "Private unfinished details",
  );
  await user.click(screen.getByRole("tab", { name: "Documents" }));
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleName(
    "Leave without saving?",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText(/^Employee name/)).toHaveValue("Draft Ada");
  expect(screen.getByLabelText("Additional notes (optional)")).toHaveValue(
    "Private unfinished details",
  );
  await user.click(await screen.findByRole("tab", { name: "Documents" }));
  await user.click(await screen.findByRole("button", { name: "Leave page" }));
  await screen.findByRole("table", { name: "Saved documents" });
  await user.click(screen.getByRole("tab", { name: "Letter generator" }));
  expect(await screen.findByLabelText(/^Employee name/)).toHaveValue("");
  expect(screen.getByLabelText("Additional notes (optional)")).toHaveValue("");
});

const historyRows = [
  {
    id: 11,
    org_id: 21,
    candidate_name: "Grace",
    letter_type: "promotion",
    subject: "Promotion & Role Change",
    issue_date: "2026-10-16",
    storage_key: "k1",
  },
  {
    id: 12,
    org_id: 21,
    candidate_name: "Linus",
    letter_type: "salaryRevision",
    subject: "Salary Revision",
    issue_date: "2026-10-17",
    storage_key: null,
  },
];
test("history shows registry type labels, not raw keys, and the tab lives in ?tab=", async () => {
  server.use(
    http.get(`${base}/organizations/:org/letters`, () =>
      HttpResponse.json(historyRows),
    ),
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
  );
  const { user, router } = await coreSetup("/org/21/letters?tab=generator", "owner", [
    "letters",
    "employees",
  ]);
  expect(await screen.findByRole("tab", { name: "Letter generator" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await user.click(screen.getByRole("tab", { name: "Documents" }));
  expect(router.state.location.search).toBe("");
  const table = await screen.findByRole("table", { name: "Saved documents" });
  expect(await within(table).findByText("Promotion letter")).toBeVisible();
  expect(within(table).getByText("Salary revision")).toBeVisible();
  expect(within(table).queryByText("salaryRevision")).toBeNull();
  // A letter without a stored PDF has no download action, only the kebab menu.
  expect(
    within(table).getAllByRole("button", { name: /^Download PDF/ }),
  ).toHaveLength(1);
});
test("history opens from the URL and a viewer cannot reach the generator through it", async () => {
  server.use(
    http.get(`${base}/organizations/:org/letters`, () =>
      HttpResponse.json(historyRows),
    ),
  );
  await coreSetup("/org/21/letters?tab=generator", "viewer", ["letters"]);
  await screen.findByText("Grace");
  expect(screen.getByRole("tab", { name: "Documents" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.queryByLabelText(/^Employee name/)).toBeNull();
});
test("archiving a letter shows the server error in the dialog and a toast on success", async () => {
  let fail = true;
  server.use(
    http.get(`${base}/organizations/:org/letters`, () =>
      HttpResponse.json(historyRows),
    ),
    http.post(`${base}/organizations/:org/letters/11/archive`, () =>
      fail
        ? HttpResponse.json({ detail: "Letter is locked." }, { status: 409 })
        : HttpResponse.json({ id: 11, archived: true }),
    ),
  );
  const { user } = await coreSetup("/org/21/letters?tab=history", "owner", [
    "letters",
  ]);
  await user.click(
    await screen.findByRole("button", {
      name: /^Actions for Promotion letter for Grace/,
    }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm archive" }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    /conflicts with the current record/i,
  );
  fail = false;
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm archive" }),
  );
  expect(await screen.findByText("Letter updated.")).toBeVisible();
});
test("preview shows the letter text without archiving, then generates from the preview", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );
  const archive = vi
    .spyOn(lettersApi, "archive")
    .mockImplementation(async (_api, _context, metadata) =>
      letterSchema.parse({
        ...metadata,
        id: 5,
        org_id: 21,
        storage_key: "owned-key",
      }),
    );
  const { user } = await coreSetup("/org/21/letters?tab=generator", "member", [
    "letters",
    "employees",
  ]);
  // Validation still applies: an empty form cannot be previewed.
  await user.click(
    await screen.findByRole("button", { name: "Preview letter" }),
  );
  await screen.findByText("Employee name is required.");
  expect(screen.queryByRole("dialog", { name: "Preview letter" })).toBeNull();
  await user.type(screen.getByLabelText(/^Employee name/), "Ada Preview");
  await user.click(screen.getByRole("button", { name: "Preview letter" }));
  const dialog = await screen.findByRole("dialog", { name: "Preview letter" });
  expect(
    within(dialog).getByText(/Ada Preview was employed with/),
  ).toBeVisible();
  expect(archive).not.toHaveBeenCalled();
  await user.click(
    within(dialog).getByRole("button", { name: "Back to editing" }),
  );
  expect(screen.queryByRole("dialog", { name: "Preview letter" })).toBeNull();
  expect(screen.getByLabelText(/^Employee name/)).toHaveValue("Ada Preview");
  await user.click(screen.getByRole("button", { name: "Preview letter" }));
  await user.click(
    within(
      await screen.findByRole("dialog", { name: "Preview letter" }),
    ).getByRole("button", { name: "Generate and archive PDF" }),
  );
  await screen.findByText(/Letter 5 archived successfully/);
  expect(archive).toHaveBeenCalledTimes(1);
});

test("undertaking letter UI allows customizing designation and worker fields", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([
        {
          id: 42,
          org_id: 21,
          name: "Udai Kiran",
          role: "Electrician",
          nationality: "Indian",
          national_id: "784200095962096",
          passport_expiry: "2028-03-29",
          pii_masked: false,
        },
      ]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );

  const { user } = await coreSetup("/org/21/letters?tab=generator", "member", [
    "letters",
    "employees",
    "projects",
  ]);

  await chooseOption(
    user,
    await screen.findByLabelText("Letter type"),
    "Undertaking Letter",
  );

  await user.click(await screen.findByRole("checkbox", { name: /Udai Kiran/ }));

  // Worker customization table is visible inline on the page
  await screen.findByText(/Customize Worker Details/i);

  const designationInput = await screen.findByLabelText(
    "Worker Udai Kiran designation",
  );
  expect(designationInput).toHaveValue("Electrician");

  // User changes designation to "FORMEAN"
  await user.clear(designationInput);
  await user.type(designationInput, "FORMEAN");
  expect(designationInput).toHaveValue("FORMEAN");

  // Fill required client name and open preview
  await user.type(
    screen.getByLabelText(/^Contractor \/ Client name/),
    "AG Engineering & Power",
  );

  await user.click(screen.getByRole("button", { name: "Preview letter" }));

  const dialog = await screen.findByRole("dialog", { name: "Preview letter" });
  expect(within(dialog).getByText("FORMEAN")).toBeVisible();
  expect(within(dialog).getByText("UDAI KIRAN")).toBeVisible();
});

test("undertaking letter scales for large workforce: trade filter, view modes, search and table curation", async () => {
  const employeesList = [
    {
      id: 101,
      org_id: 21,
      name: "Rajesh Kadasu",
      role: "Ele Forman",
      nationality: "Indian",
      national_id: "784198011111111",
      passport_expiry: "2028-05-15",
      pii_masked: false,
    },
    {
      id: 102,
      org_id: 21,
      name: "Chinna",
      role: "Electrician",
      nationality: "Indian",
      national_id: "784198022222222",
      passport_expiry: "2027-08-20",
      pii_masked: false,
    },
    {
      id: 103,
      org_id: 21,
      name: "Siva Ramesh",
      role: "Electrician",
      nationality: "Indian",
      national_id: "784198033333333",
      passport_expiry: "2029-01-10",
      pii_masked: false,
    },
  ];

  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json(employeesList),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );

  const { user } = await coreSetup("/org/21/letters?tab=generator", "member", [
    "letters",
    "employees",
    "projects",
  ]);

  await chooseOption(
    user,
    await screen.findByLabelText("Letter type"),
    "Undertaking Letter",
  );

  // 1. Verify Trade Filter Dropdown
  const roleSelect = await screen.findByLabelText("Filter by role");
  expect(roleSelect).toBeVisible();
  expect(roleSelect).toHaveValue("All trades / roles (3)");

  // Filter to "Ele Forman"
  await chooseOption(user, roleSelect, /^Ele Forman/);
  expect(screen.getByText("Rajesh Kadasu")).toBeVisible();
  expect(screen.queryByText("Chinna")).not.toBeInTheDocument();

  // Switch back to "all"
  await chooseOption(user, roleSelect, /^All trades/);
  expect(screen.getByText("Chinna")).toBeVisible();

  for (const name of ["Rajesh Kadasu", "Chinna", "Siva Ramesh"]) {
    await user.click(screen.getByRole("checkbox", { name: new RegExp(name) }));
  }

  // 2. View Mode Toggle: Selected on Letter (3)
  const selectedTab = screen.getByRole("tab", { name: /^Selected on Letter/ });
  await user.click(selectedTab);
  expect(screen.getByText("Rajesh Kadasu")).toBeVisible();

  // 3. Customization Table curation: Remove Chinna from letter using the action button
  const removeChinnaBtn = await screen.findByRole("button", {
    name: "Remove Chinna from letter",
  });
  await user.click(removeChinnaBtn);

  // Chinna is now removed from the letter
  expect(screen.getByText("2 selected for letter")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Remove Chinna from letter" }),
  ).not.toBeInTheDocument();

  // 4. Customization Table search: filter to Rajesh
  const tableSearchInput = screen.getByLabelText("Filter customization table");
  await user.type(tableSearchInput, "Rajesh");
  expect(
    screen.getByLabelText("Worker Rajesh Kadasu designation"),
  ).toBeVisible();
  expect(
    screen.queryByLabelText("Worker Siva Ramesh designation"),
  ).not.toBeInTheDocument();
});

test("undertaking uses saved organization template when available and archives with template metadata", async () => {
  const schema = letterStarterById("starter-letter-undertaking-hse")!.build();
  let archivedMeta: Record<string, unknown> | null = null;
  const archive = vi
    .spyOn(lettersApi, "archive")
    .mockImplementation(async (_api, _context, metadata) => {
      archivedMeta = metadata as unknown as Record<string, unknown>;
      return letterSchema.parse({
        ...metadata,
        id: 99,
        org_id: 21,
        storage_key: "letters/99.pdf",
      });
    });
  server.use(
    http.get(`${base}/organizations/:org/document-templates`, () =>
      HttpResponse.json({
        data: [
          {
            id: "tpl-custom-undertaking",
            kind: "letter",
            name: "HSE Undertaking v2",
            category: "undertaking",
            is_default: true,
            version: 3,
            schema,
            updated_at: "2026-12-07T00:00:00Z",
          },
        ],
        total: 1,
        limit: 100,
        offset: 0,
      }),
    ),
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([
        {
          id: 101,
          org_id: 21,
          name: "Udai Kiran",
          role: "Electrician",
          nationality: "Indian",
          national_id: "784200095962096",
          pii_masked: false,
        },
      ]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );

  const { user } = await coreSetup("/org/21/letters?tab=generator", "owner", [
    "letters",
    "employees",
    "projects",
  ]);

  await chooseOption(
    user,
    await screen.findByLabelText("Letter type"),
    "Undertaking Letter",
  );

  const tmplSelect = await screen.findByLabelText("Undertaking template");
  await screen.findByRole("link", {
    name: 'Edit "HSE Undertaking v2" in Templates',
  });
  expect(tmplSelect).toHaveValue("HSE Undertaking v2 (saved default)");

  await user.click(await screen.findByRole("checkbox", { name: /Udai Kiran/ }));

  await user.type(
    screen.getByLabelText(/^Contractor \/ Client name/),
    "AG Engineering",
  );
  await user.type(screen.getByLabelText("Project name"), "Azizi DCP");

  await user.click(screen.getByRole("button", { name: "Preview letter" }));
  const dialog = await screen.findByRole("dialog", { name: "Preview letter" });
  expect(within(dialog).getByText("UDAI KIRAN")).toBeVisible();
  expect(within(dialog).getByText("784200095962096")).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Generate and archive PDF" }),
  );

  await screen.findByText(/Letter 99 archived successfully/);
  expect(archive).toHaveBeenCalledTimes(1);
  expect(archivedMeta).toMatchObject({
    template_id: "tpl-custom-undertaking",
    template_version: 3,
    template_name: "HSE Undertaking v2",
  });
});
