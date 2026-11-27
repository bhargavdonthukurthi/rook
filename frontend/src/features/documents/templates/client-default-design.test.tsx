import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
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
import { chooseOption } from "../../../test/select";
import { CLIENT_DEFAULT_HINT } from "./document-design-row";
import type { TemplateItem } from "./template-model";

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

const orgQuote = templateItem("q1", "Org quote", "quote", "boq_quote");
const clientQuote = templateItem("q2", "Client quote", "quote", "proposal");
const clientInvoice = templateItem("i2", "Client invoice", "invoice", "commercial_invoice");
const otherClient = { ...coreClient, id: 5, name: "Other Client" };

function newDocument(kind: "quote" | "invoice") {
  const saves: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
    http.post(`${base}/organizations/21/documents`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      saves.push(body);
      return HttpResponse.json({ id: 8, org_id: 21, kind, status: "draft", ...body, updated_at: "v1" });
    }),
  );
  return saves;
}
const worldOf = (items: TemplateItem[], defaults = {}) =>
  progressiveTemplateWorld(libraryWith(items, defaults));
const openTemplates = (
  path: string,
  options: Parameters<typeof setupTemplates>[1] = {},
) =>
  setupTemplates(path, { modules: FULL_DOCUMENT_MODULES, ...options });
const designSelect = () => screen.findByRole("combobox", { name: "Document design" });
const refOf = (saves: Record<string, unknown>[]) =>
  (saves.at(-1)?.meta_json as Record<string, unknown>).template_ref;

test("the customer's default beats the organization's default for a new quote opened for that customer", async () => {
  const saves = newDocument("quote");
  const world = worldOf([orgQuote, clientQuote], { quote: "q1" });
  world.clientDefaults[4] = { quote: "q2" };
  const { user } = await openTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Client quote");
  expect(await screen.findByText(CLIENT_DEFAULT_HINT)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(refOf(saves)).toBe("q2");
});

test("only the default of this document's kind applies", async () => {
  const saves = newDocument("invoice");
  const world = worldOf([orgQuote, clientQuote, clientInvoice]);
  world.clientDefaults[4] = { quote: "q2", invoice: "i2" };
  const { user } = await openTemplates("/org/21/invoices/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Client invoice");
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(refOf(saves)).toBe("i2");
});

test("a customer without a default leaves today's behaviour: the organization's default, and no hint", async () => {
  newDocument("quote");
  const world = worldOf([orgQuote, clientQuote], { quote: "q1" });
  await openTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Org quote");
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
  expect(world.clientDefaultGets).toEqual([4]);
});

test("a default that points at a template that is gone (or of another kind) is ignored", async () => {
  newDocument("quote");
  const world = worldOf([orgQuote], { quote: "q1" });
  world.clientDefaults[4] = { quote: "missing" };
  await openTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Org quote");
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
});

test("no customer, no request for defaults", async () => {
  newDocument("quote");
  const world = worldOf([orgQuote, clientQuote], { quote: "q1" });
  world.clientDefaults[4] = { quote: "q2" };
  await openTemplates("/org/21/quotes/new", { world });
  expect(await designSelect()).toHaveValue("Org quote");
  expect(world.clientDefaultGets).toEqual([]);
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
});

test("a request for the defaults that fails never blocks the document", async () => {
  newDocument("quote");
  const world = worldOf([orgQuote, clientQuote], { quote: "q1" });
  world.clientDefaults[4] = { quote: "q2" };
  world.clientDefaultsStatus = 500;
  await openTemplates("/org/21/quotes/new?clientId=4", { world });
  expect(await designSelect()).toHaveValue("Org quote");
  expect(world.clientDefaultGets.length).toBeGreaterThan(0);
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
});

/** Opens a new quote with no customer and adds a second customer to the list. */
async function openWithTwoClients(world: ReturnType<typeof worldOf>) {
  newDocument("quote");
  const view = await openTemplates("/org/21/quotes/new", { world });
  server.use(
    http.get(`${base}/organizations/:id/clients`, () => HttpResponse.json([coreClient, otherClient])),
  );
  await view.queryClient.invalidateQueries({ predicate: (q) => q.queryKey.includes("clients") });
  return view;
}

test("disallowed progressive org/client default is skipped for new documents and falls back to Quotation", async () => {
  newDocument("quote");
  const world = progressiveTemplateWorld(libraryWith([orgQuote], { quote: "q1" }));
  world.meta = { unknown: { keep: 1 } };
  world.clientDefaults[4] = { quote: "q1" };
  await setupTemplates("/org/21/quotes/new?clientId=4", {
    world,
    modules: ["clients", "quotes"],
  });
  expect(await designSelect()).toHaveValue("Quotation");
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
});

test("picking a customer changes the design only until the person chose a design", async () => {
  const world = worldOf([orgQuote, clientQuote], { quote: "q1" });
  world.clientDefaults[4] = { quote: "q2" };
  const { user } = await openWithTwoClients(world);
  const design = await designSelect();
  expect(design).toHaveValue("Org quote");
  const pick = async (name: RegExp) => {
    await user.click(await screen.findByRole("combobox", { name: "Saved client" }));
    await user.click(await screen.findByRole("option", { name }));
  };
  // A customer with a default: the design follows, and says so.
  await pick(/^Legal Client/);
  await waitFor(() => expect(design).toHaveValue("Client quote"));
  expect(await screen.findByText(CLIENT_DEFAULT_HINT)).toBeVisible();
  // A customer without one: back to the organization's start, the hint goes.
  await pick(/^Other Client/);
  await waitFor(() => expect(design).toHaveValue("Org quote"));
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
  // The person chooses a design: no customer changes it any more.
  await chooseOption(user, design, "Client quote");
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
  await pick(/^Legal Client/);
  await pick(/^Other Client/);
  expect(design).toHaveValue("Client quote");
  expect(world.clientDefaultGets).toContain(5);
});

test("a saved document keeps its design whatever its customer's default is", async () => {
  const doc = {
    id: 8, org_id: 21, kind: "quote", reference: "DOC-8", recipient: "Legal Client", client_id: 4, status: "draft",
    issue_date: "2026-10-27", currency: "AED", items_json: "[]", meta_json: {},
  };
  server.use(
    http.get(`${base}/organizations/21/documents/8`, () => HttpResponse.json(doc)),
    http.get(`${base}/organizations/21/documents/8/transitions`, () =>
      HttpResponse.json({ kind: "quote", status: "draft", allowed: [], money_locked: false, can_record_payment: false }),
    ),
    http.get(`${base}/organizations/21/tax-rates`, () => HttpResponse.json([])),
  );
  const world = worldOf([orgQuote, clientQuote], { quote: "q1" });
  world.clientDefaults[4] = { quote: "q2" };
  await setupTemplates("/org/21/quotes/8/edit", { world });
  expect(await designSelect()).toHaveValue("Default design");
  expect(world.clientDefaultGets).toEqual([]);
  expect(screen.queryByText(CLIENT_DEFAULT_HINT)).toBeNull();
});
