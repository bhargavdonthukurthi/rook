import { beforeAll, afterAll, afterEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { ApiClient, type RequestContext } from "./client";
import { useItemSearch } from "./items";
import {
  useAssignCustomerPriceList,
  useCreatePriceList,
  useDeletePriceList,
  usePriceListItems,
  usePriceLists,
  useUpdatePriceListItems,
} from "./price-lists";
import { base, server } from "../test/identity-fixtures";
import { rice } from "../test/item-fixtures";
import { wholesale } from "../test/price-list-fixtures";

const context: RequestContext = Object.freeze({
  sessionKey: "s",
  generation: 1,
  userId: 7,
  orgId: 21,
});
const api = new ApiClient("http://api.test", {
  token: () => "token",
  current: () => true,
  refresh: async () => "token",
  unauthorized: () => undefined,
});
vi.mock("../auth/provider", () => ({
  useAuth: () => ({ store: { api, isCurrent: () => true } }),
}));
vi.mock("../app/workspace-context", () => ({
  useWorkspace: () => ({ context }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, Wrapper };
}
const page = (data: unknown[]) => ({ data, total: data.length, limit: 50, offset: 0 });

test("usePriceLists reads the paged envelope and sends its params", async () => {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get(`${base}/organizations/21/price-lists`, ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json(page([wholesale]));
    }),
  );
  const { Wrapper } = wrapper();
  const { result } = renderHook(
    () => usePriceLists({ include_archived: true, q: "who", limit: 10, offset: 20 }),
    { wrapper: Wrapper },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.total).toBe(1);
  expect(result.current.data?.data[0]?.name).toBe("Wholesale");
  expect(Object.fromEntries(queries[0]!)).toEqual({
    include_archived: "true",
    q: "who",
    limit: "10",
    offset: "20",
  });
});

test("usePriceLists does nothing while disabled", async () => {
  const { Wrapper } = wrapper();
  const { result } = renderHook(() => usePriceLists({}, false), { wrapper: Wrapper });
  expect(result.current.fetchStatus).toBe("idle");
});

test("usePriceListItems keeps each filter in its own cache entry", async () => {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get(`${base}/organizations/21/price-lists/7/items`, ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json(page([]));
    }),
  );
  const { Wrapper } = wrapper();
  const { result, rerender } = renderHook(
    ({ category }: { category: string }) => usePriceListItems(7, { category, limit: 50, offset: 0 }),
    { wrapper: Wrapper, initialProps: { category: "A" } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  rerender({ category: "B" });
  await waitFor(() => expect(queries).toHaveLength(2));
  expect(queries.map((q) => q.get("category"))).toEqual(["A", "B"]);
});

test("useItemSearch asks for resolved prices only when a list or customer is given, and caches them apart", async () => {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get(`${base}/organizations/21/items`, ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json(
        page([{ ...rice, effective_price_minor: 11000, price_source: "list", price_list_id: 7 }]),
      );
    }),
  );
  const { Wrapper } = wrapper();
  const { result, rerender } = renderHook(
    ({ priceListId, clientId }: { priceListId: number | null; clientId: number | null }) =>
      useItemSearch("rice", true, { priceListId, clientId }),
    { wrapper: Wrapper, initialProps: { priceListId: null as number | null, clientId: null as number | null } },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(queries[0]!.has("price_list_id")).toBe(false);
  expect(queries[0]!.has("client_id")).toBe(false);
  rerender({ priceListId: 7, clientId: null });
  await waitFor(() => expect(queries).toHaveLength(2));
  expect(queries[1]!.get("price_list_id")).toBe("7");
  await waitFor(() => expect(result.current.data?.data[0]?.effective_price_minor).toBe(11000));
  rerender({ priceListId: null, clientId: 4 });
  await waitFor(() => expect(queries).toHaveLength(3));
  expect(queries[2]!.get("client_id")).toBe("4");
  expect(queries[2]!.has("price_list_id")).toBe(false);
});

