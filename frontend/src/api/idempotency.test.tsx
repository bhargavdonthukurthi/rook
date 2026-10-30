import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { ApiClient } from "./client";
import { base, server } from "../test/identity-fixtures";
import { useWriteKey } from "./idempotency";
import { keepPreviousWithin } from "./placeholder";
import { accountResources, accountsApi, ledgerResources } from "./accounts";
import { goodsApi } from "./goods";
import { stockApi } from "./stock";

const context = { sessionKey: "test", generation: 1, userId: 7, orgId: 21 };
const api = new ApiClient("http://api.test", {
  token: () => "access",
  current: () => true,
  refresh: async () => "access",
  unauthorized: () => {},
});
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("useWriteKey", () => {
  test("one key until it is renewed, a new one after", () => {
    const { result } = renderHook(() => useWriteKey());
    const first = result.current.key();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.current.key()).toBe(first);
    act(() => result.current.renew());
    const second = result.current.key();
    expect(second).not.toBe(first);
    expect(result.current.key()).toBe(second);
  });

  test("a second call while one is in flight does not run, even before any re-render", async () => {
    const { result } = renderHook(() => useWriteKey());
    let release: () => void = () => undefined;
    let runs = 0;
    const send = () =>
      new Promise<string>((resolve) => {
        runs += 1;
        release = () => resolve("sent");
      });
    const first = result.current.once(send);
    const second = result.current.once(send);
    expect(runs).toBe(1);
    release();
    expect(await first).toBe("sent");
    expect(await second).toBeUndefined();
    // Once the first has finished, the next attempt (a retry) runs again.
    const retry = result.current.once(send);
    expect(runs).toBe(2);
    release();
    await retry;
  });

  test("a failed send frees the guard and the same key is still the one to retry with", async () => {
    const { result } = renderHook(() => useWriteKey());
    const key = result.current.key();
    await expect(
      result.current.once(async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(result.current.key()).toBe(key);
    expect(await result.current.once(async () => "again")).toBe("again");
  });
});

describe("every retail write can send the dialog's Idempotency-Key", () => {
  const keyOf = (path: string, reply: JsonBodyType = {}) => {
    const keys: (string | null)[] = [];
    server.use(
      http.post(`${base}/organizations/21/${path}`, ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.json(reply);
      }),
    );
    return keys;
  };
  const entry = {
    id: 1,
    client_id: 4,
    entry_type: "PAYMENT",
    direction: "CREDIT",
    amount_minor: 1,
    entry_date: "2026-10-30",
  };
  const movement = {
    id: 1,
    item_id: 1,
    item_name: "Rice",
    quantity_milli: 1000,
    reason: "purchase",
    movement_date: "2026-10-30",
  };
  const holding = {
    id: 1,
    client_id: 4,
    description: "Rice",
    quantity_milli: 1000,
    entry_date: "2026-10-30",
    released_milli: 0,
    held_milli: 1000,
    status: "held",
  };
  const write = { idempotencyKey: "key-123" };
  const date = "2026-10-30";

  test.each([
    [
      "sale",
      "customer-accounts/4/sales",
      { sale: entry, payment: null },
      () =>
        accountsApi.recordSale(
          api,
          context,
          4,
          { entry_date: date, amount_minor: 1 },
          write,
        ),
    ],
    [
      "payment",
      "customer-accounts/4/payments",
      entry,
      () =>
        accountsApi.recordPayment(
          api,
          context,
          4,
          { entry_date: date, amount_minor: 1, method: "cash" },
          write,
        ),
    ],
    [
      "return",
      "customer-accounts/4/returns",
      { return: entry, refund: null },
      () =>
        accountsApi.recordReturn(
          api,
          context,
          4,
          { entry_date: date, amount_minor: 1 },
          write,
        ),
    ],
    [
      "previous balance",
      "customer-accounts/4/opening-balance",
      entry,
      () =>
        accountsApi.setOpeningBalance(
          api,
          context,
          4,
          { entry_date: date, amount_minor: 1 },
          write,
        ),
    ],
    [
      "adjustment",
      "customer-accounts/4/adjustments",
      entry,
      () =>
        accountsApi.recordAdjustment(
          api,
          context,
          4,
          { entry_date: date, direction: "DEBIT", amount_minor: 1, note: "x" },
          write,
        ),
    ],
    [
      "refund",
      "customer-accounts/4/refunds",
      entry,
      () =>
        accountsApi.recordRefund(
          api,
          context,
          4,
          { entry_date: date, amount_minor: 1, method: "cash" },
          write,
        ),
    ],
    [
      "void",
      "customer-accounts/entries/9/void",
      entry,
      () => accountsApi.voidEntry(api, context, 9, "typo", write),
    ],
    [
      "stock movement",
      "stock-movements",
      movement,
      () =>
        stockApi.record(
          api,
          context,
          { item_id: 1, quantity_milli: 1000, reason: "purchase" },
          write,
        ),
    ],
    [
      "goods receipt",
      "goods-ledger/receipts",
      holding,
      () =>
        goodsApi.receive(
          api,
          context,
          { client_id: 4, description: "Rice", quantity_milli: 1000 },
          write,
        ),
    ],
    [
      "goods release",
      "goods-ledger/1/releases",
      holding,
      () => goodsApi.release(api, context, 1, { quantity_milli: 500 }, write),
    ],
  ] as const)("%s", async (_name, path, reply, send) => {
    const keys = keyOf(path, reply);
    await send();
    expect(keys).toEqual(["key-123"]);
  });

  test("without a key no header is sent (existing callers are unchanged)", async () => {
    const keys = keyOf("customer-accounts/4/payments", entry);
    await accountsApi.recordPayment(api, context, 4, {
      entry_date: date,
      amount_minor: 1,
      method: "cash",
    });
    expect(keys).toEqual([null]);
  });
});

describe("keepPreviousWithin", () => {
  const scope = ["s", 7, 1, 21, "accounts"];
  const keep = keepPreviousWithin(scope);
  test("keeps the previous page inside the same organization", () => {
    expect(keep("rows", { queryKey: [...scope, "list", { q: "a" }] })).toBe(
      "rows",
    );
  });
  test("drops it for another organization, user or session, and without a previous query", () => {
    expect(
      keep("rows", { queryKey: ["s", 7, 1, 22, "accounts", "list"] }),
    ).toBeUndefined();
    expect(
      keep("rows", { queryKey: ["s", 8, 1, 21, "accounts", "list"] }),
    ).toBeUndefined();
    expect(
      keep("rows", { queryKey: ["t", 7, 1, 21, "accounts", "list"] }),
    ).toBeUndefined();
    expect(
      keep("rows", { queryKey: ["s", 7, 1, 21, "stock-movements"] }),
    ).toBeUndefined();
    expect(keep("rows", undefined)).toBeUndefined();
  });
});

describe("what a write refreshes", () => {
  test("sales, returns and voids refresh the item and stock keys, a payment only the ledger", () => {
    expect(accountResources).toEqual(
      expect.arrayContaining([
        "accounts",
        "items",
        "stock-movements",
        "stock-summary",
      ]),
    );
    expect(accountResources).not.toContain("stock");
    expect(ledgerResources).toContain("accounts");
    expect(ledgerResources).not.toContain("items");
    expect(ledgerResources).not.toContain("stock-summary");
  });
});
