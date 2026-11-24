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
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";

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
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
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

describe("Template editor undo and redo", () => {
  it("starts disabled, then undoes and redoes a canvas edit", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const undo = screen.getByRole("button", { name: /^Undo/ });
    const redo = screen.getByRole("button", { name: /^Redo/ });
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();

    const rowsBefore = screen.getAllByRole("button", {
      name: "Duplicate row",
    }).length;
    await user.click(
      screen.getAllByRole("button", { name: "Duplicate row" })[0]!,
    );
    expect(
      screen.getAllByRole("button", { name: "Duplicate row" }),
    ).toHaveLength(rowsBefore + 1);
    expect(undo).toBeEnabled();

    await user.click(undo);
    expect(
      screen.getAllByRole("button", { name: "Duplicate row" }),
    ).toHaveLength(rowsBefore);
    expect(undo).toBeDisabled();
    expect(redo).toBeEnabled();

    await user.click(redo);
    expect(
      screen.getAllByRole("button", { name: "Duplicate row" }),
    ).toHaveLength(rowsBefore + 1);
  });

  it("undoes with Ctrl+Z, but not while typing in a field", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const rowsBefore = screen.getAllByRole("button", {
      name: "Duplicate row",
    }).length;
    await user.click(
      screen.getAllByRole("button", { name: "Duplicate row" })[0]!,
    );

    const nameField = screen.getByLabelText("Template name");
    fireEvent.keyDown(nameField, { key: "z", ctrlKey: true });
    expect(
      screen.getAllByRole("button", { name: "Duplicate row" }),
    ).toHaveLength(rowsBefore + 1);

    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(
      screen.getAllByRole("button", { name: "Duplicate row" }),
    ).toHaveLength(rowsBefore);
    fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
    expect(
      screen.getAllByRole("button", { name: "Duplicate row" }),
    ).toHaveLength(rowsBefore + 1);
  });

  it("Discard clears the history", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(
      screen.getAllByRole("button", { name: "Duplicate row" })[0]!,
    );
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("button", { name: /^Undo/ })).toBeDisabled();
  });
});

describe("Template editor studio flows", () => {
  it("selecting a block opens its inspector, and deleting its row selects the row that takes its place", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    expect(screen.getByTestId("inspector-empty")).toBeInTheDocument();
    const wrapper = document.querySelector<HTMLElement>(
      ".dnd-row-item .doc-block-wrapper",
    )!;
    await user.click(wrapper);
    expect(
      screen.getByRole("group", { name: "Inspector view" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("inspector-empty")).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Delete row" })[0]!);
    // Nothing is lost to an empty inspector: the next row is selected and shows its Row actions.
    expect(screen.queryByTestId("inspector-empty")).toBeNull();
    expect(screen.getByTestId("row-inspector")).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Row actions" }),
    ).toBeInTheDocument();
  });

  it("every studio edit is one undo step: add, move, hide", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    const tags = () =>
      screen
        .getAllByRole("button", { name: /^Row \d+:/ })
        .map((tag) => tag.textContent);
    const initial = tags();
    await user.click(screen.getByRole("button", { name: /^Divider/ }));
    expect(tags()).toHaveLength(initial.length + 1);
    await user.click(screen.getByRole("tab", { name: "Outline" }));
    await user.click(screen.getByRole("button", { name: "Move row 1 down" }));
    await user.click(screen.getByRole("button", { name: "Hide row 1" }));
    const undo = screen.getByRole("button", { name: /^Undo/ });
    await user.click(undo);
    expect(screen.queryByRole("button", { name: "Show row" })).toBeNull();
    await user.click(undo);
    expect(tags()).toHaveLength(initial.length + 1);
    expect(tags()[0]).toBe(initial[0]);
    await user.click(undo);
    expect(tags()).toEqual(initial);
    expect(undo).toBeDisabled();
  });

  it("a document setting is undoable and merges rapid typing into one step", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(screen.getByRole("tab", { name: "Document" }));
    const label = screen.getByRole("textbox", { name: "Tax number label" });
    const original = (label as HTMLInputElement).value;
    await user.clear(label);
    await user.type(label, "VAT No:");
    expect(label).toHaveValue("VAT No:");
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(
      screen.getByRole("textbox", { name: "Tax number label" }),
    ).toHaveValue(original);
    expect(screen.getByRole("button", { name: /^Undo/ })).toBeDisabled();
  });

  it("signers are part of the edit: unsaved, undoable, and not seeded with company names", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(screen.getByRole("button", { name: "Signers & Fields" }));
    expect(screen.queryByText(/Al Rook|Arabtec/)).toBeNull();
    expect(document.querySelector(".tpl-status")).toHaveTextContent(
      "All changes saved",
    );
    await user.click(screen.getByRole("button", { name: /add.*signer/i }));
    expect(document.querySelector(".tpl-status")).toHaveTextContent(
      "Unsaved changes",
    );
    expect(screen.getByLabelText("Signer name")).toHaveValue("Signer 3");
    await user.click(screen.getByRole("button", { name: "Signature" }));
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(document.querySelector(".tpl-status")).toHaveTextContent(
      "All changes saved",
    );
  });
});
