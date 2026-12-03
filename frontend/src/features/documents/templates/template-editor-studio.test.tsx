import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { DESIGNS } from "./template-model";
import { livePreviewKey } from "./use-live-preview";

/** The saved choice is keyed by user id; the tests only need to know whether one exists. */
const KEY_PREFIX = livePreviewKey(0).slice(0, -1);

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
  drawn.mockImplementation(
    async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  );
  setViewport(1200);
  window.localStorage.clear();
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
  window.localStorage.clear();
});
afterAll(() => server.close());

const EDITOR = "/org/21/documents/templates";
const standard = templateItem(
  "q1",
  "Standard quote",
  "quote",
  "classic_corporate",
);
const world = () => templateWorld(libraryWith([standard]));

async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
}
const tags = () =>
  screen
    .getAllByRole("button", { name: /^Row \d+:/ })
    .map((tag) => tag.textContent!);
const firstBlock = () =>
  document.querySelector<HTMLElement>(".dnd-row-item .doc-block-wrapper")!;
const status = () => document.querySelector(".tpl-status")!.textContent;

describe("Block actions in the inspector", () => {
  it("moves, duplicates and deletes the selected block, and Undo in the toast brings a deleted row back", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const initial = tags();
    await user.click(firstBlock());
    const actions = screen.getByRole("group", { name: "Block actions" });

    await user.click(within(actions).getByRole("button", { name: "Move down" }));
    expect(tags()[1]).toContain(initial[0]!.replace(/^Row 1: /, ""));
    await user.click(within(actions).getByRole("button", { name: "Move up" }));
    expect(tags()).toEqual(initial);
    expect(within(actions).getByRole("button", { name: "Move up" })).toBeDisabled();

    await user.click(within(actions).getByRole("button", { name: "Duplicate" }));
    expect(tags()).toHaveLength(initial.length + 1);

    await user.click(within(actions).getByRole("button", { name: "Delete" }));
    expect(tags()).toHaveLength(initial.length);
    // The toast offers Undo for the deleted row.
    await user.click(
      within(screen.getByRole("region", { name: "Notifications" })).getByRole(
        "button",
        { name: "Undo" },
      ),
    );
    expect(tags()).toHaveLength(initial.length + 1);
  });

  it("has the same group for a row on its own, named Row actions", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(screen.getAllByRole("button", { name: /^Row 1:/ })[0]!);
    const actions = screen.getByRole("group", { name: "Row actions" });
    expect(within(actions).getAllByRole("button")).toHaveLength(4);
  });

  it("is switched off in a starter, which cannot be changed", async () => {
    const design = DESIGNS.find((candidate) => candidate.kind === "quote")!;
    const { user } = await setupTemplates(`${EDITOR}/${design.id}?kind=quote`, {
      world: world(),
    });
    await screen.findByRole("heading", { name: "View template" });
    await user.click(document.querySelector<HTMLElement>(".doc-block-wrapper")!);
    const actions = screen.getByRole("group", { name: "Block actions" });
    for (const button of within(actions).getAllByRole("button"))
      expect(button).toBeDisabled();
  });
});

describe("Canvas shortcuts", () => {
  it("Delete removes the row and focus goes to the row that took its place", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const initial = tags();
    await user.click(firstBlock());
    await user.keyboard("{Delete}");
    expect(tags()).toHaveLength(initial.length - 1);
    const focused = document.activeElement as HTMLElement;
    expect(focused.classList.contains("studio-row-tag")).toBe(true);
    // The row that was second is now first, and is the one that has focus and the selection.
    expect(focused.textContent).toBe(
      initial[1]!.replace(/^Row 2:/, "Row 1:"),
    );
    expect(focused.closest("[data-row-id]")).toHaveAttribute("data-selected");
  });

  it("Ctrl+D duplicates the row and Alt+ArrowDown moves it, each one undo step", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const initial = tags();
    await user.click(firstBlock());
    await user.keyboard("{Control>}d{/Control}");
    expect(tags()).toHaveLength(initial.length + 1);
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(tags()[2]).toContain(initial[0]!.replace(/^Row 1: /, ""));
    expect((document.activeElement as HTMLElement).textContent).toBe(tags()[2]);
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(tags()).toEqual(initial);
  });

  it("leaves Delete and Backspace to a text field", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const initial = tags();
    await user.click(firstBlock());
    const name = screen.getByLabelText("Template name");
    await user.click(name);
    await user.keyboard("{Backspace}{Delete}");
    expect(tags()).toEqual(initial);
  });

  it("a row's tools are one tab stop, with the arrow keys moving between them", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const toolbar = screen.getByRole("toolbar", { name: "Row 1 tools" });
    const stops = [...toolbar.querySelectorAll<HTMLElement>("button")].filter(
      (button) => button.tabIndex === 0,
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]).toHaveClass("studio-row-tag");
    stops[0]!.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).not.toHaveClass("studio-row-tag");
    expect((document.activeElement as HTMLElement).closest("[role=toolbar]")).toBe(toolbar);
    await user.keyboard("{End}");
    expect(document.activeElement).toHaveAccessibleName("Delete row");
    await user.keyboard("{Home}");
    expect(document.activeElement).toHaveAttribute("aria-label", "Drag to reorder");
  });
});

