/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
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
import { chooseOption, optionLabels } from "../../../test/select";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { presetConfig } from "../template-customization";
import type { TemplateItem } from "./template-model";

vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

const drawn = vi.mocked(renderDocumentPdf);
const pdf = () => new Blob(["%PDF-1.7"], { type: "application/pdf" });

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  drawn.mockReset();
  drawn.mockImplementation(async () => pdf());
  setViewport(1200);
  localStorage.clear();
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const STARTER_NAMES = [
  "Classic Corporate",
  "Subcontracting & BOQ",
  "Modern Agency",
  "Clean Minimal",
  "Official Letterhead",
];
const siteQuote = templateItem("q1", "Site quote", "quote", "construction_subcontractor");
const plainQuote = templateItem("q2", "Plain quote", "quote", "clean_minimal");
const siteInvoice = templateItem(
  "i1",
  "Site invoice",
  "invoice",
  "classic_corporate",
  { accentColor: "#112233", showSubtotal: false, hideTableHeaders: true },
  "classic_corporate",
);

type Meta = Record<string, unknown>;
const row = (kind: "quote" | "invoice", meta: Meta = {}, extra: Meta = {}) => ({
  id: 8,
  org_id: 21,
  kind,
  reference: "DOC-8",
  recipient: "Client Eight",
  status: "draft",
  issue_date: "2026-10-27",
  currency: "AED",
  items_json: "[]",
  meta_json: meta,
  ...extra,
});

/** Mocks one saved document; `saves` collects what the editor sends. */
function savedDocument(doc: ReturnType<typeof row>) {
  const saves: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () => HttpResponse.json(doc)),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind: doc.kind,
        status: "draft",
        allowed: [],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      saves.push(body);
      return HttpResponse.json({ ...doc, ...body, updated_at: "v2" });
    }),
  );
  return saves;
}

/** A new document: `saves` collects the first save. */
function newDocument(kind: "quote" | "invoice") {
  const saves: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({
        kind,
        status: "draft",
        allowed: [],
        money_locked: false,
        can_record_payment: false,
      }),
    ),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      saves.push(body);
      return HttpResponse.json({ ...row(kind), ...body, updated_at: "v1" });
    }),
  );
  return saves;
}

const designSelect = () => screen.findByRole("combobox", { name: "Document design" });
const worldWith = (items: TemplateItem[], defaults = {}, extra = {}) =>
  templateWorld(libraryWith(items, defaults), extra);
const metaOf = (saves: Record<string, unknown>[]) =>
  saves.at(-1)?.meta_json as Record<string, unknown>;

test("lists the organization's templates for this kind, then the starters, and nothing of the other kind", async () => {
  savedDocument(row("quote"));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", {
    world: worldWith([siteQuote, plainQuote, siteInvoice]),
  });
  const select = await designSelect();
  expect(await optionLabels(user, select)).toEqual([
    "Default design",
    "Site quote",
    "Plain quote",
    ...STARTER_NAMES,
  ]);
  // The groups are named on the options, and are searchable.
  await user.click(select);
  const listbox = await screen.findByRole("listbox");
  expect(within(listbox).getAllByText("Your templates")).toHaveLength(2);
  expect(within(listbox).getAllByText("Starters")).toHaveLength(5);
});

test("an invoice lists invoice templates only", async () => {
  savedDocument(row("invoice"));
  const { user } = await setupTemplates("/org/21/invoices/8/edit", {
    world: worldWith([siteQuote, siteInvoice]),
  });
  expect(await optionLabels(user, await designSelect())).toEqual([
    "Default design",
    "Site invoice",
    ...STARTER_NAMES,
  ]);
});

test("a document with no saved design says Default design and stores nothing until one is chosen", async () => {
  const saves = savedDocument(row("quote", { keep: true }));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  expect(await designSelect()).toHaveValue("Default design");
  expect(screen.queryByRole("button", { name: "Reset to template" })).toBeNull();
  await user.type(screen.getByLabelText("Notes"), "x");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).toMatchObject({ keep: true, template_customization: null });
  expect(metaOf(saves)).not.toHaveProperty("template_ref");
});

test("choosing a template copies its full design, layout, flags and reference into the document", async () => {
  const saves = savedDocument(row("invoice", { keep: true }));
  const { user } = await setupTemplates("/org/21/invoices/8/edit", {
    world: worldWith([siteInvoice]),
  });
  const select = await designSelect();
  await chooseOption(user, select, "Site invoice");
  expect(select).toHaveValue("Site invoice");
  // Nothing is saved by choosing.
  expect(saves).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  const body = saves[0]!;
  expect(body.pdf_layout).toBe("classic_corporate");
  expect(metaOf(saves)).toMatchObject({
    keep: true,
    template_ref: "i1",
    // The document-level copies the sample preview and the PDF read.
    show_subtotal: false,
    hide_table_headers: true,
    template_customization: {
      presetId: "classic_corporate",
      accentColor: "#112233",
      showSubtotal: false,
      hideTableHeaders: true,
      documentTitle: "TAX INVOICE",
      blockOrder: expect.any(Array),
      tableHeaderStyle: "solid",
    },
  });
});

