// @vitest-environment node
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import {
  applySavePlan,
  documentTemplatesApi,
  mapTemplateSaveError,
  planSave,
} from "./document-templates";
import { base, server } from "../test/identity-fixtures";
import { rowsFromLibrary } from "../test/template-fixtures";
import {
  addTemplate,
  createTemplate,
  deleteTemplate,
  emptyLibrary,
  libraryFromRows,
  renameTemplate,
  setDefault,
  TOO_LARGE_MESSAGE,
  type TemplateLibrary,
} from "../features/documents/templates/template-model";

const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const api = new ApiClient("http://api.test/api/v1", {
  token: () => "token",
  current: () => true,
  refresh: async () => "token",
  unauthorized: () => undefined,
});

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** A library as the screens hold it: read back from the stored rows, so its canvases are the parsed ones. */
function library(): TemplateLibrary {
  return libraryFromRows(rowsFromLibrary(rawLibrary()));
}

function rawLibrary(): TemplateLibrary {
  let lib = emptyLibrary();
  for (const [id, name, kind] of [
    ["t1", "Mine", "quote"],
    ["t2", "Other", "quote"],
    ["t3", "Inv", "invoice"],
  ] as const) {
    const result = addTemplate(lib, createTemplate(name, kind, "", { id }));
    if (!result.ok) throw new Error("add");
    lib = result.library;
  }
  const withDefault = setDefault(lib, "quote", "t1");
  if (!withDefault.ok) throw new Error("default");
  return withDefault.library;
}

test("rows round trip into the same library", () => {
  const lib = library();
  expect(libraryFromRows(rowsFromLibrary(lib))).toEqual(lib);
  expect(lib.defaultByKind).toEqual({ quote: "t1" });
  expect(lib.items.map((item) => item.id)).toEqual(["t1", "t2", "t3"]);
});

test("an unchanged library plans nothing", () => {
  const lib = library();
  expect(planSave(rowsFromLibrary(lib), lib)).toEqual([]);
});

test("a rename sends one update with the loaded version and the whole library is not resent", () => {
  const lib = library();
  const rows = rowsFromLibrary(lib).map((row) => (row.id === "t2" ? { ...row, version: 4 } : row));
  const renamed = renameTemplate(lib, "t2", "Renamed");
  if (!renamed.ok) throw new Error("rename");
  const ops = planSave(rows, renamed.library);
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ type: "update", id: "t2", version: 4, name: "Renamed" });
});

test("deletes come first, then edits, creates and default changes", () => {
  const lib = library();
  const rows = rowsFromLibrary(lib);
  const added = addTemplate(
    deleteTemplate(lib, "t1"),
    createTemplate("Fresh", "quote", "", { id: "t9" }),
  );
  if (!added.ok) throw new Error("add");
  const switched = setDefault(added.library, "quote", "t9");
  if (!switched.ok) throw new Error("default");
  const ops = planSave(rows, switched.library);
  expect(ops.map((op) => op.type)).toEqual(["delete", "create", "default"]);
  expect(ops[2]).toMatchObject({ type: "default", kind: "quote", id: "t9" });
});

test("clearing a default sends a null default", () => {
  const lib = library();
  const cleared = setDefault(lib, "quote", null);
  if (!cleared.ok) throw new Error("clear");
  expect(planSave(rowsFromLibrary(lib), cleared.library)).toEqual([
    { type: "default", kind: "quote", id: null },
  ]);
});

test("more than eight templates are accepted (the old size budget is gone)", () => {
  let lib = emptyLibrary();
  for (let i = 0; i < 40; i += 1) {
    const result = addTemplate(lib, createTemplate(`T${i}`, "quote", "", { id: `t${i}` }));
    if (!result.ok) throw new Error(result.message);
    lib = result.library;
  }
  expect(lib.items).toHaveLength(40);
});

test("a plan is applied as per-template requests", async () => {
  const seen: string[] = [];
  server.use(
    http.post(`${base}/organizations/21/document-templates`, async ({ request }) => {
      const body = (await request.json()) as { id: string; name: string; kind: string; schema: unknown };
      seen.push(`POST ${body.id}`);
      return HttpResponse.json({
        ...body, legacy: null, pdf_layout: null, is_default: false, version: 1, updated_at: null,
      });
    }),
    http.put(`${base}/organizations/21/document-templates/defaults/quote`, async ({ request }) => {
      seen.push(`DEFAULT ${JSON.stringify(await request.json())}`);
      return HttpResponse.json({ data: [] });
    }),
  );
  const lib = library();
  await applySavePlan(api, context, planSave([], lib));
  expect(seen).toEqual(["POST t1", "POST t2", "POST t3", 'DEFAULT {"template_id":"t1"}']);
});

test("the list is parsed into rows", async () => {
  server.use(
    http.get(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json({ data: rowsFromLibrary(library()), total: 3, limit: 100, offset: 0 }),
    ),
  );
  const rows = await documentTemplatesApi.list(api, context);
  expect(rows.map((row) => row.id)).toEqual(["t1", "t2", "t3"]);
});

test.each([413, 422])("a %i answer reads as a plain size message", async (status) => {
  server.use(
    http.post(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json({ detail: "schema must be at most 65536 bytes" }, { status }),
    ),
  );
  const error = await applySavePlan(api, context, planSave([], library())).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).message).toBe(TOO_LARGE_MESSAGE);
  expect((error as ApiError).status).toBe(status);
});

test("other errors pass through unchanged", () => {
  const other = new ApiError(403);
  expect(mapTemplateSaveError(other)).toBe(other);
  const plain = new Error("x");
  expect(mapTemplateSaveError(plain)).toBe(plain);
});
