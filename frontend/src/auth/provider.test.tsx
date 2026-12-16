import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { AuthProvider, browserPersistence } from "./provider";
import { ORG_STORAGE_KEY, SessionStore } from "./session";
import { createAppRoutes } from "../app/router";
import { base, server } from "../test/identity-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

test.each(["getter", "setItem"] as const)(
  "blocked localStorage %s is handled gracefully without writing auth tokens or breaking login",
  async (blocked) => {
    server.use(
      http.get(`${base}/deleted-organizations`, () => HttpResponse.json([])),
    );
    vi.stubGlobal("navigator", {
      locks: {
        request: async (_name: string, work: () => Promise<unknown>) => work(),
      },
    });
    if (blocked === "getter") {
      vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
        throw new DOMException("Storage blocked", "SecurityError");
      });
    } else {
      localStorage.clear();
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Storage blocked", "SecurityError");
      });
    }
    const persistence = browserPersistence();
    const queryClient = new QueryClient();
    const store = new SessionStore({
      baseUrl: "http://api.test",
      queryClient,
      ...persistence,
    });
    await store.login("owner", "pass");
    const router = createMemoryRouter(createAppRoutes(), {
      initialEntries: ["/organizations"],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider store={store} bootstrap={false}>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "Choose an organization" }),
    ).toBeVisible();
    expect(
      screen.queryByText(/could not save this session/),
    ).not.toBeInTheDocument();
    expect(store.getSnapshot().status).toBe("authenticated");
    expect(store.capture().userId).toBe(7);
    expect(persistence.storage.getItem("solohq.auth.v1")).toBeNull();
    expect(persistence.storage.getItem(ORG_STORAGE_KEY)).toBeNull();
  },
);