test("useItemSearch stays idle for an empty search or while disabled", () => {
  const { Wrapper } = wrapper();
  const empty = renderHook(() => useItemSearch("  ", true), { wrapper: Wrapper });
  expect(empty.result.current.fetchStatus).toBe("idle");
  const off = renderHook(() => useItemSearch("rice", false, { priceListId: 7 }), { wrapper: Wrapper });
  expect(off.result.current.fetchStatus).toBe("idle");
});

test("assigning a list refreshes lists, item prices and customer rows", async () => {
  server.use(
    http.put(`${base}/organizations/21/customer-accounts/4/price-list`, () =>
      HttpResponse.json({
        client_id: 4,
        client_name: "Legal Client",
        price_list_id: 7,
        price_list_name: "Wholesale",
        price_list_archived: false,
      }),
    ),
  );
  const { client, Wrapper } = wrapper();
  const spy = vi.spyOn(client, "invalidateQueries");
  const { result } = renderHook(() => useAssignCustomerPriceList(), { wrapper: Wrapper });
  let saved: unknown;
  await act(async () => {
    saved = await result.current.run(4, 7);
  });
  expect(saved).toMatchObject({ price_list_id: 7, price_list_name: "Wholesale" });
  const resources = spy.mock.calls.map((call) => (call[0]?.queryKey as unknown[])[4]);
  expect(resources).toEqual(expect.arrayContaining(["price-lists", "items", "accounts"]));
});

test("a refused change resolves to null and keeps the error for the screen", async () => {
  server.use(
    http.post(`${base}/organizations/21/price-lists`, () =>
      HttpResponse.json(
        { detail: "A price list with this name already exists" },
        { status: 409 },
      ),
    ),
  );
  const { Wrapper } = wrapper();
  const { result } = renderHook(() => useCreatePriceList(), { wrapper: Wrapper });
  let saved: unknown = "unset";
  await act(async () => {
    saved = await result.current.run({ name: "Wholesale" });
  });
  expect(saved).toBeNull();
  expect((result.current.lastError.current as Error).message).toBe(
    "A price list with this name already exists",
  );
});

test("a delete resolves to undefined on success and null when refused", async () => {
  server.use(
    http.delete(`${base}/organizations/21/price-lists/7`, () => new HttpResponse(null, { status: 204 })),
    http.delete(`${base}/organizations/21/price-lists/8`, () =>
      HttpResponse.json(
        { detail: "This price list is assigned to customers; unassign them or archive it instead" },
        { status: 409 },
      ),
    ),
  );
  const { Wrapper } = wrapper();
  const { result } = renderHook(() => useDeletePriceList(), { wrapper: Wrapper });
  let ok: unknown = "unset";
  let refused: unknown = "unset";
  await act(async () => {
    ok = await result.current.run(7);
  });
  await act(async () => {
    refused = await result.current.run(8);
  });
  expect(ok).toBeUndefined();
  expect(refused).toBeNull();
});

test("a dry run refreshes nothing; a committing update refreshes lists, items and customers", async () => {
  server.use(
    http.put(`${base}/organizations/21/price-lists/7/items`, async ({ request }) => {
      const body = (await request.json()) as { dry_run: boolean };
      return HttpResponse.json({
        dry_run: body.dry_run,
        created: 1,
        updated: 0,
        removed: 0,
        unchanged: 0,
        errors: [],
        results: [{ index: 0, action: "create", item_id: 1 }],
      });
    }),
  );
  const { client, Wrapper } = wrapper();
  const spy = vi.spyOn(client, "invalidateQueries");
  const { result } = renderHook(() => useUpdatePriceListItems(), { wrapper: Wrapper });
  await act(async () => {
    await result.current.run(7, [{ item_id: 1, price_minor: 100 }], { dryRun: true });
  });
  expect(spy).not.toHaveBeenCalled();
  await act(async () => {
    await result.current.run(7, [{ item_id: 1, price_minor: 100 }], { dryRun: false });
  });
  expect(spy.mock.calls.map((call) => (call[0]?.queryKey as unknown[])[4])).toEqual(
    expect.arrayContaining(["price-lists", "items", "accounts"]),
  );
});
