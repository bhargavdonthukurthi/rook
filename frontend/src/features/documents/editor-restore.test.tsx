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
    const design = await screen.findByRole("combobox", {
      name: "Document design",
    });
    expect(document.querySelector(".document-paper-header")).toBeNull();
    expect(document.querySelector(".document-paper-sheet")).toBeNull();
    expect(
      document.querySelector(
        ".document-editor-top > .document-editor-metadata",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("Fullscreen Studio")).toBeNull();
    // One design row replaces the three old controls: no standalone layout or preset select, one customise button.
    expect(screen.queryByRole("combobox", { name: "PDF layout" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Template preset" })).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Customise this document" }),
    ).toHaveLength(1);
    // No design saved yet: the select says so instead of claiming a starter whose look the PDF does not have.
    expect(design).toHaveValue("Default design");
    await chooseOption(user, design, "Clean Minimal");
    expect(design).toHaveValue("Clean Minimal");
    await user.click(
      screen.getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() => expect(payload).toBeDefined());
    expect(payload?.meta_json).toMatchObject({
      keep: true,
      template_customization: {
        presetId: "clean_minimal",
        tableGridStyle: "minimal",
        // Quote and invoice each keep their own heading; a preset never leaks the other kind's.
        documentTitle: kind === "quote" ? "QUOTATION" : "TAX INVOICE",
      },
    });
  });
}
