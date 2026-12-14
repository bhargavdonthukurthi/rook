/* eslint-disable local/feature-policy -- the tests compare user-chosen document colours (user data, not theme colours) */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../../test/identity-fixtures";
import { coreClient } from "../../../test/core-fixtures";
import {
  FULL_DOCUMENT_MODULES,
  libraryWith,
  progressiveTemplateWorld,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
} from "../../../test/template-fixtures";
import { chooseOption, optionLabels } from "../../../test/select";
import { LAYOUT_SNAPSHOT_KEY, layoutSnapshot } from "./document-design";
import {
  applyTemplateToDocument,
  createTemplate,
  designById,
  designSchema,
  designsForKind,
  type TemplateItem,
} from "./template-model";
import { TOO_LARGE_NOTICE } from "./document-design-row";

vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  setViewport(1200);
  localStorage.clear();
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const names = (kind: "quote" | "invoice" | "letter") => designsForKind(kind).map((d) => d.name);
const QUOTE_DESIGNS = names("quote");
const INVOICE_DESIGNS = names("invoice");
const LETTER_DESIGNS = names("letter").map((n) => (n === "Blank" ? "Blank letter" : n));

const siteQuote = templateItem("q1", "Site quote", "quote", "boq_quote");
const plainQuote = templateItem("q2", "Plain quote", "quote", "proposal");
const siteInvoice = templateItem("i1", "Site invoice", "invoice", "commercial_invoice");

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
  progressiveTemplateWorld(libraryWith(items, defaults), extra);
const openDesignTemplates = (
  path: string,
  options: Parameters<typeof setupTemplates>[1] = {},
) =>
  setupTemplates(path, {
    modules: FULL_DOCUMENT_MODULES,
    world: worldWith([]),
    ...options,
  });
const metaOf = (saves: Record<string, unknown>[]) =>
  saves.at(-1)?.meta_json as Record<string, unknown>;
const snapshotOf = (saves: Record<string, unknown>[]) =>
  metaOf(saves)[LAYOUT_SNAPSHOT_KEY] as { kind: string; brandConfig: { accentColor: string } };

/** What a document keeps of a template or design it took. */
function taken(source: TemplateItem | string, kind: "quote" | "invoice") {
  const applied = applyTemplateToDocument(
    typeof source === "string" ? designById(source)! : source,
    kind,
  );
  return {
    template_layout_v2: layoutSnapshot(applied.layoutSchemaV2),
    template_customization: applied.config,
    ...(applied.templateRef ? { template_ref: applied.templateRef } : {}),
  };
}

test("lists the organization's templates for this kind, then the designs; a quote also offers letters; nothing of another kind", async () => {
  savedDocument(row("quote"));
  const { user } = await openDesignTemplates("/org/21/quotes/8/edit", {
    world: worldWith([siteQuote, plainQuote, siteInvoice]),
  });
  const select = await designSelect();
  expect(await optionLabels(user, select)).toEqual([
    "Default design",
    "Site quote",
    "Plain quote",
    ...QUOTE_DESIGNS,
    ...LETTER_DESIGNS,
  ]);
  await user.click(select);
  const listbox = await screen.findByRole("listbox");
  expect(within(listbox).getAllByText("Your templates")).toHaveLength(2);
  expect(within(listbox).getAllByText("Designs")).toHaveLength(QUOTE_DESIGNS.length);
  expect(within(listbox).getAllByText("Letters and agreements")).toHaveLength(LETTER_DESIGNS.length);
  // no old wording
  expect(within(listbox).queryByText(/starter|preset/i)).toBeNull();
});

test("an invoice lists invoice templates and designs only", async () => {
  savedDocument(row("invoice"));
  const { user } = await openDesignTemplates("/org/21/invoices/8/edit", {
    world: worldWith([siteQuote, siteInvoice]),
  });
  expect(await optionLabels(user, await designSelect())).toEqual([
    "Default design",
    "Site invoice",
    ...INVOICE_DESIGNS,
  ]);
});

test("the design is the only design control: no customise, reset or page layout controls", async () => {
  savedDocument(row("quote", { ...taken("quotation", "quote") }));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  await designSelect();
  expect(screen.queryByRole("button", { name: /customise/i })).toBeNull();
  expect(screen.queryByRole("button", { name: /reset/i })).toBeNull();
  expect(screen.queryByText(/page layout/i)).toBeNull();
  expect(screen.queryByText(/starter|preset/i)).toBeNull();
});

test("a document with no saved design says Default design and stores nothing until one is chosen", async () => {
  const saves = savedDocument(row("quote", { keep: true }));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  expect(await designSelect()).toHaveValue("Default design");
  await user.type(screen.getByLabelText("Notes"), "x");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).toMatchObject({ keep: true, template_customization: null });
  expect(metaOf(saves)).not.toHaveProperty("template_ref");
  expect(metaOf(saves)).not.toHaveProperty(LAYOUT_SNAPSHOT_KEY);
});

