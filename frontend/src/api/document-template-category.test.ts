// @vitest-environment node
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "./client";
import { applySavePlan, planSave } from "./document-templates";
import { safeMessage } from "./errors";
import { ApiError } from "./errors";
import { base, server } from "../test/identity-fixtures";
import { rowsFromLibrary } from "../test/template-fixtures";
import {
  addTemplate,
  createTemplate,
  emptyLibrary,
  libraryFromRows,
  setDefault,
  updateTemplate,
  type TemplateLibrary,
} from "../features/documents/templates/template-model";

const context: RequestContext = Object.freeze({ sessionKey: "s", generation: 1, userId: 7, orgId: 21 });
const api = new ApiClient("http://api.test/api/v1", {
  token: () => "token",
  current: () => true,
  refresh: async () => "token",
  unauthorized: () => undefined,
});

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function must(result: { ok: boolean; library?: TemplateLibrary; message?: string }): TemplateLibrary {
  if (!result.ok || !result.library) throw new Error(result.message ?? "expected ok");
  return result.library;
}

/** As the screens hold it: read back from rows, so its canvases are the parsed ones. */
function read(lib: TemplateLibrary): TemplateLibrary {
  return libraryFromRows(rowsFromLibrary(lib));
}

function letters(): TemplateLibrary {
  let lib = emptyLibrary();
  for (const [id, name, category] of [
    ["o1", "Offer A", "offer"],
    ["o2", "Offer B", "offer"],
    ["e1", "Experience A", "experience"],
    ["p1", "Plain", null],
  ] as const)
    lib = must(addTemplate(lib, createTemplate(name, "letter", "", { id, category })));
  return read(lib);
}

test("a new categorised template sends its category, an uncategorised one sends none", () => {
  const stored = letters();
  let next = must(addTemplate(stored, createTemplate("Offer C", "letter", "", { id: "o3", category: "offer" })));
  next = must(addTemplate(next, createTemplate("Plain B", "letter", "", { id: "p2" })));
  const ops = planSave(rowsFromLibrary(stored), next);
  expect(ops).toHaveLength(2);
  expect(ops[0]).toMatchObject({ type: "create", id: "o3", category: "offer" });
  expect("category" in ops[1]!).toBe(false);
});

test("changing the category sends it with the update, an unchanged one is not sent", () => {
  const stored = letters();
  const moved = must(updateTemplate(stored, "o1", { category: "experience" }));
  const ops = planSave(rowsFromLibrary(stored), moved);
  expect(ops).toEqual([expect.objectContaining({ type: "update", id: "o1", category: "experience" })]);
  const cleared = must(updateTemplate(stored, "o1", { category: null }));
  expect(planSave(rowsFromLibrary(stored), cleared)).toEqual([
    expect.objectContaining({ type: "update", id: "o1", category: null }),
  ]);
  const renamed = must(updateTemplate(stored, "o1", { name: "Offer A2" }));
  expect("category" in planSave(rowsFromLibrary(stored), renamed)[0]!).toBe(false);
});

test("a default is planned per (kind, category) and carries its category", () => {
  const stored = letters();
  const withOffer = must(setDefault(stored, "letter", "o1"));
  const withBoth = must(setDefault(withOffer, "letter", "e1"));
  expect(planSave(rowsFromLibrary(stored), withBoth)).toEqual([
    { type: "default", kind: "letter", id: "o1", category: "offer" },
    { type: "default", kind: "letter", id: "e1", category: "experience" },
  ]);
  // Another offer letter takes over: one op for offer, none for experience.
  const rows = rowsFromLibrary(withBoth);
  const swapped = must(setDefault(withBoth, "letter", "o2"));
  expect(planSave(rows, swapped)).toEqual([{ type: "default", kind: "letter", id: "o2", category: "offer" }]);
  // Clearing names the category; an uncategorised one names none.
  const cleared = must(setDefault(withBoth, "letter", null, "offer"));
  expect(planSave(rows, cleared)).toEqual([{ type: "default", kind: "letter", id: null, category: "offer" }]);
  const plain = must(setDefault(stored, "letter", "p1"));
  expect(planSave(rowsFromLibrary(stored), plain)).toEqual([{ type: "default", kind: "letter", id: "p1" }]);
});

test("moving the default template to another category plans the move only (the server drops the default)", () => {
  const withDefault = must(setDefault(letters(), "letter", "o1"));
  const moved = must(updateTemplate(withDefault, "o1", { category: "experience" }));
  expect(planSave(rowsFromLibrary(withDefault), moved).map((op) => op.type)).toEqual(["update"]);
});

test("a plan is applied with the category in the request bodies", async () => {
  const seen: string[] = [];
  const row = (body: Record<string, unknown>) => ({
    ...body, legacy: null, pdf_layout: null, is_default: false, version: 1, updated_at: null,
  });
  server.use(
    http.post(`${base}/organizations/21/document-templates`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      seen.push(`POST ${body.id} ${JSON.stringify(body.category ?? "none")}`);
      return HttpResponse.json(row(body));
    }),
    http.put(`${base}/organizations/21/document-templates/defaults/letter`, async ({ request }) => {
      seen.push(`DEFAULT ${JSON.stringify(await request.json())}`);
      return HttpResponse.json({ data: [] });
    }),
    http.put(`${base}/organizations/21/document-templates/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      seen.push(`PUT ${String(params.id)} ${"category" in body ? JSON.stringify(body.category) : "no category"}`);
      return HttpResponse.json(row({ id: params.id, kind: "letter", name: "x", schema: {}, ...body }));
    }),
  );
  const stored = letters();
  let next = must(addTemplate(stored, createTemplate("Offer C", "letter", "", { id: "o3", category: "offer" })));
  next = must(setDefault(next, "letter", "o3"));
  next = must(setDefault(next, "letter", "p1"));
  next = must(updateTemplate(next, "e1", { category: null }));
  await applySavePlan(api, context, planSave(rowsFromLibrary(stored), next));
  expect(seen).toEqual([
    "PUT e1 null",
    "POST o3 \"offer\"",
    'DEFAULT {"template_id":"p1"}',
    'DEFAULT {"template_id":"o3","category":"offer"}',
  ]);
});

test("the category mismatch answer is shown as a plain sentence", () => {
  const error = ApiError.from(422, { detail: "This template is in another category" });
  expect(safeMessage(error)).toBe(
    "This template is for a different letter type. Change its letter type first.",
  );
});
