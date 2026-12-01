import { vi } from "vitest";
import { http, HttpResponse } from "msw";
import { base, server } from "./identity-fixtures";
import { coreOrg, coreSetup } from "./core-fixtures";
import type { Role } from "../api/contracts";
import { presetConfig, type DocumentTemplateConfig } from "../features/documents/template-customization";
import { migrateLegacyTemplateToV2 } from "../features/documents/templates/template-migration";
import {
  createTemplate,
  emptyLibrary,
  isDefaultTemplate,
  libraryFromRows,
  type TemplateRow,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "../features/documents/templates/template-model";

/**
 * A stateful mock of the backend's document template endpoints: `rows` are the stored templates, a write changes them and
 * the next list returns the change, so a save really changes what the screen reads back.
 */
export type TemplateWorld = {
  rows: TemplateRow[];
  /** Organization `meta_json` (no longer holds templates; a save must leave it alone). */
  meta: Record<string, unknown>;
  /** Every write request the screen sent, as `{ method, path, body }`. */
  puts: { method: string; path: string; body: Record<string, unknown> }[];
  /** Status the next writes answer with; anything but 200 refuses the save. */
  putStatus: number;
  extra: Record<string, unknown>;
  /** What `GET /document-templates/usage` answers (`{ id: count }`); `null` is an older server without the route (404). */
  usage: Record<string, number> | null;
  /** A customer's default template per document kind (`GET/PUT /clients/{id}/template-defaults`), by client id; none means null. */
  clientDefaults: Record<number, Partial<Record<TemplateKind, string | null>>>;
  /** The client ids whose defaults were asked for, in order. */
  clientDefaultGets: number[];
  /** Status the customer-defaults GET answers with; anything but 200 is a failure. */
  clientDefaultsStatus: number;
  /** The stored templates as a library. */
  library: () => TemplateLibrary;
};

export function rowsFromLibrary(library: TemplateLibrary): TemplateRow[] {
  return library.items.map((item) => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    schema: item.layoutSchemaV2,
    legacy: null,
    pdf_layout: item.pdfLayout ?? null,
    category: item.category ?? null,
    is_default: isDefaultTemplate(library, item),
    version: 1,
    updated_at: item.updatedAt || null,
  }));
}

export function templateWorld(
  library: TemplateLibrary = emptyLibrary(),
  extra: Record<string, unknown> = {},
): TemplateWorld {
  const world: TemplateWorld = {
    rows: rowsFromLibrary(library),
    meta: { unknown: { keep: 1 } },
    puts: [],
    putStatus: 200,
    extra,
    usage: null,
    clientDefaults: {},
    clientDefaultGets: [],
    clientDefaultsStatus: 200,
    library: () => libraryFromRows(world.rows),
  };
  return world;
}

export function progressiveTemplateWorld(
  library: TemplateLibrary = emptyLibrary(),
  extra: Record<string, unknown> = {},
): TemplateWorld {
  const w = templateWorld(library, extra);
  w.meta = {
    unknown: { keep: 1 },
    features: { milestone_billing: true },
  };
  return w;
}

/** The organization a template screen is opened for: Alpha (id 21) without a logo unless `extra` brings one. */
function orgOf(world: TemplateWorld) {
  const { logo_url: _logo, signature_url: _signature, ...rest } = coreOrg;
  void _logo;
  void _signature;
  return {
    ...rest,
    currency: "AED",
    name: "Alpha Trading",
    ...world.extra,
    meta_json: world.meta,
  };
}

export const ALL_DOCUMENT_MODULES = ["clients", "projects", "invoices", "quotes"];
export const FULL_DOCUMENT_MODULES = [
  "clients",
  "projects",
  "invoices",
  "quotes",
  "employees",
  "payment_applications",
  "letters",
  "sales",
  "inventory",
  "price_book",
  "goods_ledger",
];

