import { test, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { screen, waitFor, act, configure } from "@testing-library/react";
import { coreSetup, coreClient } from "../../test/core-fixtures";
import { server, gate, base } from "../../test/identity-fixtures";
const pdf = vi.hoisted(() => ({ render: vi.fn() }));
// Defer only native PDF work, retaining route, session, APIs and statement spec.
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  configure({ reactStrictMode: false });
});
afterAll(() => server.close());
async function setup() {
  pdf.render.mockClear();
  configure({ reactStrictMode: true });
  const create = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const revoke = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(() => undefined);
  const route = await coreSetup("/org/21/clients/4");
  const button = await screen.findByRole("button", {
    name: "View Statement of Account PDF",
  });
  await waitFor(() => expect(button).toBeEnabled());
  return { ...route, create, revoke, button };
}
test.each(["client", "exit", "tenant"])(
  "pending statement cannot create a URL after %s navigation",
  async (destination) => {
    const pending = gate<Blob>();
    pdf.render.mockReturnValue(pending.promise);
    const { user, router, queryClient, create, revoke, button } = await setup();
    await user.click(button);
    await waitFor(() => expect(pdf.render).toHaveBeenCalledTimes(1));
    // The seeded second client must survive the refetch the new route triggers (otherwise a slow run
    // races the refetch and the heading disappears).
    if (destination === "client")
      server.use(
        http.get(`${base}/organizations/:id/clients`, () =>
          HttpResponse.json([
            coreClient,
            { ...coreClient, id: 5, name: "Other legal client", meta_json: {} },
          ]),
        ),
      );
    if (destination === "client")
      await act(async () => {
        queryClient.setQueriesData(
          { predicate: (q) => q.queryKey.includes("clients") },
          [
            coreClient,
            { ...coreClient, id: 5, name: "Other legal client", meta_json: {} },
          ],
        );
      });
    await act(() =>
      router.navigate(
        destination === "client"
          ? "/org/21/clients/5"
          : destination === "tenant"
            ? "/org/22/clients"
            : "/org/21/clients",
      ),
    );
    if (destination === "client")
      // The client record page imports a heavy chain; give the first render room under full-suite load.
      await screen.findByRole(
        "heading",
        { name: "Other legal client" },
        { timeout: 8000 },
      );
    await act(async () => {
      pending.resolve(new Blob(["PDF"], { type: "application/pdf" }));
    });
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(screen.queryByTitle("Statement of Account PDF")).toBeNull();
  },
);
test("statement close, replacement and route exit release each current URL and keep record filename", async () => {
  pdf.render.mockResolvedValue(new Blob(["PDF"], { type: "application/pdf" }));
  const { user, router, button, revoke } = await setup();
  await user.click(button);
  await screen.findByTitle("Statement of Account PDF");
  expect(screen.getByRole("link", { name: "Download PDF" })).toHaveAttribute(
    "download",
    "statement-4.pdf",
  );
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(revoke).toHaveBeenCalledWith("blob:first");
  await user.click(button);
  await screen.findByTitle("Statement of Account PDF");
  await act(() => router.navigate("/org/21/clients"));
  expect(revoke.mock.calls.map(([url]) => url)).toEqual([
    "blob:first",
    "blob:second",
  ]);
});
