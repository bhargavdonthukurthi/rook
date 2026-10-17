import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { lettersApi } from "../../api/letters";
import { ApiError } from "../../api/errors";
import { letterSchema } from "./model";
import { coreSetup } from "../../test/core-fixtures";
// The native browser suite verifies real PDF bytes. This collection-recovery
// test replaces only document/font rendering and the operating-system save boundary.
vi.mock("../../api/render-branded", () => ({
  renderBrandedPdf: async () => new Blob(["pdf"], { type: "application/pdf" }),
  saveLocalPdf: async () => {},
}));
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
test("conditional forms omit hidden dates and require undertaking worker selection", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );
  const { user } = await coreSetup("/org/21/letters", "member", [
    "letters",
    "employees",
  ]);
  await user.selectOptions(
    await screen.findByLabelText("Letter type"),
    "promotion",
  );
  expect(screen.getByLabelText("New role / title")).toBeVisible();
  expect(screen.queryByLabelText("Joining date")).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Letter type"), "undertaking");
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
  const { user } = await coreSetup("/org/21/letters", "viewer", ["letters"]);
  await user.click(await screen.findByRole("button", { name: "History" }));
  await screen.findByText("Offer of Employment");
  expect(
    screen.getByRole("button", { name: "Download letter 8" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Delete letter 8" }),
  ).not.toBeInTheDocument();
});

test("switching organizations from a dirty letter waits for leave confirmation and retains edits on cancel", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
  );
  const { user, router } = await coreSetup("/org/21/letters", "owner", [
    "letters",
    "employees",
  ]);
  await user.type(
    await screen.findByLabelText(/^Employee name/),
    "Ada Private Draft",
  );
  await user.selectOptions(screen.getByLabelText("Organization"), "22");
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleName(
    "Leave without saving?",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText("Organization")).toHaveValue("21");
  expect(screen.getByLabelText(/^Employee name/)).toHaveValue(
    "Ada Private Draft",
  );
  await user.selectOptions(screen.getByLabelText("Organization"), "22");
  await user.click(await screen.findByRole("button", { name: "Leave page" }));
  expect(
    await screen.findByRole("heading", {
      name: "Employees",
    }),
  ).toBeVisible();
  expect(router.state.location.pathname).toBe("/org/22/employees");
  expect(screen.getByLabelText("Organization")).toHaveValue("22");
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
  const { user } = await coreSetup("/org/21/letters", "owner", [
    "letters",
    "employees",
  ]);
  await user.type(await screen.findByLabelText(/^Employee name/), "Ada First");
  await user.click(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  );
  await screen.findByText(/The archive outcome is uncertain/);
  await user.click(screen.getByRole("button", { name: "History" }));
  await screen.findByText("Unable to load letter history.");
  await user.click(screen.getByRole("button", { name: "Generator" }));
  expect(
    screen.getByRole("button", { name: "Generate and archive PDF" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "History" }));
  deny = false;
  await user.click(
    await screen.findByRole("button", { name: "Refresh letter history" }),
  );
  await screen.findByText("Ada First");
  expect(writes).toBe(1);
  await user.click(screen.getByRole("button", { name: "Generator" }));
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

test("dirty generator history transition requires explicit discard and cancel retains unfinished fields", async () => {
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([])),
  );
  const { user } = await coreSetup("/org/21/letters", "owner", [
    "letters",
    "employees",
  ]);
  await user.type(await screen.findByLabelText(/^Employee name/), "Draft Ada");
  await user.type(
    screen.getByLabelText("Additional notes (optional)"),
    "Private unfinished details",
  );
  await user.click(screen.getByRole("button", { name: "History" }));
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleName(
    "Discard unfinished letter?",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByLabelText(/^Employee name/)).toHaveValue("Draft Ada");
  expect(screen.getByLabelText("Additional notes (optional)")).toHaveValue(
    "Private unfinished details",
  );
  await user.click(screen.getByRole("button", { name: "History" }));
  await user.click(
    await screen.findByRole("button", { name: "Discard letter" }),
  );
  await screen.findByRole("table", { name: "Letter history" });
  await user.click(screen.getByRole("button", { name: "Generator" }));
  expect(await screen.findByLabelText(/^Employee name/)).toHaveValue("");
  expect(screen.getByLabelText("Additional notes (optional)")).toHaveValue("");
});