describe("Enter never saves", () => {
  it("does nothing in the template name or the block search while the design is edited, and Ctrl+Enter saves", async () => {
    const { user, world: data } = await setupTemplates(`${EDITOR}/q1`, {
      world: world(),
    });
    await ready();
    const initial = tags();
    await user.click(screen.getAllByRole("button", { name: "Duplicate row" })[0]!);
    expect(status()).toBe("Unsaved changes");

    await user.click(screen.getByLabelText("Template name"));
    await user.keyboard("{Enter}");
    expect(data.puts).toHaveLength(0);
    expect(status()).toBe("Unsaved changes");

    // In the search box Enter adds the first match instead.
    const search = screen.getByRole("searchbox", { name: "Search blocks" });
    await user.type(search, "divider{Enter}");
    expect(data.puts).toHaveLength(0);
    expect(tags()).toHaveLength(initial.length + 2);
    await user.clear(search);
    await user.type(search, "zzzz{Enter}");
    expect(tags()).toHaveLength(initial.length + 2);

    await user.click(screen.getByLabelText("Template name"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(await screen.findByText("All changes saved")).toBeVisible();
    expect(data.puts).toHaveLength(1);
  });
});

describe("Signers and fields", () => {
  it("closes when something is selected on the sheet, so the inspector is back", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(screen.getByRole("button", { name: "Signers & Fields" }));
    expect(
      screen.getByRole("complementary", { name: "Signers and fields panel" }),
    ).toBeVisible();
    await user.click(firstBlock());
    expect(
      screen.queryByRole("complementary", { name: "Signers and fields panel" }),
    ).toBeNull();
    expect(screen.getByRole("region", { name: "Inspector" })).toBeVisible();
  });

  it("adds a field at the end, or after the selected row when asked", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const initial = tags();
    await user.click(screen.getAllByRole("button", { name: /^Row 1:/ })[0]!);
    await user.click(screen.getByRole("button", { name: "Signers & Fields" }));
    const where = screen.getByRole("combobox", { name: "Add new fields" });
    expect(where).toHaveValue("At the end of the page");
    await user.click(screen.getByRole("button", { name: "Initials" }));
    expect(tags()).toHaveLength(initial.length + 1);
    expect(tags().at(-1)).toContain("Signatures");

    await chooseOption(
      user,
      where,
      "After the selected row (row 1: Company header)",
    );
    await user.click(screen.getByRole("button", { name: "Signature" }));
    expect(tags()).toHaveLength(initial.length + 2);
    // Row 1 stays selected: the new row sits right below it, not at the end.
    expect(tags()[1]).toContain("Signatures");
  });

  it("shows live-looking inputs only when they can be used: a starter's drawer is read-only", async () => {
    const design = DESIGNS.find((candidate) => candidate.kind === "quote")!;
    const { user } = await setupTemplates(`${EDITOR}/${design.id}?kind=quote`, {
      world: world(),
    });
    await screen.findByRole("heading", { name: "View template" });
    await user.click(screen.getByRole("button", { name: "Signers & Fields" }));
    expect(screen.getByLabelText("Signer name")).toBeDisabled();
    expect(screen.getByLabelText("Signer role")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Signature" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /add.*signer/i })).toBeDisabled();
  });
});

describe("Preview mode and side-by-side Live preview", () => {
  it("switches cleanly between Edit and Preview via Studio mode, and offers side-by-side Live preview in View menu", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const modeGroup = screen.getByRole("group", { name: "Studio mode" });
    expect(within(modeGroup).getByRole("button", { name: "Edit" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(document.querySelector(".studio-pane-preview")).toBeNull();
    expect(drawn).not.toHaveBeenCalled();

    // 1-click switch to full-stage Preview and back to Edit.
    await user.click(within(modeGroup).getByRole("button", { name: "Preview" }));
    expect(within(modeGroup).getByRole("button", { name: "Preview" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("studio-stage-preview")).toBeVisible();
    expect(
      await screen.findByTitle("Template preview (sample data)"),
    ).toBeVisible();
    expect(drawn).toHaveBeenCalled();

    await user.click(within(modeGroup).getByRole("button", { name: "Edit" }));
    expect(screen.queryByTestId("studio-stage-preview")).toBeNull();

    // Side-by-side Live preview in View menu remembers the preference per user.
    await user.click(screen.getByRole("button", { name: "View" }));
    await user.click(
      screen.getByRole("menuitem", { name: /^Show side-by-side Live preview/ }),
    );
    expect(document.querySelector(".studio-shell")).toHaveAttribute("data-preview");
    expect(
      await screen.findByTitle("Template preview (sample data)"),
    ).toBeVisible();
    expect(
      Object.keys(window.localStorage).some((key) =>
        key.startsWith(KEY_PREFIX),
      ),
    ).toBe(true);

    // The choice is per person and survives a new visit.
    cleanup();
    const nextVisit = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    expect(document.querySelector(".studio-shell")).toHaveAttribute("data-preview");
    await nextVisit.user.click(screen.getByRole("button", { name: "View" }));
    await nextVisit.user.click(
      screen.getByRole("menuitem", { name: /^Hide side-by-side Live preview/ }),
    );
    expect(
      Object.keys(window.localStorage).some((key) =>
        key.startsWith(KEY_PREFIX),
      ),
    ).toBe(false);
  });

  it("omits side-by-side Live preview on a narrow screen while keeping Open PDF Preview dialog", async () => {
    setViewport(900);
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(screen.getByRole("button", { name: "View" }));
    expect(
      screen.queryByRole("menuitem", { name: /side-by-side Live preview/i }),
    ).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: /^Open PDF Preview dialog/ }),
    ).toBeVisible();
  });
});
