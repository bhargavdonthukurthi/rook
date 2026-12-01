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
import { act, cleanup, screen, within } from "@testing-library/react";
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
  it("starts on the page view, and the classic canvas is one click away", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world(), pageView: true });
    await ready();
    expect(within(view()).getByRole("button", { name: "Page view" })).toHaveAttribute("aria-pressed", "true");
    expect(within(view()).getByRole("button", { name: "Classic canvas" })).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByTestId("page-view")).toBeInTheDocument();
    expect(document.querySelector(".dnd-row-item")).toBeNull();
    await user.click(within(view()).getByRole("button", { name: "Classic canvas" }));
    expect(document.querySelector(".dnd-row-item")).not.toBeNull();
    expect(screen.queryByTestId("page-view")).toBeNull();
    expect(storedChoice()).toBe("classic");
  });

  it("opens on the classic canvas for a person who chose it, leaving the editor as it was", async () => {
    await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    expect(within(view()).getByRole("button", { name: "Classic canvas" })).toHaveAttribute("aria-pressed", "true");
    expect(within(view()).getByRole("button", { name: "Page view" })).toHaveAttribute("aria-pressed", "false");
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

  it("goes to the next page from the toolbar's page number, scrolling the canvas itself (not the window)", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollTo;
    Element.prototype.scrollTo = scrolled as unknown as typeof Element.prototype.scrollTo;
    try {
      const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
      await ready();
      await user.click(within(view()).getByRole("button", { name: "Page view" }));
      await screen.findByRole("button", { name: "Item table, row 4, page 1" });
      const toolbar = screen.getByRole("toolbar", { name: "Page view controls" });
      await user.click(within(toolbar).getByRole("button", { name: "Page 1 of 2. Go to the next page" }));
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled.mock.contexts[0]).toBe(document.querySelector(".studio-canvas-scroll"));
      expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth", top: expect.any(Number) }));
    } finally {
      Element.prototype.scrollTo = original;
    }
  });
});

describe("hiding the side panels on a wide screen (D13)", () => {
  const shell = () => document.querySelector<HTMLElement>(".studio-shell")!;
  const panelsKeyIn = () =>
    Object.entries({ ...window.localStorage }).find(([key]) => key.startsWith("solohq-template-panels:"))?.[1];
  async function pageView() {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    const toolbar = () => screen.getByRole("toolbar", { name: "Page view controls" });
    return { user, toolbar };
  }

  it("hides and shows the Tools and the Inspector from the toolbar, remembers it, and Focus does both", async () => {
    const { user, toolbar } = await pageView();
    expect(shell()).not.toHaveAttribute("data-tools-hidden");
    expect(shell()).not.toHaveAttribute("data-inspector-hidden");
    await user.click(within(toolbar()).getByRole("button", { name: "Tools panel" }));
    expect(shell()).toHaveAttribute("data-tools-hidden");
    expect(within(toolbar()).getByRole("button", { name: "Tools panel" })).toHaveAttribute("aria-pressed", "false");
    expect(JSON.parse(panelsKeyIn()!)).toEqual({ tools: false, inspector: true });
    await user.click(within(toolbar()).getByRole("button", { name: "Inspector panel" }));
    expect(shell()).toHaveAttribute("data-inspector-hidden");
    await user.click(within(toolbar()).getByRole("button", { name: "Focus mode" }));
    // Focus from two hidden panels brings both back.
    expect(shell()).not.toHaveAttribute("data-tools-hidden");
    expect(shell()).not.toHaveAttribute("data-inspector-hidden");
    await user.click(within(toolbar()).getByRole("button", { name: "Focus mode" }));
    expect(shell()).toHaveAttribute("data-tools-hidden");
    expect(shell()).toHaveAttribute("data-inspector-hidden");
    expect(within(toolbar()).getByRole("button", { name: "Focus mode" })).toHaveAttribute("aria-pressed", "true");
    // Focus also fits the page to the width.
    expect(within(toolbar()).getByRole("button", { name: "Fit to width" })).toHaveAttribute("aria-pressed", "true");
  });

  it("fits the page again when Focus is turned on after a manual zoom", async () => {
    const { user, toolbar } = await pageView();
    await user.click(within(toolbar()).getByRole("button", { name: "Zoom in" }));
    expect(within(toolbar()).getByRole("button", { name: "Fit to width" })).toHaveAttribute("aria-pressed", "false");
    await user.click(within(toolbar()).getByRole("button", { name: "Focus mode" }));
    expect(within(toolbar()).getByRole("button", { name: "Fit to width" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the Inspector again when Enter on a region asks for it", async () => {
    const { user, toolbar } = await pageView();
    await user.click(within(toolbar()).getByRole("button", { name: "Inspector panel" }));
    expect(shell()).toHaveAttribute("data-inspector-hidden");
    const region = screen.getByRole("button", { name: "Item table, row 4, page 1" });
    act(() => region.focus());
    await user.keyboard("{Enter}");
    expect(shell()).not.toHaveAttribute("data-inspector-hidden");
  });

  it("starts with the panels the person left hidden", async () => {
    const first = await pageView();
    await first.user.click(within(first.toolbar()).getByRole("button", { name: "Focus mode" }));
    expect(shell()).toHaveAttribute("data-tools-hidden");
    cleanup();
    // The page view choice and the panels were kept (both are per user, in this browser).
    await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    expect(shell()).toHaveAttribute("data-tools-hidden");
    expect(shell()).toHaveAttribute("data-inspector-hidden");
  });

  it("has no panel toggles in the classic canvas or on a narrow screen", async () => {
    const { user } = await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    expect(shell()).not.toHaveAttribute("data-tools-hidden");
    await user.click(within(view()).getByRole("button", { name: "Page view" }));
    await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    cleanup();
    setViewport(700);
    await setupTemplates(`${EDITOR}/q1`, { world: world() });
    await ready();
    await screen.findByRole("button", { name: "Item table, row 4, page 1" });
    expect(screen.queryByRole("button", { name: "Tools panel" })).toBeNull();
    expect(shell()).not.toHaveAttribute("data-tools-hidden");
  });

});
