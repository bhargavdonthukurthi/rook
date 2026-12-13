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

test("a 422 list entry about size reads as the size message; any other 422 keeps the server text, not \"too large\"", async () => {
  server.use(
    http.post(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              type: "value_error",
              loc: ["body", "schema"],
              msg: "Value error, schema must be at most 65536 bytes when serialized (got 70001)",
              input: {},
            },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  const size = await applySavePlan(api, context, planSave([], library())).catch((e: unknown) => e);
  expect((size as ApiError).message).toBe(TOO_LARGE_MESSAGE);

  server.use(
    http.post(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json({ detail: "This template is for the other document type" }, { status: 422 }),
    ),
  );
  const other = await applySavePlan(api, context, planSave([], library())).catch((e: unknown) => e);
  expect(other).toBeInstanceOf(ApiError);
  expect((other as ApiError).message).toBe("This template is for the other document type");
  expect((other as ApiError).message).not.toBe(TOO_LARGE_MESSAGE);

  // An unlisted 422 keeps the generic validation sentence rather than claiming the design is too large.
  server.use(
    http.post(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json({ detail: "something internal" }, { status: 422 }),
    ),
  );
  const generic = await applySavePlan(api, context, planSave([], library())).catch((e: unknown) => e);
  expect((generic as ApiError).message).toBe("Check the highlighted information.");
});

test("a validation list that mentions pageConfig.size is validation text, not a size message", async () => {
  server.use(
    http.post(`${base}/organizations/21/document-templates`, () =>
      HttpResponse.json(
        { detail: ["pageConfig.size must be one of A4, LETTER", "rows[0].columns must be a list of 1 to 6 columns"] },
        { status: 422 },
      ),
    ),
  );
  const error = await applySavePlan(api, context, planSave([], library())).catch((e: unknown) => e);
  expect((error as ApiError).message).toBe(
    "This template has problems: pageConfig.size must be one of A4, LETTER; rows[0].columns must be a list of 1 to 6 columns.",
  );
});

test("a delete in a plan carries the version that was loaded", async () => {
  const lib = library();
  const rows = rowsFromLibrary(lib).map((row) => (row.id === "t2" ? { ...row, version: 6 } : row));
  const ops = planSave(rows, deleteTemplate(lib, "t2"));
  expect(ops).toEqual([{ type: "delete", id: "t2", version: 6 }]);
  const urls: string[] = [];
  server.use(
    http.post(`${base}/organizations/21/document-templates/t2/archive`, ({ request }) => {
      urls.push(request.url);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await applySavePlan(api, context, ops);
  expect(new URL(urls[0]!).searchParams.get("version")).toBe("6");
  // Without a version the request has no query at all.
  await documentTemplatesApi.remove(api, context, "t2");
  expect(new URL(urls[1]!).search).toBe("");
});

test("the version list, one version and a restore are parsed and sent", async () => {
  const seen: string[] = [];
  server.use(
    http.get(`${base}/organizations/21/document-templates/t1/versions`, () =>
      HttpResponse.json({
        data: [
          { version: 3, name: "Mine", pdf_layout: null, size_bytes: 4100, created_at: "2026-11-02 10:00:00", created_by_user_id: 7 },
          { version: 2, name: "Mine", created_at: null },
        ],
        total: 2,
      }),
    ),
    http.get(`${base}/organizations/21/document-templates/t1/versions/2`, () =>
      HttpResponse.json({ name: "Mine", schema: { rows: [] }, pdf_layout: "letterhead", version: 2, is_current: false }),
    ),
    http.post(`${base}/organizations/21/document-templates/t1/versions/2/restore`, async ({ request }) => {
      seen.push(JSON.stringify(await request.json()));
      return HttpResponse.json({
        ...rowsFromLibrary(library())[0]!,
        version: 4,
      });
    }),
  );
  const versions = await documentTemplatesApi.versions(api, context, "t1");
  expect(versions.map((v) => v.version)).toEqual([3, 2]);
  // Fields the backend may leave out read as empty rather than failing the whole list.
  expect(versions[1]).toMatchObject({ size_bytes: null, created_at: null, created_by_user_id: null, pdf_layout: null });
  expect(versions[0]).toMatchObject({ size_bytes: 4100, created_by_user_id: 7 });
  const detail = await documentTemplatesApi.version(api, context, "t1", 2);
  expect(detail).toMatchObject({ version: 2, pdf_layout: "letterhead", is_current: false });
  const restored = await documentTemplatesApi.restore(api, context, "t1", 2, 3);
  expect(restored.version).toBe(4);
  expect(seen).toEqual([JSON.stringify({ version: 3 })]);
});

test("a stale restore reads as someone else changed the template", async () => {
  server.use(
    http.post(`${base}/organizations/21/document-templates/t1/versions/2/restore`, () =>
      HttpResponse.json({ detail: "This template was changed elsewhere; reload it and try again" }, { status: 409 }),
    ),
  );
  const error = await documentTemplatesApi.restore(api, context, "t1", 2, 1).catch((e: unknown) => e);
  expect((error as ApiError).status).toBe(409);
  expect((error as ApiError).message).toBe("This template was changed by someone else.");
});

test("the usage map is parsed from { data: { id: count } }", async () => {
  server.use(
    http.get(`${base}/organizations/21/document-templates/usage`, () =>
      HttpResponse.json({ data: { t1: 3, t2: 0 } }),
    ),
  );
  expect(await documentTemplatesApi.usage(api, context)).toEqual({ t1: 3, t2: 0 });
});

test("an older server without the usage route answers 404, which the caller can treat as unknown", async () => {
  server.use(
    http.get(`${base}/organizations/21/document-templates/usage`, () =>
      HttpResponse.json({ detail: "Resource not found" }, { status: 404 }),
    ),
  );
  const error = await documentTemplatesApi.usage(api, context).catch((e: unknown) => e);
  expect((error as ApiError).status).toBe(404);
});

test("a usage answer with a negative or fractional count is refused rather than shown", async () => {
  server.use(
    http.get(`${base}/organizations/21/document-templates/usage`, () =>
      HttpResponse.json({ data: { t1: -1 } }),
    ),
  );
  await expect(documentTemplatesApi.usage(api, context)).rejects.toBeTruthy();
});
