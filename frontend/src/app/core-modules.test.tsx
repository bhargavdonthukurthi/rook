import { test, expect, beforeAll, afterAll, afterEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup, coreClient, coreProject } from "../test/core-fixtures";
import { base, server } from "../test/identity-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test.each([
  "/org/21/clients",
  "/org/21/clients/4",
  "/org/21/projects",
  "/org/21/projects/5",
])(
  "disabled owning module blocks direct %s before any feature mount even with shadow-mode successful endpoints",
  async (path) => {
    const { queryClient } = await coreSetup(path, "owner", ["invoices"]);
    let featureReads = 0;
    server.use(
      http.get(`${base}/organizations/21/clients`, () => {
        featureReads++;
        return HttpResponse.json([coreClient]);
      }),
      http.get(`${base}/organizations/21/projects`, () => {
        featureReads++;
        return HttpResponse.json([coreProject]);
      }),
      http.get(`${base}/organizations/21/projects/:id`, () => {
        featureReads++;
        return HttpResponse.json(coreProject);
      }),
      http.get(`${base}/organizations/21/projects/:id/:child`, () => {
        featureReads++;
        return HttpResponse.json([]);
      }),
    );
    await screen.findByRole("heading", { name: "Page unavailable" });
    expect(featureReads).toBe(0);
    expect(
      screen.queryByRole("button", {
        name: /Add client|Create project|Edit client|Edit project/,
      }),
    ).toBeNull();
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .some(
          (q) =>
            q.queryKey.includes("clients") ||
            q.queryKey.includes("projects") ||
            q.queryKey.includes("project"),
        ),
    ).toBe(false);
  },
);
test.each(["clients", "projects"] as const)(
  "disable %s and revisit list/detail blocks workflows without deleting records",
  async (module) => {
    const { user, router } = await coreSetup(`/org/21/${module}`);
    let enabled = ["clients", "projects", "invoices"];
    let reads = 0;
    server.use(
      http.get(`${base}/organizations/21/modules`, () =>
        HttpResponse.json(enabled),
      ),
      http.put(`${base}/organizations/21/modules`, async ({ request }) => {
        enabled = ((await request.json()) as { enabled_modules: string[] })
          .enabled_modules;
        return HttpResponse.json(enabled);
      }),
      http.get(`${base}/organizations/21/${module}`, () => {
        reads++;
        return HttpResponse.json(
          module === "clients" ? [coreClient] : [coreProject],
        );
      }),
    );
    await screen.findByRole("heading", {
      name: module === "clients" ? "Clients" : "Projects",
    });
    await act(() => router.navigate("/org/21/settings/modules"));
    await user.click(
      await screen.findByRole("switch", {
        name: module === "clients" ? "Clients" : "Projects",
      }),
    );
    // Hiding a module now asks for confirmation (design-standard: settings Modules).
    await user.click(
      await screen.findByRole("button", { name: "Hide module" }),
    );
    await waitFor(() => expect(enabled.includes(module)).toBe(false));
    const before = reads;
    for (const path of [
      `/org/21/${module}`,
      `/org/21/${module}/${module === "clients" ? 4 : 5}`,
    ]) {
      await act(() => router.navigate(path));
      await screen.findByRole("heading", { name: "Page unavailable" });
      expect(reads).toBe(before);
    }
    await act(() => router.navigate("/org/21/settings/modules"));
    await user.click(
      await screen.findByRole("switch", {
        name: module === "clients" ? "Clients" : "Projects",
      }),
    );
    await waitFor(() => expect(enabled.includes(module)).toBe(true));
    await act(() => router.navigate(`/org/21/${module}`));
    expect(
      await screen.findByRole("link", {
        name: module === "clients" ? "Short Client" : "Site",
      }),
    ).toBeVisible();
  },
);
