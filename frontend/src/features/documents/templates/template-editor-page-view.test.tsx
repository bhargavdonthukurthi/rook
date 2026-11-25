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
import { fakeImage, layoutOf } from "../../../test/page-view-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import type { PdfLayoutReport } from "../../../document-engine/layout-report";

const drawn = vi.hoisted(() => ({
  layout: null as unknown as PdfLayoutReport,
  fakes: [] as unknown[],
}));

vi.mock("../../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(),
}));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));
// The engine's layout report (pdf.ts) and pdf.js are the seams: the editor is tested against fixtures.
vi.mock("../pdf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pdf")>()),
  createDocumentPdfWithLayout: vi.fn(async () => ({
    blob: new Blob(["%PDF-1.7"], { type: "application/pdf" }),
    layout: drawn.layout,
  })),
}));
vi.mock("./page-view/pdf-pages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./page-view/pdf-pages")>()),
  sharedPageRenderer: () => ({
    render: async () => drawn.layout.pages.map((_, index) => fakeImage(index)),
    dispose: () => undefined,
    stats: () => ({ cachedPages: 0, openPdfs: 0 }),
  }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  vi.mocked(renderDocumentPdf).mockImplementation(
    async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  );
  setViewport(1200);
  window.localStorage.clear();
  drawn.layout = layoutOf(standard.layoutSchemaV2!);
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
  window.localStorage.clear();
});
afterAll(() => server.close());

const EDITOR = "/org/21/documents/templates";
const standard = templateItem("q1", "Standard quote", "quote", "classic_corporate");
const world = () => templateWorld(libraryWith([standard]));

async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
}
const view = () => screen.getByRole("group", { name: "Editing view" });
const status = () => document.querySelector(".tpl-status")!.textContent;
const storedChoice = () =>
  Object.entries({ ...window.localStorage }).find(([key]) =>
    key.startsWith("solohq-template-page-view:"),
  )?.[1];

describe("the editing view toggle", () => {
  it("starts on the classic canvas and leaves the editor as it was", async () => {
    await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    expect(within(view()).getByRole("button", { name: "Classic canvas" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(view()).getByRole("button", { name: "Page view" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(document.querySelector(".dnd-row-item")).not.toBeNull();
    expect(screen.queryByTestId("page-view")).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Page view" })).toBeInTheDocument();
  });

  it("shows the real pages with regions in Page view, remembers the choice, and goes back", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    expect(await screen.findByRole("button", { name: "Item table, row 4, page 1" })).toBeInTheDocument();
    expect(document.querySelector(".dnd-row-item")).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Page view controls" })).toBeInTheDocument();
    expect(storedChoice()).toBe("page");
    // The inspector is the editor's own.
    expect(screen.getByTestId("inspector-empty")).toBeInTheDocument();

    await user.click(within(view()).getByRole("button", { name: "Classic canvas" }));
    expect(screen.queryByTestId("page-view")).toBeNull();
    expect(document.querySelector(".dnd-row-item")).not.toBeNull();
    expect(storedChoice()).toBe("classic");
  });

  it("selects a block into the editor's inspector and deletes its row from the keyboard as one edit", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    const items = await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    expect(status()).toBe("All changes saved");
    await user.click(items);
    expect(screen.queryByTestId("inspector-empty")).toBeNull();
    expect(screen.getByRole("group", { name: "Inspector view" })).toBeInTheDocument();
    expect(items).toHaveAttribute("aria-pressed", "true");
    items.focus();
    await user.keyboard("{Delete}");
    expect(status()).toBe("Unsaved changes");
    // Undo brings the row back, as on the classic canvas.
    await user.click(screen.getByTitle("Undo (Ctrl+Z)"));
    expect(status()).toBe("All changes saved");
  });

  it("opens the inspector on Enter and moves the keyboard into it", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    const items = await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    items.focus();
    await user.keyboard("{Enter}");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.activeElement?.closest(".studio-inspector")).not.toBeNull();
  });
});

describe("selection and focus after commands (D13)", () => {
  async function openPageView() {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    const items = await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    return { user, items };
  }

  it("selects the block again, and puts the keyboard on its region, when Undo brings a deleted row back", async () => {
    const { user, items } = await openPageView();
    await user.click(items);
    items.focus();
    await user.keyboard("{Delete}");
    expect(status()).toBe("Unsaved changes");
    await user.click(screen.getByTitle("Undo (Ctrl+Z)"));
    expect(status()).toBe("All changes saved");
    const restored = await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    await vi.waitFor(() => expect(restored).toHaveAttribute("aria-pressed", "true"));
    await vi.waitFor(() => expect(document.activeElement).toBe(restored));
  });

  it("selects the copy after Duplicate", async () => {
    const { user, items } = await openPageView();
    await user.click(items);
    const bar = screen.getByRole("toolbar", { name: "Block actions" });
    await user.click(within(bar).getByRole("button", { name: "Duplicate block" }));
    await user.click(screen.getByRole("tab", { name: "Outline" }));
    expect(screen.getByRole("button", { name: "Select Item table in row 5" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Select Item table in row 4" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});

describe("the page footer and the page number (D6, D9)", () => {
  it("opens the Document tab at the footer text on a click on the footer, and says so", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    await user.click(await screen.findByRole("button", { name: "Page footer, page 1" }));
    expect(screen.getByRole("tab", { name: "Document" })).toHaveAttribute("aria-selected", "true");
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: /^Footer text on every page/ })),
    );
    expect(document.querySelector("p.sr-only[aria-live='polite']")?.textContent).toContain("Page settings");
  });

  it("goes to the next page from the toolbar's page number", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    const toolbar = screen.getByRole("toolbar", { name: "Page view controls" });
    await user.click(within(toolbar).getByRole("button", { name: "Page 1 of 2. Go to the next page" }));
    const target = scrolled.mock.contexts.at(-1) as HTMLElement;
    expect(target.closest(".page-view-page")).toBe(target);
    expect(within(target).getByText("Page 2 of 2")).toBeInTheDocument();
  });
});
