import { createElement, StrictMode, useState, useEffect } from "react";
import { AuthProvider } from "../../auth/provider";
import { WorkspaceContext } from "../../app/workspace-context";
import { orgSchema } from "../../api/contracts";
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { act, waitFor, render, screen } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { writeRecovery, findWriteRecovery, useWriteRecovery } from "./recovery";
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

test.each(["finance:7:loans", "week:7:2026-10-12"])(
  "StrictMode retains %s recovery after replay, render and close/reopen, then prunes a resolved owner",
  async (key) => {
    const { store, user } = await coreSetup("/org/21/team");
    await waitFor(() => expect(store.getSnapshot().orgId).toBe(21));
    const context = store.capture(21);
    const effects = { setups: 0, cleanups: 0 };
    function Owner() {
      useEffect(() => {
        effects.setups++;
        return () => {
          effects.cleanups++;
        };
      }, []);
      const { recovery, state } = useWriteRecovery(key);
      const [renderCount, forceRender] = useState(0);
      return createElement(
        "div",
        null,
        createElement(
          "output",
          { "data-testid": "recovery-state" },
          JSON.stringify({ ...state, renderCount }),
        ),
        createElement(
          "button",
          { onClick: () => recovery.begin() },
          "Begin recovery",
        ),
        createElement(
          "button",
          {
            onClick: () =>
              recovery.settled([
                {
                  operation: { kind: "save", label: "Tuesday" },
                  ok: true,
                  id: 42,
                },
              ]),
          },
          "Settle recovery",
        ),
        createElement(
          "button",
          { onClick: () => forceRender((n) => n + 1) },
          "Render owner",
        ),
        createElement(
          "button",
          { onClick: () => recovery.accept(state.version) },
          "Accept current read",
        ),
      );
    }
    function Harness() {
      const [open, setOpen] = useState(true);
      return createElement(
        "div",
        null,
        createElement(
          "button",
          { onClick: () => setOpen((v) => !v) },
          open ? "Close recovery" : "Reopen recovery",
        ),
        open ? createElement(Owner) : null,
      );
    }
    render(
      createElement(
        StrictMode,
        null,
        createElement(AuthProvider, {
          store,
          bootstrap: false,
          children: createElement(
            WorkspaceContext.Provider,
            {
              value: {
                context,
                organization: orgSchema.parse(coreOrg),
                modules: ["employees"],
                role: "owner",
              },
            },
            createElement(Harness),
          ),
        }),
      ),
    );
    expect(effects).toEqual({ setups: 2, cleanups: 1 });
    const registeredAfterReplay = findWriteRecovery(store, context, key);
    await user.click(screen.getByRole("button", { name: "Begin recovery" }));
    const state = () =>
      JSON.parse(screen.getByTestId("recovery-state").textContent!);
    expect(state()).toMatchObject({ pending: true, required: true });
    expect(registeredAfterReplay).toBeDefined();
    await user.click(
      screen.getByRole("button", { name: "Accept current read" }),
    );
    expect(state()).toMatchObject({ pending: true, required: true });
    await user.click(screen.getByRole("button", { name: "Settle recovery" }));
    await user.click(screen.getByRole("button", { name: "Render owner" }));
    expect(state()).toMatchObject({
      pending: false,
      required: true,
      receipts: [{ ok: true, id: 42 }],
    });
    await user.click(screen.getByRole("button", { name: "Close recovery" }));
    expect(findWriteRecovery(store, context, key)?.snapshot()).toMatchObject({
      required: true,
      receipts: [{ id: 42 }],
    });
    await user.click(screen.getByRole("button", { name: "Reopen recovery" }));
    expect(state()).toMatchObject({ required: true, receipts: [{ id: 42 }] });
    await user.click(
      screen.getByRole("button", { name: "Accept current read" }),
    );
    expect(state()).toMatchObject({ required: false, receipts: [] });
    await user.click(screen.getByRole("button", { name: "Close recovery" }));
    expect(findWriteRecovery(store, context, key)).toBeUndefined();
  },
);

test("subscription reconnects a live owner and an old read cannot acknowledge a replacement owner", async () => {
  const { store } = await coreSetup("/org/21/team");
  await waitFor(() => expect(store.getSnapshot().orgId).toBe(21));
  const context = store.capture(21),
    key = "week:7:2026-10-12";
  const first = writeRecovery(store, context, key);
  const close = first.subscribe(() => {});
  first.begin();
  first.settled();
  const oldReadVersion = first.snapshot().version;
  first.accept(oldReadVersion);
  close();
  expect(findWriteRecovery(store, context, key)).toBeUndefined();
  const reconnect = first.subscribe(() => {});
  expect(findWriteRecovery(store, context, key)).toBe(first);
  reconnect();
  const replacement = writeRecovery(store, context, key);
  const closeReplacement = replacement.subscribe(() => {});
  replacement.begin();
  replacement.settled();
  const closeOld = first.subscribe(() => {});
  expect(first.snapshot()).toBe(replacement.snapshot());
  first.accept(oldReadVersion);
  expect(replacement.snapshot().required).toBe(true);
  first.begin();
  first.settled([
    { operation: { kind: "save", label: "Wednesday" }, ok: true, id: 43 },
  ]);
  expect(findWriteRecovery(store, context, key)?.snapshot()).toMatchObject({
    required: true,
    receipts: [{ id: 43 }],
  });
  closeOld();
  closeReplacement();
});