test("choosing a template copies its canvas, flags and reference into the document", async () => {
  const saves = savedDocument(row("invoice", { keep: true }));
  const { user } = await openDesignTemplates("/org/21/invoices/8/edit", {
    world: worldWith([siteInvoice]),
  });
  const select = await designSelect();
  await chooseOption(user, select, "Site invoice");
  expect(select).toHaveValue("Site invoice");
  // Nothing is saved by choosing.
  expect(saves).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).toMatchObject({
    keep: true,
    template_ref: "i1",
    show_subtotal: true,
    hide_table_headers: false,
    template_customization: { documentTitle: "INVOICE", blockOrder: expect.any(Array), tableHeaderStyle: "subtle" },
  });
  expect(snapshotOf(saves).kind).toBe("tax_invoice");
  expect(snapshotOf(saves)).toEqual(taken(siteInvoice, "invoice").template_layout_v2);
});

test("choosing a design copies its canvas and stamps no template reference", async () => {
  const saves = savedDocument(
    row("quote", { template_ref: "gone" }, { pdf_layout: "compact_clean" }),
  );
  const { user } = await openDesignTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  const select = await designSelect();
  await chooseOption(user, select, "Proposal");
  expect(select).toHaveValue("Proposal");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  // The page layout is left alone.
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
  expect(metaOf(saves)).not.toHaveProperty("template_ref");
  expect(metaOf(saves)).toMatchObject({ template_customization: { presetId: "proposal" } });
  expect(snapshotOf(saves)).toEqual(layoutSnapshot(designSchema("proposal")));
  // a quote can take a letter design too
  await chooseOption(user, select, "Offer letter");
  await waitFor(() => expect(select).toHaveValue("Offer letter"));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(2));
  expect(snapshotOf(saves).kind).toBe("offer_letter");
});

test("a design that asks for the letterhead page sets the page layout", async () => {
  const schema = designSchema("quotation");
  schema.pageConfig.isPreprintedLetterhead = true;
  const letterhead = {
    ...createTemplate("Letterhead", "quote", "quotation", { id: "lh", layoutSchemaV2: schema }),
  };
  const saves = savedDocument(row("quote", {}, { pdf_layout: "modern" }));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([letterhead]) });
  await chooseOption(user, await designSelect(), "Letterhead");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("letterhead");
});

test("a design saved without any template reference reads as the earlier version of nothing known", async () => {
  savedDocument(
    row("quote", {
      template_layout_v2: layoutSnapshot(designSchema("noc_letter")),
      template_customization: { accentColor: "#123456" },
    }),
  );
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  expect(await designSelect()).toHaveValue("Earlier version of a design");
});

test("a stored canvas equal to its template or to a design is named; one that differs is an earlier version", async () => {
  savedDocument(row("quote", taken(siteQuote, "quote")));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]) });
  expect(await designSelect()).toHaveValue("Site quote");
  cleanup();
  server.resetHandlers();

  savedDocument(row("quote", taken("proposal", "quote")));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([]) });
  expect(await designSelect()).toHaveValue("Proposal");
  cleanup();
  server.resetHandlers();

  // The template was edited after this document copied it: the document keeps its copy and says so.
  savedDocument(row("quote", taken(siteQuote, "quote")));
  const edited = { ...siteQuote, layoutSchemaV2: designSchema("quotation") };
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([edited]) });
  expect(await designSelect()).toHaveValue("Earlier version of a design: Site quote");
});

test("a design too large to attach is said so, and the document keeps its layout", async () => {
  const big = designSchema("quotation");
  big.rows.push({
    id: "row_big",
    visible: true,
    columns: [
      {
        id: "col_big",
        widthPct: 100,
        block: { type: "rich_text_section", id: "rich_text_big", contentHtml: `<p>${"x".repeat(9500)}</p>` },
      },
    ],
  });
  const large = createTemplate("Large", "quote", "quotation", { id: "big", layoutSchemaV2: big });
  const saves = savedDocument(row("quote"));
  const { user } = await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([large]) });
  await chooseOption(user, await designSelect(), "Large");
  expect(await screen.findByText(TOO_LARGE_NOTICE)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).not.toHaveProperty(LAYOUT_SNAPSHOT_KEY);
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
  savedDocument(row("quote", taken(siteQuote, "quote")));
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([siteQuote]), role: "viewer" });
  const select = await designSelect();
  expect(select).toHaveValue("Site quote");
  expect(select).toBeDisabled();
  expect(screen.getByRole("link", { name: "Manage templates" })).toBeVisible();
});

test("a new document starts from the organization's default template, copied in", async () => {
  const saves = newDocument("invoice");
  const world = worldWith([siteInvoice], { invoice: "i1" }, { default_pdf_template: "compact_clean" });
  const { user } = await setupTemplates("/org/21/invoices/new?clientId=4", { world });
  const select = await designSelect();
  expect(select).toHaveValue("Site invoice");
  const saveDraft = screen.getByRole("button", { name: "Save draft" });
  await waitFor(() => expect(saveDraft).toBeEnabled());
  await user.click(saveDraft);
  await waitFor(() => expect(saves).toHaveLength(1));
  // The template does not ask for a page layout, so the organization default applies.
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
  expect(metaOf(saves)).toMatchObject({ template_ref: "i1", show_subtotal: true });
  expect(snapshotOf(saves)).toEqual(taken(siteInvoice, "invoice").template_layout_v2);
});

