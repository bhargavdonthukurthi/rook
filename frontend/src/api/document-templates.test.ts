// @vitest-environment node
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import { mapTemplateSaveError, saveTemplateLibrary } from "./document-templates";
import { orgSchema, type Organization } from "./contracts";
import { base, server } from "../test/identity-fixtures";
import {
  addTemplate,
  createTemplate,
  emptyLibrary,
  readLibrary,
  TOO_LARGE_MESSAGE,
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
const organization: Organization = orgSchema.parse({
  id: 21,
  name: "Alpha",
  slug: "alpha",
  currency: "AED",
  business_type: "custom",
  plan_id: "free",
  default_pdf_template: "letterhead",
  meta_json: { default_retention_percent: 5, address_components: { city: "X" } },
});

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function library() {
  const result = addTemplate(
    emptyLibrary(),
    createTemplate("Mine", "quote", "classic_corporate", { id: "t1" }),
    organization.meta_json,
  );
  if (!result.ok) throw new Error("add");
  return result.library;
}

test("saving sends the organization update with the library and every other meta_json key", async () => {
  let body: Record<string, unknown> = {};
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...organization, meta_json: body.meta_json });
    }),
  );
  await saveTemplateLibrary(api, context, organization, library());
  const meta = body.meta_json as Record<string, unknown>;
  expect(meta.default_retention_percent).toBe(5);
  expect(meta.address_components).toEqual({ city: "X" });
  expect(readLibrary(meta).items.map((i) => i.id)).toEqual(["t1"]);
  expect(body.default_pdf_template).toBe("letterhead");
});

test.each([413, 422])("a %i answer reads as a plain size message", async (status) => {
  server.use(
    http.put(`${base}/organizations/21`, () =>
      HttpResponse.json({ detail: "meta_json must be at most 16384 bytes" }, { status }),
    ),
  );
  const error = await saveTemplateLibrary(api, context, organization, library()).catch(
    (e: unknown) => e,
  );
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
