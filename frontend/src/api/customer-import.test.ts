// @vitest-environment node
import { expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { RequestContext } from "./client";
import { refreshAfterCustomerImport } from "./customer-import";

const context: RequestContext = { orgId: 21, userId: 7, sessionKey: "one", generation: 1 };

test("an import refreshes the customer lists, the accounts and the reports (receivables ageing)", async () => {
  const cache = new QueryClient();
  const invalidate = vi.spyOn(cache, "invalidateQueries").mockResolvedValue();
  await refreshAfterCustomerImport(cache, context);
  const resources = invalidate.mock.calls.map((call) => call[0]?.queryKey?.[4]);
  expect(resources.sort()).toEqual(["accounts", "clients", "reports"]);
});
