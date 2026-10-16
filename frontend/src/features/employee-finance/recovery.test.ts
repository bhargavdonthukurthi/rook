import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { writeRecovery } from "./recovery";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("recovery keeps only safe outcome summaries and clears them on logout/session replacement", async () => {
  const { store, queryClient, storage } = await coreSetup("/org/21/team");
  await waitFor(() => expect(store.getSnapshot().orgId).toBe(21));
  const context = store.capture(21);
  const journal = writeRecovery(store, context, "week:7:2026-10-12");
  journal.begin();
  const outcome = {
    operation: {
      kind: "save" as const,
      label: "2026-10-13 / row 1",
      body: { notes: "Private draft must not be retained" },
    },
    ok: true,
    id: 42,
  };
  journal.settled([outcome]);
  expect(journal.snapshot().receipts).toEqual([
    {
      operation: { kind: "save", label: "2026-10-13 / row 1" },
      ok: true,
      id: 42,
    },
  ]);
  expect(JSON.stringify(journal.snapshot())).not.toContain("Private draft");
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  expect(
    JSON.stringify(
      [...queryClient.getQueryCache().getAll()].map((q) => q.state.data),
    ),
  ).not.toContain("Private draft");
  expect(JSON.stringify([...storage.entries])).not.toContain("Private draft");
  await act(() => store.logout());
  expect(journal.snapshot().required).toBe(false);
  expect(journal.snapshot().receipts).toEqual([]);
  journal.settled([outcome]);
  expect(journal.snapshot().receipts).toEqual([]);
});
