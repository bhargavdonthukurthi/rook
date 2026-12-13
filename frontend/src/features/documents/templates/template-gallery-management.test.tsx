/* eslint-disable local/feature-policy -- the tests compare user-chosen document colours (user data, not theme colours) */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  FULL_DOCUMENT_MODULES,
  libraryWith,
  progressiveTemplateWorld,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import { createDocumentPdf } from "../pdf";
import { designsForKind, type TemplateItem } from "./template-model";
import { templateToFile } from "./template-import-export";
import { resetThumbnails } from "./use-template-thumbnail";

vi.mock("../pdf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pdf")>()),
  createDocumentPdf: vi.fn(),
}));
const pdfPage = {
  getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
  render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
  cleanup: vi.fn(),
};
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({ getPage: async () => pdfPage }),
    destroy: async () => undefined,
  }),
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "pdf.worker.js" }));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const GALLERY = "/org/21/documents/templates";
const standard = templateItem("q1", "Standard quote", "quote", "quotation");
const site = { ...templateItem("q2", "Site quote", "quote", "boq_quote"), updatedAt: "2026-10-05T00:00:00.000Z" };
const alpha = { ...templateItem("q3", "alpha quote", "quote", "quotation"), updatedAt: "2026-10-09T00:00:00.000Z" };
const invoice = templateItem("i1", "Standard invoice", "invoice", "tax_invoice");
const world = (items: TemplateItem[] = [standard, site, alpha, invoice]) =>
  progressiveTemplateWorld(libraryWith(items, { quote: "q1" }));
const titles = () => screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
const ownTitles = () => titles().filter((title) => !designsForKind("quote").some((d) => d.name === title));

/* ---------------------------------------------------------------- thumbnails */

class FakeObserver {
  static all: FakeObserver[] = [];
  nodes = new Set<Element>();
  constructor(readonly callback: IntersectionObserverCallback) {
    FakeObserver.all.push(this);
  }
  observe(node: Element) {
    this.nodes.add(node);
  }
  disconnect() {
    this.nodes.clear();
  }
  unobserve() {}
  takeRecords() {
    return [];
  }
}
/** Shows the cards whose picture box holds the given text (a card's own heading), and hides the rest. */
function showCards(...names: string[]) {
  act(() => {
    for (const observer of FakeObserver.all)
      for (const node of observer.nodes) {
        const card = node.closest("article");
        const name = card?.querySelector("h3")?.textContent ?? "";
        observer.callback(
          [{ target: node, isIntersecting: names.includes(name) } as IntersectionObserverEntry],
          observer as unknown as IntersectionObserver,
        );
      }
  });
}

let urls: ReturnType<typeof stubObjectUrls>;
beforeEach(() => {
  resetThumbnails();
  FakeObserver.all = [];
  urls = stubObjectUrls();
  vi.mocked(createDocumentPdf).mockReset();
  vi.mocked(createDocumentPdf).mockResolvedValue(
    { type: "application/pdf", size: 8, arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Blob,
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value(callback: BlobCallback) {
      callback({ type: "image/png", size: 3 } as unknown as Blob);
    },
  });
});

test("cards on screen show the real page as a picture; the others keep a skeleton in the same box", async () => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  await setupTemplates(GALLERY, { world: world() });
  await screen.findByText("Standard quote");
  const card = screen.getByRole("article", { name: "Standard quote" });
  const other = screen.getByRole("article", { name: "Site quote" });
  // Before anything is on screen: a reserved box with a skeleton, no picture, nothing drawn.
  expect(card.querySelector(".tpl-thumb")).not.toBeNull();
  expect(card.querySelector("img")).toBeNull();
  expect(createDocumentPdf).not.toHaveBeenCalled();
  showCards("Standard quote", "Proposal");
  const picture = await within(card).findByRole("img", { name: "Preview of Standard quote" });
  expect(picture).toHaveAttribute("src", expect.stringMatching(/^blob:/));
  // A starter gets its picture the same way (its alt text says "(starter)" so it differs from a template of the same name); the card that is not on screen is not drawn.
  expect(await within(screen.getByRole("article", { name: "Proposal" })).findByRole("img", { name: "Preview of Proposal (starter)" })).toBeVisible();
  expect(other.querySelector("img")).toBeNull();
  expect(other.querySelector(".tpl-thumb")).not.toBeNull();
  expect(vi.mocked(createDocumentPdf)).toHaveBeenCalledTimes(2);
  // The sample document is drawn for the real engine with the organization's own name.
  expect(vi.mocked(createDocumentPdf).mock.calls[0]![0]).toMatchObject({ name: "Alpha Trading" });
});

