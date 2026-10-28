import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { useEffect } from "react";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider, useToast } from "../design-system";
import { SessionStore } from "../auth/session";
import { AuthProvider } from "../auth/provider";
import { memoryStorage, server } from "../test/identity-fixtures";
import { ToastTenantGuard } from "./router";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

type Notify = ReturnType<typeof useToast>["notify"];
const emitted: { notify?: Notify } = {};
function Emitter() {
  const { notify } = useToast();
  useEffect(() => {
    emitted.notify = notify;
  }, [notify]);
  return null;
}
async function setup() {
  const queryClient = new QueryClient();
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  await store.login("owner", "pass");
  store.switchOrg(21);
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <MemoryRouter>
            <ToastTenantGuard />
            <Emitter />
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return store;
}

test("toasts from one organization are cleared when the active organization switches", async () => {
  const store = await setup();
  act(() => {
    emitted.notify?.({ tone: "success", title: "Alpha invoice saved." });
  });
  expect(await screen.findByText("Alpha invoice saved.")).toBeVisible();
  act(() => store.switchOrg(22));
  expect(screen.queryByText("Alpha invoice saved.")).toBeNull();
  // Toasts raised for the new organization are shown normally.
  act(() => {
    emitted.notify?.({ tone: "info", title: "Beta ready." });
  });
  expect(await screen.findByText("Beta ready.")).toBeVisible();
});

test("toasts are cleared on logout so nothing survives into the next session", async () => {
  const store = await setup();
  act(() => {
    emitted.notify?.({ tone: "error", title: "Private failure detail." });
  });
  expect(await screen.findByText("Private failure detail.")).toBeVisible();
  await act(async () => {
    await store.logout();
  });
  expect(screen.queryByText("Private failure detail.")).toBeNull();
});