test("a new document without a default template starts from the built-in design of its kind in the brand colour", async () => {
  const saves = newDocument("quote");
  const world = worldWith([siteQuote], {}, { default_pdf_template: "compact_clean", brand_color: "0F3284" });
  const { user } = await setupTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Quotation");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("compact_clean");
  const meta = metaOf(saves);
  expect(meta).not.toHaveProperty("template_ref");
  expect(meta).toMatchObject({ template_customization: { presetId: "quotation" } });
  expect(snapshotOf(saves).kind).toBe("quote");
  expect(snapshotOf(saves).brandConfig.accentColor.toUpperCase()).toBe("#0F3284");
});

/** A quote design that a document cannot keep a copy of (over the 9 KB snapshot cap). */
function largeQuote(id: string, name: string, text = 9500): TemplateItem {
  const big = designSchema("quotation");
  big.rows.push({
    id: "row_big",
    visible: true,
    columns: [
      {
        id: "col_big",
        widthPct: 100,
        block: { type: "rich_text_section", id: "rich_text_big", contentHtml: `<p>${"x".repeat(text)}</p>` },
      },
    ],
  });
  return createTemplate(name, "quote", "quotation", { id, layoutSchemaV2: big });
}

test("a new document that starts from a default template too large to keep says so instead of silently printing the standard layout", async () => {
  const saves = newDocument("quote");
  const world = worldWith([largeQuote("big", "Large")], { quote: "big" });
  const { user } = await setupTemplates("/org/21/quotes/new?clientId=4", { world });
  await designSelect();
  expect(await screen.findByText(TOO_LARGE_NOTICE)).toBeVisible();
  expect(TOO_LARGE_NOTICE).toBe(
    "Documents cannot keep a copy of this design: they will print the standard layout. Remove blocks or shorten text.",
  );
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(metaOf(saves)).not.toHaveProperty(LAYOUT_SNAPSHOT_KEY);
  expect(metaOf(saves)).toMatchObject({ template_ref: "big" });
});

test("no notice when the default template fits, or when the document keeps its own design", async () => {
  newDocument("quote");
  const fits = worldWith([plainQuote], { quote: "q2" });
  await setupTemplates("/org/21/quotes/new?clientId=4", { world: fits });
  expect(await designSelect()).toHaveValue("Plain quote");
  expect(screen.queryByText(TOO_LARGE_NOTICE)).toBeNull();
  cleanup();
  // A saved document that holds its own design: the template it came from has since grown, which changes nothing for it.
  const large = largeQuote("q1", "Site quote");
  savedDocument(
    row("quote", { template_ref: "q1", ...taken(siteQuote, "quote") }),
  );
  await setupTemplates("/org/21/quotes/8/edit", { world: worldWith([large]) });
  await designSelect();
  expect(screen.queryByText(TOO_LARGE_NOTICE)).toBeNull();
});

test("a saved document using a previously valid template retains its selection even when capabilities change", async () => {
  savedDocument(row("quote", taken(siteQuote, "quote")));
  const world = progressiveTemplateWorld(libraryWith([siteQuote]));
  world.meta = { unknown: { keep: 1 } };
  await setupTemplates("/org/21/quotes/8/edit", {
    world,
    modules: ["clients", "quotes"],
  });
  expect(await designSelect()).toHaveValue("Site quote");
});

test("an organization with no library at all starts an invoice from the Tax invoice design", async () => {
  const saves = newDocument("invoice");
  const { user } = await openDesignTemplates("/org/21/invoices/new?clientId=4", {});
  expect(await designSelect()).toHaveValue("Tax invoice");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]!.pdf_layout).toBe("letterhead");
  expect(snapshotOf(saves).kind).toBe("tax_invoice");
  expect(metaOf(saves)).toMatchObject({ show_subtotal: true, hide_table_headers: false });
});


test("waits for a linked customer before saving a new document", async () => {
  const saves = newDocument("invoice");
  const { user, router, queryClient } = await setupTemplates("/org/21/invoices", { world: worldWith([siteInvoice], { invoice: "i1" }) });
  await screen.findByRole("heading", { name: "Invoices" });
  queryClient.removeQueries({ predicate: (query) => query.queryKey.includes("clients") });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  server.use(http.get(`${base}/organizations/:id/clients/search`, async () => {
    await gate;
    return HttpResponse.json({ data: [coreClient], total: 1, limit: 1, offset: 0 });
  }));
  await act(async () => { void router.navigate("/org/21/invoices/new?clientId=4"); });
  const save = await screen.findByRole("button", { name: "Save draft" });
  expect(save).toBeDisabled();
  expect(screen.getAllByText("Loading selected client…").length).toBeGreaterThan(0);
  await act(async () => release());
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0]).toMatchObject({ client_id: 4 });
});
