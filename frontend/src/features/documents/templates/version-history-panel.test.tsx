/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { DESIGN_TOO_LARGE_NOTICE, snapshotBytes } from "./document-design";
import { TemplateSizeMeter } from "./template-size-meter";
import { designSchema } from "./template-model";

vi.mock("../../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(),
}));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

const drawn = vi.mocked(renderDocumentPdf);

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  drawn.mockReset();
  drawn.mockImplementation(async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }));
  setViewport(1200);
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const EDITOR = "/org/21/documents/templates/q1";
const T = `${base}/organizations/21/document-templates/q1`;
const standard = templateItem("q1", "Standard quote", "quote", "classic_corporate");

/** The stored template at version 3, so a restore must send 3 as its lock. */
function worldAtVersion3() {
  const world = templateWorld(libraryWith([standard]));
  world.rows = world.rows.map((row) => ({ ...row, version: 3 }));
  return world;
}

const members = [{ user_id: 5, display_name: "Asha Rao", email: null, role: "admin" }];
const versionList = {
  data: [
    { version: 3, name: "Standard quote", pdf_layout: null, size_bytes: 4200, created_at: "2026-11-02 10:00:00", created_by_user_id: 5 },
    { version: 2, name: "Standard quote", pdf_layout: null, size_bytes: 4000, created_at: "2026-11-01 09:30:00", created_by_user_id: 99 },
    { version: 1, name: "Old name", pdf_layout: null, size_bytes: null, created_at: "2026-10-30 08:00:00", created_by_user_id: null },
  ],
  total: 3,
};

function serve(extra: Parameters<typeof server.use> = []) {
  // The first handler that matches answers, so a test's own come first.
  server.use(
    ...extra,
    http.get(`${base}/organizations/21/members`, () => HttpResponse.json(members)),
    http.get(`${T}/versions`, () => HttpResponse.json(versionList)),
  );
}

async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
}
async function openHistory(user: Awaited<ReturnType<typeof setupTemplates>>["user"]) {
  await ready();
  await user.click(screen.getByRole("button", { name: "History" }));
  return screen.findByRole("dialog", { name: "Version history" });
}

/* ------------------------------------------------------------ size meter */

function withText(chars: number) {
  const schema = designSchema("quotation");
  schema.rows.push({
    id: "row_big",
    visible: true,
    columns: [
      {
        id: "col_big",
        widthPct: 100,
        block: { type: "rich_text_section", id: "rich_text_big", contentHtml: `<p>${"x".repeat(chars)}</p>` },
      },
    ],
  });
  return schema;
}

test("the size meter states the size and the limit, with no alert for a design that is comfortably small", () => {
  const schema = designSchema("quotation");
  render(<TemplateSizeMeter schema={schema} />);
  const kb = (snapshotBytes(schema) / 1024).toFixed(1);
  expect(screen.getByText(`Template size: ${kb} KB; documents can keep up to 9 KB`)).toBeVisible();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the size meter warns above 7 KB and errors above 9 KB with the exact wording", () => {
  const base7 = snapshotBytes(designSchema("quotation"));
  const warn = render(<TemplateSizeMeter schema={withText(7 * 1024 - base7 + 300)} />);
  expect(screen.getByText(/^This design is getting large: a document can keep a copy of up to 9 KB\./)).toBeVisible();
  expect(screen.queryByText(DESIGN_TOO_LARGE_NOTICE)).toBeNull();
  warn.unmount();
  render(<TemplateSizeMeter schema={withText(9 * 1024 - base7 + 300)} />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Documents cannot keep a copy of this design: they will print the standard layout. Remove blocks or shorten text.",
  );
  expect(screen.queryByText(/getting large/)).toBeNull();
});

test("the size meter is shown in the template editor", async () => {
  serve();
  await setupTemplates(EDITOR, { world: worldAtVersion3() });
  await ready();
  expect(await screen.findByText(/^Template size: [\d.]+ KB; documents can keep up to 9 KB$/)).toBeVisible();
});

/* --------------------------------------------------------- version history */

