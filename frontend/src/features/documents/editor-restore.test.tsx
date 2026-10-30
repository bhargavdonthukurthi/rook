import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
for (const kind of ["quote", "invoice"] as const) {
  test(`${kind} restores top details/full-width items and persists compact template choices`, async () => {
    const row = {
      id: 8,
      org_id: 21,
      kind,
      reference: "DOC-8",
      recipient: "Client Eight",
      status: "draft",
      issue_date: "2026-10-27",
      currency: "AED",
      items_json: "[]",
      meta_json: { keep: true },
    };
    let payload: Record<string, unknown> | undefined;
    server.use(
      http.get(`${base}/organizations/21/documents/8`, () =>
        HttpResponse.json(row),
      ),
      http.get(`${base}/organizations/21/documents/8/transitions`, () =>
        HttpResponse.json({
          kind,
          status: "draft",
          allowed: ["approved"],
          money_locked: false,
          can_record_payment: false,
        }),
      ),
      http.get(`${base}/organizations/21/tax-rates`, () =>
        HttpResponse.json([]),
      ),
      http.put(`${base}/organizations/21/documents/8`, async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...row, ...payload, updated_at: "v2" });
      }),
    );
    const { user } = await coreSetup(
      `/org/21/${kind === "quote" ? "quotes" : "invoices"}/8/edit`,
    );
    const layout = await screen.findByRole("combobox", {
      name: "PDF layout",
    });
    const preset = screen.getByRole("combobox", {
      name: "Template preset",
    });
    expect(document.querySelector(".document-paper-header")).toBeNull();
    expect(document.querySelector(".document-paper-sheet")).toBeNull();
    expect(
      document.querySelector(
        ".document-editor-top > .document-editor-metadata",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Fullscreen Studio")).toBeNull();
    expect(
      screen.getAllByRole("button", {
        name: "Customize template",
        }),
    ).toHaveLength(1);
    await chooseOption(user, layout, /^Compact Clean/);
    await chooseOption(user, preset, "Clean Minimalist");
    await user.click(
      screen.getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() => expect(payload?.pdf_layout).toBe("compact_clean"));
    expect(payload?.meta_json).toMatchObject({
      keep: true,
      template_customization: { tableGridStyle: "minimal" },
    });
  });
}