test("with a picture the trait lines fold into a Details disclosure; without one they are listed as before", async () => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  const { user } = await setupTemplates(GALLERY, { world: world() });
  await screen.findByText("Standard quote");
  const card = screen.getByRole("article", { name: "Standard quote" });
  showCards("Standard quote");
  await within(card).findByRole("img");
  const summary = within(card).getByText("Details");
  expect(within(card).getByText(/^Contains: Company header/)).not.toBeVisible();
  await user.click(summary);
  expect(within(card).getByText(/^Contains: Company header/)).toBeVisible();
  expect(within(card).getByText("Accent colour #1E3A8A")).toBeVisible();
});

test("a page that cannot be drawn leaves the plain text card", async () => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.mocked(createDocumentPdf).mockRejectedValue(new Error("no"));
  await setupTemplates(GALLERY, { world: world() });
  await screen.findByText("Standard quote");
  const card = screen.getByRole("article", { name: "Standard quote" });
  showCards("Standard quote");
  await waitFor(() => expect(card.querySelector(".tpl-thumb")).toBeNull());
  expect(within(card).queryByText("Details")).toBeNull();
  expect(within(card).getByText(/^Contains: Company header/)).toBeVisible();
  expect(card.querySelector("img")).toBeNull();
  expect(urls.create).not.toHaveBeenCalled();
});

test("a card that needs repair has no picture", async () => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  const broken = templateWorld(libraryWith([standard]));
  broken.rows = [...broken.rows, { ...broken.rows[0]!, id: "bad", name: "Broken one", schema: {}, legacy: null }];
  await setupTemplates(GALLERY, { world: broken });
  const card = await screen.findByRole("article", { name: "Broken one" });
  expect(card.querySelector(".tpl-thumb")).toBeNull();
  expect(within(card).getByText("Needs repair")).toBeVisible();
});

/* ------------------------------------------------------------ search and sort */

test("search filters templates and starters by name, ignoring case, and can be cleared", async () => {
  const { user } = await setupTemplates(GALLERY, { world: world() });
  await screen.findByText("Standard quote");
  const search = screen.getByRole("searchbox", { name: "Search templates by name" });
  await user.type(search, "SITE");
  expect(ownTitles()).toEqual(["Site quote"]);
  await user.clear(search);
  await user.type(search, "propos");
  expect(titles()).toEqual(["Proposal"]);
  expect(screen.getByText("No templates of yours match this search.")).toBeVisible();
  await user.clear(search);
  await user.type(search, "zzzz");
  expect(await screen.findByText('No templates match "zzzz"')).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Starters" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  expect(search).toHaveValue("");
  expect(ownTitles()).toEqual(["Standard quote", "Site quote", "alpha quote"]);
});