test("History lists the versions newest first, marks the current one and names who, when and how big", async () => {
  serve();
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  const rows = await within(dialog).findAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByText("Version 3")).toBeVisible();
  expect(within(rows[0]!).getByText("Current")).toBeVisible();
  expect(within(rows[0]!).getByText(/by Asha Rao/)).toBeVisible();
  expect(within(rows[0]!).getByText(/4\.1 KB/)).toBeVisible();
  expect(within(rows[1]!).queryByText("Current")).toBeNull();
  // An author the team list does not know, or no author at all, is "Someone".
  expect(within(rows[1]!).getByText(/by Someone/)).toBeVisible();
  expect(within(rows[2]!).getByText(/by Someone/)).toBeVisible();
  // A version saved under another name says so.
  expect(within(rows[2]!).getByText(/named Old name/)).toBeVisible();
  expect(within(dialog).getAllByRole("button", { name: /^Preview version/ })).toHaveLength(3);
  // The current version cannot be restored; the older ones can.
  expect(within(dialog).queryByRole("button", { name: "Restore version 3" })).toBeNull();
  expect(within(dialog).getByRole("button", { name: "Restore version 2" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Restore version 1" })).toBeVisible();
});

test("a member sees the list read-only: no restore, and a plain sentence why", async () => {
  server.use(http.get(`${T}/versions`, () => HttpResponse.json(versionList)));
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3(), role: "member" });
  const dialog = await openHistory(user);
  expect(
    await within(dialog).findByText(/Only owners and admins can restore a version/),
  ).toBeVisible();
  const rows = await within(dialog).findAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(within(dialog).getAllByRole("button", { name: /^Preview version/ })).toHaveLength(3);
  expect(within(dialog).queryByRole("button", { name: /^Restore/ })).toBeNull();
  // Without the team list nobody can be named.
  expect(within(rows[0]!).getByText(/by Someone/)).toBeVisible();
});

test("an empty history and a failed load each say so, and a failed load can be retried", async () => {
  let fail = true;
  serve([
    http.get(`${T}/versions`, () =>
      fail
        ? HttpResponse.json({ detail: "boom" }, { status: 500 })
        : HttpResponse.json({ data: [], total: 0 }),
    ),
  ]);
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  expect(await within(dialog).findByText("The history could not be loaded")).toBeVisible();
  fail = false;
  await user.click(within(dialog).getByRole("button", { name: "Try again" }));
  expect(await within(dialog).findByText("No versions yet")).toBeVisible();
});

test("Preview opens one version read-only with its PDF, and Back returns to the list", async () => {
  serve([
    http.get(`${T}/versions/2`, () =>
      HttpResponse.json({
        id: "q1",
        kind: "quote",
        name: "Standard quote",
        schema: designSchema("proposal"),
        pdf_layout: null,
        version: 2,
        is_current: false,
      }),
    ),
  ]);
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  await user.click(await within(dialog).findByRole("button", { name: "Preview version 2" }));
  expect(await within(dialog).findByRole("heading", { name: "Version 2" })).toBeVisible();
  expect(await within(dialog).findByText(/Contains: Company header, Title/)).toBeVisible();
  await waitFor(() => expect(drawn).toHaveBeenCalled());
  expect(await within(dialog).findByText(/Preview uses sample data/)).toBeVisible();
  // Read-only: nothing edits the template from here, and the owner can restore this version.
  expect(within(dialog).getByRole("button", { name: "Restore this version" })).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Back to versions" }));
  expect(await within(dialog).findAllByRole("listitem")).toHaveLength(3);
});