test("choosing a starter leaves the layout alone unless the starter implies one, and stamps no template reference", async () => {
  const saves = savedDocument(row("quote", { template_ref: "gone" }, { pdf_layout: "compact_clean" }));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  const select = await designSelect();
  await chooseOption(user, select, "Clean Minimal");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
  expect(metaOf(saves)).not.toHaveProperty("template_ref");
  expect(metaOf(saves)).toMatchObject({ template_customization: { presetId: "clean_minimal" } });

  await chooseOption(user, select, "Official Letterhead");
  await waitFor(() => expect(select).toHaveValue("Official Letterhead"));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(2));
  expect(saves[1]!.pdf_layout).toBe("letterhead");
});

test("a design saved before templates were remembered reads as Custom for this document", async () => {
  savedDocument(
    row("quote", { template_customization: { accentColor: "#123456", documentTitle: "OFFER" } }),
  );
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  expect(await designSelect()).toHaveValue("Custom for this document");
  // No starter or template to go back to: nothing to reset.
  expect(screen.queryByRole("button", { name: "Reset to template" })).toBeNull();
});

test("a stored design equal to its template or to a starter is named; one that differs is custom", async () => {
  const site = presetConfig("construction_subcontractor", "quote")!;
  savedDocument(row("quote", { template_ref: "q1", template_customization: site }));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  expect(await designSelect()).toHaveValue("Site quote");
  cleanup();
  server.resetHandlers();

  savedDocument(row("quote", { template_customization: presetConfig("clean_minimal", "quote") }));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  expect(await designSelect()).toHaveValue("Clean Minimal");
  cleanup();
  server.resetHandlers();

  // The template was edited after this document copied it: the document keeps its copy and says so.
  savedDocument(row("quote", { template_ref: "q1", template_customization: site }));
  const edited = templateItem("q1", "Site quote", "quote", "construction_subcontractor", {
    accentColor: "#998877",
  });
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([edited]) });
  expect(await designSelect()).toHaveValue("Custom for this document");
  expect(screen.getByRole("button", { name: "Reset to template" })).toBeVisible();
});

