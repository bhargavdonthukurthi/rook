import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useAccountsList } from "./accounts";
import { useStockMovements } from "./stock";

const state = vi.hoisted(() => ({
  context: { sessionKey: "s", generation: 1, userId: 7, orgId: 21 },
  request: vi.fn(),
}));
vi.mock("../auth/provider", () => ({
  useAuth: () => ({
    store: { api: { request: state.request }, isCurrent: () => true },
  }),
}));
vi.mock("../app/workspace-context", () => ({
  useWorkspace: () => ({ context: state.context }),
}));

const accountsPage = (name: string) => ({
  data: [
    {
      client_id: 1,
      name,
      phone: "",
      balance_minor: 100,
      overdue_minor: 0,
      oldest_overdue_days: null,
      last_payment_date: null,
      last_entry_date: null,
    },
  ],
  total: 1,
  limit: 50,
  offset: 0,
  summary: { total_owed_minor: 100, customers_owing: 1, overdue_minor: 0 },
});
const movementsPage = (name: string) => ({
  data: [
    {
      id: 1,
      item_id: 1,
      item_name: name,
      quantity_milli: 1000,
      reason: "purchase",
      movement_date: "2026-10-30",
    },
  ],
  total: 1,
  limit: 50,
  offset: 0,
});

beforeEach(() => {
  state.context = { sessionKey: "s", generation: 1, userId: 7, orgId: 21 };
  state.request.mockReset();
});
afterEach(() => vi.restoreAllMocks());

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

test("the customer list keeps the previous page for another filter, but never across organizations", async () => {
  state.request.mockImplementation(
    async (_path: string, options: { query: { q?: string } }) => {
      if (state.context.orgId === 22) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return accountsPage("Beta customer");
      }
      return accountsPage(
        options.query.q ? "Alpha filtered" : "Alpha customer",
      );
    },
  );
  const { result, rerender } = renderHook(
    ({ q }: { q?: string }) => useAccountsList({ q }),
    { wrapper: wrapper(), initialProps: {} as { q?: string } },
  );
  await waitFor(() =>
    expect(result.current.data?.data[0]?.name).toBe("Alpha customer"),
  );

  // Same organization: the new filter's rows load behind the old ones, which stay on screen.
  state.request.mockImplementationOnce(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve(accountsPage("Alpha filtered")), 80),
      ),
  );
  rerender({ q: "x" });
  expect(result.current.data?.data[0]?.name).toBe("Alpha customer");
  expect(result.current.isPlaceholderData).toBe(true);
  await waitFor(() =>
    expect(result.current.data?.data[0]?.name).toBe("Alpha filtered"),
  );

  // Another organization: nothing of Alpha's is shown while Beta's rows are on their way.
  state.context = { ...state.context, orgId: 22 };
  rerender({ q: "x" });
  expect(result.current.data).toBeUndefined();
  expect(result.current.isPlaceholderData).toBe(false);
  await waitFor(() =>
    expect(result.current.data?.data[0]?.name).toBe("Beta customer"),
  );
});

test("the stock movements list never shows another organization's movements while loading", async () => {
  state.request.mockImplementation(async () => {
    if (state.context.orgId === 22) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return movementsPage("Beta rice");
    }
    return movementsPage("Alpha rice");
  });
  const { result, rerender } = renderHook(
    () => useStockMovements({ limit: 50, offset: 0 }),
    { wrapper: wrapper() },
  );
  await waitFor(() =>
    expect(result.current.data?.data[0]?.item_name).toBe("Alpha rice"),
  );
  state.context = { ...state.context, orgId: 22 };
  rerender();
  expect(result.current.data).toBeUndefined();
  await waitFor(() =>
    expect(result.current.data?.data[0]?.item_name).toBe("Beta rice"),
  );
});