test("a version whose design cannot be read says so instead of drawing nothing", async () => {
  serve([
    http.get(`${T}/versions/1`, () =>
      HttpResponse.json({ name: "Old name", schema: {}, pdf_layout: null, version: 1, is_current: false }),
    ),
  ]);
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  await user.click(await within(dialog).findByRole("button", { name: "Preview version 1" }));
  expect(await within(dialog).findByText(/This version can't be shown/)).toBeVisible();
  expect(drawn).not.toHaveBeenCalled();
});

test("Restore asks first, sends the current version as the lock, toasts and refreshes the editor", async () => {
  const world = worldAtVersion3();
  const bodies: unknown[] = [];
  serve([
    http.post(`${T}/versions/2/restore`, async ({ request }) => {
      bodies.push(await request.json());
      world.rows = world.rows.map((row) => ({ ...row, name: "Restored name", version: 4 }));
      return HttpResponse.json(world.rows[0]);
    }),
  ]);
  const { user } = await setupTemplates(EDITOR, { world });
  const dialog = await openHistory(user);
  await user.click(await within(dialog).findByRole("button", { name: "Restore version 2" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(
    within(confirm).getByText(
      "This makes version 2 the current version. Nothing is lost: it becomes a new version.",
    ),
  ).toBeVisible();
  expect(bodies).toHaveLength(0);
  await user.click(within(confirm).getByRole("button", { name: "Restore this version" }));
  expect(await screen.findByText("Version 2 is now the current version.")).toBeVisible();
  expect(bodies).toEqual([{ version: 3 }]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Version history" })).toBeNull());
  // The editor follows the new current version.
  expect(screen.getByRole("textbox", { name: "Template name" })).toHaveValue("Restored name");
});

test("Cancel in the confirmation restores nothing", async () => {
  const bodies: unknown[] = [];
  serve([
    http.post(`${T}/versions/2/restore`, async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({});
    }),
  ]);
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  await user.click(await within(dialog).findByRole("button", { name: "Restore version 2" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(bodies).toHaveLength(0);
});

test("with unsaved changes the confirmation says they are discarded, and a restore drops them", async () => {
  const world = worldAtVersion3();
  serve([
    http.post(`${T}/versions/2/restore`, async () => {
      world.rows = world.rows.map((row) => ({ ...row, name: "Restored name", version: 4 }));
      return HttpResponse.json(world.rows[0]);
    }),
  ]);
  const { user } = await setupTemplates(EDITOR, { world });
  await ready();
  const name = screen.getByRole("textbox", { name: "Template name" });
  await user.clear(name);
  await user.type(name, "My unsaved name");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "History" }));
  const dialog = await screen.findByRole("dialog", { name: "Version history" });
  await user.click(await within(dialog).findByRole("button", { name: "Restore version 2" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText(/You have unsaved changes in the editor: restoring discards them\./)).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Discard changes and restore" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Template name" })).toHaveValue("Restored name"));
  expect(screen.getByText("All changes saved")).toBeVisible();
});

test("a restore refused because someone else changed the template says so and keeps the dialog open", async () => {
  serve([
    http.post(`${T}/versions/2/restore`, () =>
      HttpResponse.json(
        { detail: "This template was changed elsewhere; reload it and try again" },
        { status: 409 },
      ),
    ),
  ]);
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  await user.click(await within(dialog).findByRole("button", { name: "Restore version 2" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Restore this version" }));
  expect(await within(confirm).findByText("This template was changed by someone else.")).toBeVisible();
});

test("a restore that would bring back a name another template now uses names that clash", async () => {
  serve([
    http.post(`${T}/versions/1/restore`, () =>
      HttpResponse.json({ detail: "A template with this name already exists" }, { status: 409 }),
    ),
  ]);
  const { user } = await setupTemplates(EDITOR, { world: worldAtVersion3() });
  const dialog = await openHistory(user);
  await user.click(await within(dialog).findByRole("button", { name: "Restore version 1" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Restore this version" }));
  expect(
    await within(confirm).findByText(/Another template of this type now uses the name this version had/),
  ).toBeVisible();
});

/* ------------------------------------------------- stale save in the editor */

/** The PUT that someone else beat: the stored template moved on to "Renamed elsewhere" at version 4. */
function staleSave(world: ReturnType<typeof templateWorld>) {
  return http.put(T, () => {
    world.rows = world.rows.map((row) => ({ ...row, name: "Renamed elsewhere", version: 4 }));
    return HttpResponse.json(
      { detail: "This template was changed elsewhere; reload it and try again" },
      { status: 409 },
    );
  });
}

async function saveStale(user: Awaited<ReturnType<typeof setupTemplates>>["user"]) {
  await ready();
  const name = screen.getByRole("textbox", { name: "Template name" });
  await user.clear(name);
  await user.type(name, "My edit");
  await user.click(screen.getByRole("button", { name: "Save" }));
  return screen.findByText("This template was changed by someone else.");
}

test("a save that lost to someone else offers Reload latest and Save my copy, not just a retry", async () => {
  const world = worldAtVersion3();
  serve();
  const { user } = await setupTemplates(EDITOR, { world });
  server.use(staleSave(world));
  await saveStale(user);
  expect(screen.getByRole("button", { name: "Reload latest" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Save my copy" })).toBeVisible();
  // Nothing was overwritten, and the work is still on screen.
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Template name" })).toHaveValue("My edit");
});

test("Reload latest shows what is saved, drops the edits and says what differs", async () => {
  const world = worldAtVersion3();
  serve();
  const { user } = await setupTemplates(EDITOR, { world });
  server.use(staleSave(world));
  await saveStale(user);
  await user.click(screen.getByRole("button", { name: "Reload latest" }));
  const note = await screen.findByText(/^Reloaded the latest version \(version 4\)\./);
  expect(note).toHaveTextContent('Your unsaved changes were discarded; the latest version is named "Renamed elsewhere".');
  expect(screen.getByRole("textbox", { name: "Template name" })).toHaveValue("Renamed elsewhere");
  expect(screen.getByText("All changes saved")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save my copy" })).toBeNull();
});

test("Save my copy stores what is on screen as a new template and opens it", async () => {
  const world = worldAtVersion3();
  serve();
  const { user } = await setupTemplates(EDITOR, { world });
  server.use(staleSave(world));
  await saveStale(user);
  await user.click(screen.getByRole("button", { name: "Save my copy" }));
  await waitFor(() => expect(world.rows).toHaveLength(2));
  const copy = world.rows.find((row) => row.id !== "q1")!;
  expect(copy.name).toBe("My edit copy");
  // The template the other person changed keeps their version.
  expect(world.rows.find((row) => row.id === "q1")!.name).toBe("Renamed elsewhere");
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "Template name" })).toHaveValue("My edit copy"),
  );
});
