import { expect, test } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { queryKey } from "../auth/session";
import type { RequestContext } from "../api/client";
import { collectSearchEntries } from "./workspace-search";

const alpha: RequestContext = {
  sessionKey: "session-a",
  generation: 3,
  userId: 7,
  orgId: 21,
};
const beta: RequestContext = { ...alpha, orgId: 22 };
const page = (rows: Record<string, unknown>[]) => ({
  data: rows,
  total: rows.length,
  limit: 20,
  offset: 0,
});

test("price-book items already loaded are searchable, scoped to the organization and its module", () => {
  const cache = new QueryClient();
  cache.setQueryData(
    queryKey(alpha, "items", "list", { limit: 20, offset: 0 }),
    page([
      { id: 1, name: "Basmati rice", sku: "RICE-5", category: "Groceries" },
      {
        id: 2,
        name: "Old bag",
        sku: null,
        category: "",
        archived_at: "2026-01-01",
      },
    ]),
  );
  cache.setQueryData(queryKey(alpha, "items", "categories"), ["Groceries"]);
  cache.setQueryData(
    queryKey(beta, "items", "list", { limit: 20, offset: 0 }),
    page([{ id: 9, name: "Other org item", sku: "X" }]),
  );

  expect(collectSearchEntries(cache, alpha, ["price_book"])).toEqual([
    {
      id: "item:1",
      group: "Item",
      label: "Basmati rice",
      detail: "RICE-5",
      href: "/org/21/price_book",
    },
  ]);
  // Archived items, the categories list, other organizations and a disabled module add nothing.
  expect(collectSearchEntries(cache, alpha, ["clients"])).toEqual([]);
});
