import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { AuthProvider } from "../auth/provider";
import { AUTH_STORAGE_KEY, SessionStore } from "../auth/session";
import { base, gate, identity, memoryStorage, server, tokens } from "../test/identity-fixtures";
import { createAppRoutes } from "./router";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("reload keeps the requested location and hides account data until the session is verified", async () => {
  const pending = gate<void>();
  const storage = memoryStorage();
  storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ sessionKey: "test", session_id: tokens.session_id, refresh_token: tokens.refresh_token }));
  server.use(http.post(`${base}/auth/refresh`, async () => {
    await pending.promise;
    return HttpResponse.json({ tokens, ...identity });
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = new SessionStore({ baseUrl: "http://api.test", storage, queryClient });
  const router = createMemoryRouter(createAppRoutes(), { initialEntries: ["/organizations?from=reload"] });
  render(<QueryClientProvider client={queryClient}><AuthProvider store={store}><RouterProvider router={router} /></AuthProvider></QueryClientProvider>);

  expect(await screen.findByText("Loading workspace")).toBeInTheDocument();
  expect(screen.queryByText("Restoring session")).not.toBeInTheDocument();
  expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
  expect(router.state.location.pathname + router.state.location.search).toBe("/organizations?from=reload");
  await act(async () => pending.resolve());
  await screen.findByRole("heading", { name: "Choose an organization" });
  await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/organizations?from=reload"));
});

test("an expired session still redirects to sign in with the original destination", async () => {
  const storage = memoryStorage();
  storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ sessionKey: "test", session_id: tokens.session_id, refresh_token: tokens.refresh_token }));
  server.use(http.post(`${base}/auth/refresh`, () => HttpResponse.json({ detail: "Session expired" }, { status: 401 })));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = new SessionStore({ baseUrl: "http://api.test", storage, queryClient });
  const router = createMemoryRouter(createAppRoutes(), { initialEntries: ["/org/21/projects?view=active"] });
  render(<QueryClientProvider client={queryClient}><AuthProvider store={store}><RouterProvider router={router} /></AuthProvider></QueryClientProvider>);
  await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
  expect(new URLSearchParams(router.state.location.search).get("returnTo")).toBe("/org/21/projects?view=active");
  expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
});
