// @vitest-environment node
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { base, server } from "../test/identity-fixtures";
import { ApiClient, type RequestContext } from "./client";
import { ApiError } from "./errors";
import {
  OBJECT_URL_LIFETIME_MS,
  exportFileName,
  exportQuery,
  exportsApi,
  saveBlob,
} from "./exports";

const context: RequestContext = { orgId: 21, userId: 7, sessionKey: "one", generation: 1 };
const newApi = () =>
  new ApiClient("http://api.test/api/v1/", {
    token: () => "access",
    current: () => true,
    refresh: async () => "access",
    unauthorized: () => undefined,
  });

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

test("only the filters that are set go on the URL", () => {
  expect(
    exportQuery({
      q: "ravi",
      only_owing: true,
      overdue: false,
      status: "",
      client_id: 7,
      from: undefined,
      to: null,
    }),
  ).toEqual({ q: "ravi", only_owing: true, client_id: 7 });
  expect(exportQuery()).toEqual({});
});

test("file names are the screen's name and the date", () => {
  expect(exportFileName("customers", "2026-10-31")).toBe(
    "customers-2026-10-31.csv",
  );
  expect(exportFileName("statement-Ravi Kumar", "2026-10-31")).toBe(
    "statement-ravi-kumar-2026-10-31.csv",
  );
  expect(exportFileName('../Price list "Gold"/', "2026-10-31")).toBe(
    "price-list-gold-2026-10-31.csv",
  );
  expect(exportFileName("Zoë Ünal", "2026-10-31")).toBe(
    "zoe-unal-2026-10-31.csv",
  );
  expect(exportFileName("  ", "2026-10-31")).toBe("export-2026-10-31.csv");
});

test("the CSV is fetched as a Blob with the bearer token, the route and only the set filters", async () => {
  const api = newApi();
  let seen: URL | undefined;
  let auth: string | null = null;
  server.use(
    http.get(`${base}/organizations/21/customer-accounts/export`, ({ request }) => {
      seen = new URL(request.url);
      auth = request.headers.get("authorization");
      return new HttpResponse("﻿Customer,Balance\r\nRavi,7.00\r\n", {
        headers: { "Content-Type": "text/csv; charset=utf-8" },
      });
    }),
  );
  const blob = await exportsApi.download(
    api,
    context,
    {
      route: "customer-accounts/export",
      query: { q: "", only_owing: true, overdue: false },
    },
  );
  expect(seen?.pathname).toBe("/api/v1/organizations/21/customer-accounts/export");
  expect([...seen!.searchParams.keys()]).toEqual(["only_owing"]);
  expect(seen?.searchParams.get("only_owing")).toBe("true");
  expect(auth).toBeTruthy();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder().decode(bytes)).toContain("Ravi,7.00");
});

test("a refused export reports the server's plain 422 about the row limit", async () => {
  const api = newApi();
  server.use(
    http.get(`${base}/organizations/21/sales/export`, () =>
      HttpResponse.json(
        {
          detail:
            "This export has more than 100,000 rows; narrow the filters and try again",
        },
        { status: 422 },
      ),
    ),
  );
  const failure = await exportsApi
    .download(api, context, { route: "sales/export" })
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).status).toBe(422);
  expect((failure as ApiError).message).toBe(
    "This export has more than 100,000 rows; narrow the filters and try again",
  );
});

test("a cashier's 403 is a refusal, not a download", async () => {
  const api = newApi();
  server.use(
    http.get(`${base}/organizations/21/items/export`, () =>
      HttpResponse.json(
        { detail: "Your organization role cannot perform this action" },
        { status: 403 },
      ),
    ),
  );
  await expect(
    exportsApi.download(api, context, { route: "items/export" }),
  ).rejects.toMatchObject({ status: 403 });
});

test("saving a Blob clicks a download link with the file name and revokes the object URL after a short delay", () => {
  vi.useFakeTimers();
  const link = { href: "", download: "", click: vi.fn() };
  vi.stubGlobal("document", { createElement: vi.fn(() => link) });
  const create = vi.fn(() => "blob:csv");
  const revoke = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
  const blob = new Blob(["a,b\r\n"], { type: "text/csv" });
  saveBlob(blob, "customers-2026-10-31.csv");
  expect(create).toHaveBeenCalledWith(blob);
  expect(link.href).toBe("blob:csv");
  expect(link.download).toBe("customers-2026-10-31.csv");
  expect(link.click).toHaveBeenCalledOnce();
  // Not revoked in the same tick: some browsers read the URL after the click has returned.
  expect(revoke).not.toHaveBeenCalled();
  vi.advanceTimersByTime(OBJECT_URL_LIFETIME_MS);
  expect(revoke).toHaveBeenCalledWith("blob:csv");
  vi.useRealTimers();
});

test("the object URL is revoked even when the click throws", () => {
  const link = {
    href: "",
    download: "",
    click: vi.fn(() => {
      throw new Error("blocked");
    }),
  };
  vi.stubGlobal("document", { createElement: vi.fn(() => link) });
  const revoke = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:csv", revokeObjectURL: revoke }));
  expect(() => saveBlob(new Blob(["x"]), "x.csv")).toThrow("blocked");
  expect(revoke).toHaveBeenCalledWith("blob:csv");
});