export async function setupTemplates(
  path: string,
  {
    world = templateWorld(),
    role = "owner",
    modules = ALL_DOCUMENT_MODULES,
    pageView = false,
  }: { world?: TemplateWorld; role?: Role; modules?: string[]; pageView?: boolean } = {},
) {
  // The editor opens in Page view by default. Most editor tests drive the classic canvas, so they start there; a test of the
  // default itself (or of Page view) passes `pageView: true` and leaves the stored choice alone.
  if (!pageView && window.localStorage.getItem("solohq-template-page-view:7") === null)
    window.localStorage.setItem("solohq-template-page-view:7", "classic");
  const root = `${base}/organizations/:id/document-templates`;
  const refuse = () =>
    HttpResponse.json({ detail: "schema must be at most 65536 bytes" }, { status: world.putStatus });
  const record = async (request: Request) => {
    const body = request.method === "DELETE" ? {} : ((await request.json()) as Record<string, unknown>);
    world.puts.push({ method: request.method, path: new URL(request.url).pathname, body });
    return body;
  };
  const clientRoot = `${base}/organizations/:id/clients/:cid/template-defaults`;
  const defaultsOf = (cid: unknown) => ({
    quote: null,
    invoice: null,
    letter: null,
    ...world.clientDefaults[Number(cid)],
  });
  server.use(
    http.get(clientRoot, ({ params }) => {
      world.clientDefaultGets.push(Number(params.cid));
      if (world.clientDefaultsStatus !== 200)
        return HttpResponse.json({ detail: "Unavailable" }, { status: world.clientDefaultsStatus });
      return HttpResponse.json({ defaults: defaultsOf(params.cid) });
    }),
    http.put(clientRoot, async ({ request, params }) => {
      const body = await record(request);
      if (world.putStatus !== 200) return refuse();
      world.clientDefaults[Number(params.cid)] = {
        ...world.clientDefaults[Number(params.cid)],
        [String(body.kind)]: (body.template_id as string | null) ?? null,
      };
      return HttpResponse.json({ defaults: defaultsOf(params.cid) });
    }),
    http.get(`${root}/usage`, () =>
      world.usage
        ? HttpResponse.json({ data: world.usage })
        : HttpResponse.json({ detail: "Resource not found" }, { status: 404 }),
    ),
    http.get(root, () =>
      HttpResponse.json({ data: world.rows, total: world.rows.length, limit: 100, offset: 0 }),
    ),
    http.post(root, async ({ request }) => {
      const body = await record(request);
      if (world.putStatus !== 200) return refuse();
      const row: TemplateRow = {
        id: String(body.id),
        kind: String(body.kind),
        name: String(body.name),
        schema: body.schema,
        legacy: null,
        pdf_layout: (body.pdf_layout as string | null) ?? null,
        category: (body.category as string | null | undefined) ?? null,
        is_default: false,
        version: 1,
        updated_at: new Date().toISOString(),
      };
      world.rows = [...world.rows, row];
      return HttpResponse.json(row);
    }),
    http.put(`${root}/defaults/:kind`, async ({ request, params }) => {
      const body = await record(request);
      if (world.putStatus !== 200) return refuse();
      // One default per (kind, category): a template sets it in its own category; clearing names the category (none = uncategorised).
      const target = world.rows.find((row) => row.id === body.template_id);
      const scope = target ? (target.category ?? null) : ((body.category as string | undefined) ?? null);
      world.rows = world.rows.map((row) =>
        row.kind === params.kind && (row.category ?? null) === scope
          ? { ...row, is_default: row.id === body.template_id }
          : row,
      );
      return HttpResponse.json({ data: world.rows });
    }),
    http.put(`${root}/:tid`, async ({ request, params }) => {
      const body = await record(request);
      if (world.putStatus !== 200) return refuse();
      let updated: TemplateRow | undefined;
      world.rows = world.rows.map((row) => {
        if (row.id !== params.tid) return row;
        updated = {
          ...row,
          name: (body.name as string | undefined) ?? row.name,
          schema: body.schema ?? row.schema,
          legacy: body.schema ? null : row.legacy,
          pdf_layout: "pdf_layout" in body ? (body.pdf_layout as string | null) : row.pdf_layout,
          category: "category" in body ? (body.category as string | null) : (row.category ?? null),
          // A default belongs to its category: moving the template out of it gives the default up.
          is_default: "category" in body && body.category !== (row.category ?? null) ? false : row.is_default,
          version: row.version + 1,
        };
        return updated;
      });
      return updated
        ? HttpResponse.json(updated)
        : HttpResponse.json({ detail: "Resource not found" }, { status: 404 });
    }),
    http.delete(`${root}/:tid`, async ({ request, params }) => {
      await record(request);
      if (world.putStatus !== 200) return refuse();
      world.rows = world.rows.filter((row) => row.id !== params.tid);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const view = await coreSetup(path, role, modules, orgOf(world));
  return { ...view, world };
}

/** `window.matchMedia` for a given viewport width: only min-width queries are evaluated. */
export function setViewport(width: number) {
  window.matchMedia = ((query: string) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(query);
    return {
      matches: min ? width >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => true,
    };
  }) as typeof window.matchMedia;
}

/** Counting stand-ins for the object URL functions jsdom does not have. */
export function stubObjectUrls() {
  let next = 0;
  const create = vi.fn(() => `blob:preview-${++next}`);
  const revoke = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { value: create, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: revoke, configurable: true });
  return { create, revoke };
}

/**
 * A library template. `designId` is a built-in design (an unknown id falls back to the kind's default design). Passing
 * `overrides` instead builds the canvas the old flat settings migrate to (`basePreset` is then a legacy preset id).
 */
export function templateItem(
  id: string,
  name: string,
  kind: TemplateKind = "quote",
  designId = "",
  overrides: Partial<DocumentTemplateConfig> | undefined = undefined,
  pdfLayout?: string,
): TemplateItem {
  const base = createTemplate(name, kind, designId, {
    id,
    now: "2026-10-01T00:00:00.000Z",
    ...(pdfLayout ? { pdfLayout } : {}),
  });
  if (!overrides) return base;
  return {
    ...base,
    layoutSchemaV2: migrateLegacyTemplateToV2(
      { ...(presetConfig(designId, kind) ?? {}), ...overrides },
      kind,
    ),
  };
}

export function libraryWith(
  items: TemplateItem[],
  defaultByKind: TemplateLibrary["defaultByKind"] = {},
): TemplateLibrary {
  return { v: 1, defaultByKind, items };
}