test("Reset to template asks first, then copies the referenced template back", async () => {
  const site = presetConfig("construction_subcontractor", "quote")!;
  const saves = savedDocument(
    row("quote", { template_ref: "q1", template_customization: { ...site, accentColor: "#123456" } }),
  );
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  const select = await designSelect();
  expect(select).toHaveValue("Custom for this document");
  await user.click(screen.getByRole("button", { name: "Reset to template" }));
  const prompt = await screen.findByRole("alertdialog", { name: "Reset this document's design?" });
  expect(prompt).toHaveTextContent('"Site quote"');
  // Cancelling changes nothing.
  await user.click(within(prompt).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(select).toHaveValue("Custom for this document");
  await user.click(screen.getByRole("button", { name: "Reset to template" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reset design" }),
  );
  await waitFor(() => expect(select).toHaveValue("Site quote"));
  expect(screen.queryByRole("button", { name: "Reset to template" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).toMatchObject({
    template_ref: "q1",
    template_customization: { accentColor: site.accentColor },
  });
});

test("an older design with only a starter behind it resets to that starter", async () => {
  savedDocument(
    row("quote", {
      template_customization: { ...presetConfig("classic_corporate", "quote"), accentColor: "#123456" },
    }),
  );
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  const select = await designSelect();
  expect(select).toHaveValue("Custom for this document");
  await user.click(screen.getByRole("button", { name: "Reset to template" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reset design" }),
  );
  await waitFor(() => expect(select).toHaveValue("Classic Corporate"));
});

test("Customise this document: a local draft with a live preview, Apply copies it, Cancel asks when there are edits", async () => {
  const saves = savedDocument(row("quote", { keep: true }));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  const select = await designSelect();
  await user.click(screen.getByRole("button", { name: "Customise this document" }));
  const dialog = await screen.findByRole("dialog", { name: "Customise this document" });
  // The shared panel, and the real PDF preview beside it.
  expect(await screen.findByTitle("Template preview (sample data)")).toBeVisible();
  const apply = within(dialog).getByRole("button", { name: "Apply to this document" });
  expect(apply).toBeDisabled();
  await user.click(within(dialog).getByRole("button", { name: "Header" }));
  const title = within(dialog).getByLabelText("Document title");
  await user.clear(title);
  await user.type(title, "PROFORMA");
  expect(apply).toBeEnabled();
  await waitFor(() =>
    expect(JSON.stringify(drawn.mock.calls.at(-1)![0])).toContain("PROFORMA"),
  );

  // Cancel with edits asks first; Keep editing stays.
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  const prompt = await screen.findByRole("alertdialog", { name: "Discard changes?" });
  await user.click(within(prompt).getByRole("button", { name: "Keep editing" }));
  expect(screen.getByRole("dialog", { name: "Customise this document" })).toBeVisible();
  // Discard closes without touching the document.
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await user.click(
    within(await screen.findByRole("alertdialog", { name: "Discard changes?" })).getByRole("button", {
      name: "Discard",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(select).toHaveValue("Default design");

  // Apply: the design and the layout chosen in the Page section go into the document, nothing is saved yet.
  await user.click(screen.getByRole("button", { name: "Customise this document" }));
  const again = await screen.findByRole("dialog", { name: "Customise this document" });
  await user.click(within(again).getByRole("button", { name: "Header" }));
  const retitle = within(again).getByLabelText("Document title");
  await user.clear(retitle);
  await user.type(retitle, "PROFORMA");
  await user.click(within(again).getByRole("button", { name: "Page" }));
  await chooseOption(user, within(again).getByLabelText("Paper and margins"), "Compact");
  await user.click(within(again).getByRole("button", { name: "Apply to this document" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saves).toHaveLength(0);
  expect(select).toHaveValue("Custom for this document");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
  expect(metaOf(saves)).toMatchObject({
    keep: true,
    show_subtotal: true,
    template_customization: { documentTitle: "PROFORMA" },
  });
  expect(metaOf(saves)).not.toHaveProperty("template_ref");
});

test("customising a document that came from a template keeps the reference and reads as custom", async () => {
  const site = presetConfig("construction_subcontractor", "quote")!;
  const saves = savedDocument(row("quote", { template_ref: "q1", template_customization: site }));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  const select = await designSelect();
  expect(select).toHaveValue("Site quote");
  await user.click(screen.getByRole("button", { name: "Customise this document" }));
  const dialog = await screen.findByRole("dialog", { name: "Customise this document" });
  await user.click(within(dialog).getByRole("button", { name: "Totals" }));
  await user.click(within(dialog).getByLabelText("Subtotal line"));
  await user.click(within(dialog).getByRole("button", { name: "Apply to this document" }));
  await waitFor(() => expect(select).toHaveValue("Custom for this document"));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).toMatchObject({
    template_ref: "q1",
    show_subtotal: !site.showSubtotal,
    template_customization: { showSubtotal: !site.showSubtotal },
  });
});

test("on a narrow screen the preview opens from a button instead of sitting beside the settings", async () => {
  setViewport(800);
  savedDocument(row("quote"));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  await designSelect();
  await user.click(screen.getByRole("button", { name: "Customise this document" }));
  const dialog = await screen.findByRole("dialog", { name: "Customise this document" });
  expect(screen.queryByTitle("Template preview (sample data)")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Preview" }));
  expect(await screen.findByTitle("Template preview (sample data)")).toBeVisible();
});

test("Manage templates leads to the library of the document's kind", async () => {
  savedDocument(row("invoice"));
  await setupTemplates("/org/21/invoices/8/edit", { world: worldWith([]) });
  await designSelect();
  expect(screen.getByRole("link", { name: "Manage templates" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates?kind=invoice",
  );
});

test("a viewer sees the design but can change nothing", async () => {
  savedDocument(row("quote", { template_ref: "q1", template_customization: presetConfig("construction_subcontractor", "quote") }));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]), role: "viewer" });
  const select = await designSelect();
  expect(select).toHaveValue("Site quote");
  expect(select).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Customise this document" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reset to template" })).toBeNull();
  expect(screen.getByRole("link", { name: "Manage templates" })).toBeVisible();
});

test("a new document starts from the organization's default template, copied in", async () => {
  const saves = newDocument("invoice");
  const world = worldWith([siteInvoice], { invoice: "i1" }, { default_pdf_template: "compact_clean" });
  const { user } = await setupTemplates("/org/21/invoices/new?clientId=4", { world });
  const select = await designSelect();
  expect(select).toHaveValue("Site invoice");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  // The template's own layout wins over the organization default.
  expect(saves[0]!.pdf_layout).toBe("classic_corporate");
  expect(metaOf(saves)).toMatchObject({
    template_ref: "i1",
    show_subtotal: false,
    hide_table_headers: true,
    template_customization: { accentColor: "#112233", presetId: "classic_corporate" },
  });
});

test("a default template without a layout keeps the organization's default layout", async () => {
  const saves = newDocument("quote");
  const world = worldWith([plainQuote], { quote: "q2" }, { default_pdf_template: "compact_clean" });
  const { user } = await setupTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Plain quote");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
});

test("characterisation: an organization without a default template creates the same document as before", async () => {
  const saves = newDocument("quote");
  // Templates exist but none is the default; the page layout default still applies.
  const world = worldWith([siteQuote], {}, { default_pdf_template: "compact_clean" });
  const { user } = await setupTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Default design");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
  const meta = metaOf(saves);
  expect(meta.template_customization).toBeNull();
  expect(meta).not.toHaveProperty("template_ref");
  // Quotes keep their own subtotal default; nothing was copied from a template.
  expect(meta).toMatchObject({ show_subtotal: false, hide_table_headers: false });
});

test("characterisation: an organization with no library at all keeps the plain default", async () => {
  const saves = newDocument("invoice");
  const { user } = await setupTemplates("/org/21/invoices/new?clientId=4", {});
  expect(await designSelect()).toHaveValue("Default design");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("letterhead");
  expect(metaOf(saves).template_customization).toBeNull();
  expect(metaOf(saves)).toMatchObject({ show_subtotal: true, hide_table_headers: false });
});
