import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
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
      "owner",
      ["clients", "projects", "invoices", "quotes"],
      { ...coreOrg, meta_json: { ...coreOrg.meta_json, features: { milestone_billing: true } } },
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
    // One design row is the only design control: no layout or preset select and no customise button.
    expect(screen.queryByRole("combobox", { name: "PDF layout" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Template preset" })).toBeNull();
    expect(screen.queryByRole("button", { name: /customise/i })).toBeNull();
    // No design saved yet: the select says so instead of claiming a design the PDF does not have.
    expect(design).toHaveValue("Default design");
    const chosen = kind === "quote" ? "Proposal" : "Commercial invoice";
    await chooseOption(user, design, chosen);
    expect(design).toHaveValue(chosen);
    await user.click(
      screen.getByRole("button", { name: "Save draft" }),
    );
    await waitFor(() => expect(payload).toBeDefined());
    expect(payload?.meta_json).toMatchObject({
      keep: true,
      template_customization: {
        presetId: kind === "quote" ? "proposal" : "commercial_invoice",
        tableGridStyle: kind === "quote" ? "minimal" : "horizontal",
        // Each design keeps its own heading.
        documentTitle: kind === "quote" ? "PROPOSAL" : "INVOICE",
      },
      template_layout_v2: { version: 2, kind: kind === "quote" ? "quote" : "tax_invoice" },
    });
  });
}