test("sorting: default first (as created), name A to Z, recently changed", async () => {
  const { user } = await setupTemplates(GALLERY, {
    world: world(),
    modules: FULL_DOCUMENT_MODULES,
  });
  await screen.findByText("Standard quote");
  // The default first, then the others as they were created.
  expect(ownTitles()).toEqual(["Standard quote", "Site quote", "alpha quote"]);
  const sort = screen.getByRole("combobox", { name: /Sort by/ });
  await chooseOption(user, sort, "Name A to Z");
  expect(ownTitles()).toEqual(["alpha quote", "Site quote", "Standard quote"]);
  await chooseOption(user, sort, "Recently changed");
  // alpha (Oct 9), site (Oct 5), then standard (Oct 1).
  expect(ownTitles()).toEqual(["alpha quote", "Site quote", "Standard quote"]);
  await chooseOption(user, sort, "Default first");
  expect(ownTitles()).toEqual(["Standard quote", "Site quote", "alpha quote"]);
  // The starters keep their own order whatever the sort.
  expect(titles().slice(3)).toEqual(designsForKind("quote").map((d) => d.name));
});

/* ---------------------------------------------------------------------- usage */

test("own templates say how many documents were made from them when the server tells", async () => {
  const w = world();
  w.usage = { q1: 3, q2: 1 };
  await setupTemplates(GALLERY, { world: w });
  const card = await screen.findByRole("article", { name: "Standard quote" });
  expect(await within(card).findByText("Used by 3 documents")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Site quote" })).getByText("Used by 1 document")).toBeVisible();
  // A template nobody used is absent from the map and reads as 0; starters never show it.
  expect(within(screen.getByRole("article", { name: "alpha quote" })).getByText("Used by 0 documents")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Proposal" })).queryByText(/Used by/)).toBeNull();
});

test("an older server without the usage route shows nothing about usage", async () => {
  await setupTemplates(GALLERY, { world: world() });
  await screen.findByText("Standard quote");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText(/Used by/)).toBeNull();
});

test("the delete confirmation names the count when it is known", async () => {
  const w = world();
  w.usage = { q1: 3, q2: 1 };
  const { user } = await setupTemplates(GALLERY, { world: w });
  const card = await screen.findByRole("article", { name: "Standard quote" });
  await within(card).findByText("Used by 3 documents");
  await user.click(within(card).getByRole("button", { name: "Actions for Standard quote" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText(/3 documents were created from it; they keep their design\./)).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await user.click(within(screen.getByRole("article", { name: "Site quote" })).getByRole("button", { name: "Actions for Site quote" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  expect(await screen.findByText(/1 document was created from it; it keeps its design\./)).toBeVisible();
});

/* ------------------------------------------------------------- export, import */

function savedFile(user: Awaited<ReturnType<typeof setupTemplates>>["user"]) {
  void user;
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  const saved: string[] = [];
  return { saved, click };
}

test("Export downloads <name>.rook-template.json holding the design only", async () => {
  const { user } = await setupTemplates(GALLERY, { world: world() });
  const { saved } = savedFile(user);
  const card = await screen.findByRole("article", { name: "Site quote" });
  await user.click(within(card).getByRole("button", { name: "Actions for Site quote" }));
  await user.click(await screen.findByRole("menuitem", { name: "Export" }));
  await waitFor(() => expect(saved).toEqual(["Site quote.rook-template.json"]));
  const blob = (urls.create.mock.calls.at(-1) as unknown as [Blob])[0];
  const file = JSON.parse(await blob.text()) as Record<string, unknown>;
  expect(file).toMatchObject({ format: "rook-template", version: 1, kind: "quote", name: "Site quote", legacy: null });
  expect(JSON.stringify(file)).not.toContain('"q2"');
  expect(file).toEqual(JSON.parse(JSON.stringify(templateToFile(site))));
  vi.restoreAllMocks();
});

const upload = async (
  user: Awaited<ReturnType<typeof setupTemplates>>["user"],
  dialog: HTMLElement,
  content: string,
  name = "x.rook-template.json",
) => {
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File([content], name, { type: "application/json" }));
};
const openImport = async (user: Awaited<ReturnType<typeof setupTemplates>>["user"]) => {
  await user.click(await screen.findByRole("button", { name: "Import template" }));
  return screen.findByRole("dialog", { name: "Import template" });
};

test("Import creates a NEW template from a file, with a free name, and keeps the design", async () => {
  const w = world();
  const { user } = await setupTemplates(GALLERY, { world: w });
  await screen.findByText("Standard quote");
  const dialog = await openImport(user);
  const submit = within(dialog).getByRole("button", { name: "Import template" });
  expect(submit).toBeDisabled();
  await upload(user, dialog, JSON.stringify(templateToFile(site)));
  expect(await within(dialog).findByText(/Ready to import "Site quote" as a quote template\./)).toBeVisible();
  await user.click(submit);
  await waitFor(() => expect(w.library().items.some((item) => item.name === "Site quote (imported)")).toBe(true));
  const created = w.library().items.find((item) => item.name === "Site quote (imported)")!;
  expect(created.id).not.toBe("q2");
  expect(created.kind).toBe("quote");
  expect(created.layoutSchemaV2).toEqual(w.library().items.find((item) => item.id === "q2")!.layoutSchemaV2);
  // The request carries the design and no organization data from the file.
  const post = w.puts.find((put) => put.method === "POST")!;
  expect(post.body).toMatchObject({ kind: "quote", name: "Site quote (imported)" });
  expect(Object.keys(post.body).sort()).toEqual(["id", "kind", "name", "pdf_layout", "schema"]);
});

test("a template file from another organization imports under its own name when that is free", async () => {
  const w = world([standard]);
  const { user } = await setupTemplates(GALLERY, { world: w });
  await screen.findByText("Standard quote");
  const dialog = await openImport(user);
  await upload(user, dialog, JSON.stringify(templateToFile(site)));
  await user.click(within(dialog).getByRole("button", { name: "Import template" }));
  await waitFor(() => expect(w.library().items.map((item) => item.name)).toContain("Site quote"));
});

test("a second import of the same file gets (imported 2)", async () => {
  const w = world([standard, site, { ...alpha, name: "Site quote (imported)" }]);
  const { user } = await setupTemplates(GALLERY, { world: w });
  await screen.findByText("Standard quote");
  const dialog = await openImport(user);
  await upload(user, dialog, JSON.stringify(templateToFile(site)));
  await user.click(within(dialog).getByRole("button", { name: "Import template" }));
  await waitFor(() => expect(w.library().items.map((item) => item.name)).toContain("Site quote (imported 2)"));
});

test.each([
  ["not a template file", "hello", /This is not a Rook template file\./],
  ["broken JSON", '{"format":', /This is not a Rook template file\./],
  [
    "a newer version",
    JSON.stringify({ ...templateToFile(site), version: 9 }),
    /made by a newer version of Rook/,
  ],
  ["too large", "x".repeat(70 * 1024), /too large to be a template/],
  [
    "an unreadable design",
    JSON.stringify({ ...templateToFile(site), schema: { rows: 3 } }),
    /design in this file could not be read/,
  ],
])("a refused file (%s) is explained and nothing is saved", async (_name, content, message) => {
  const w = world();
  const { user } = await setupTemplates(GALLERY, { world: w });
  await screen.findByText("Standard quote");
  const dialog = await openImport(user);
  await upload(user, dialog, content);
  expect(await within(dialog).findByText(message)).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Import template" })).toBeDisabled();
  expect(w.puts).toHaveLength(0);
});

test("a template for a kind that is turned off is refused", async () => {
  const w = world();
  const { user } = await setupTemplates(GALLERY, { world: w, modules: ["quotes"] });
  await screen.findByText("Standard quote");
  const dialog = await openImport(user);
  await upload(user, dialog, JSON.stringify(templateToFile(invoice)));
  await user.click(await within(dialog).findByRole("button", { name: "Import template" }));
  expect(await within(dialog).findByText(/This template is for invoices, which are turned off/)).toBeVisible();
  expect(w.puts).toHaveLength(0);
});

test("only owners and admins see Import and Export", async () => {
  await setupTemplates(GALLERY, { world: world(), role: "viewer" });
  await screen.findByText("Standard quote");
  expect(screen.queryByRole("button", { name: "Import template" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Actions for Standard quote" })).toBeNull();
});
