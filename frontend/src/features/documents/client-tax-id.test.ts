import { describe, expect, it } from "vitest";
import { documentDraft, draftFromJson, draftToJson } from "../../domain/document";
import { milestoneInvoiceDraft } from "../billing/public";
import { documentPayload, documentRowSchema, toDraft } from "./model";
import { documentFormSchema, formDefaults, formDraft } from "./schemas";

const row = (meta: Record<string, unknown> = {}) =>
  documentRowSchema.parse({
    id: 7,
    org_id: 21,
    kind: "invoice",
    status: "draft",
    reference: "I7",
    recipient: "Client",
    issue_date: "2026-10-10",
    currency: "AED",
    items_json: "[]",
    meta_json: meta,
  });

describe("the client's tax number on a document", () => {
  it("is empty when the document never had one, and the payload carries no key", () => {
    const d = toDraft(row(), "AED");
    expect(d.clientTaxId).toBe("");
    expect(documentPayload(d).meta_json).not.toHaveProperty("client_tax_id");
  });

  it("is read from the stored meta_json and written back trimmed", () => {
    const d = toDraft(row({ client_tax_id: "29ABCDE1234F1Z5" }), "AED");
    expect(d.clientTaxId).toBe("29ABCDE1234F1Z5");
    expect(documentPayload(d).meta_json).toMatchObject({ client_tax_id: "29ABCDE1234F1Z5" });
    expect(documentPayload({ ...d, clientTaxId: "  TRN-9 " }).meta_json).toMatchObject({ client_tax_id: "TRN-9" });
  });

  it("clearing it removes a stale stored value from the payload", () => {
    const d = toDraft(row({ client_tax_id: "OLD" }), "AED");
    const payload = documentPayload({ ...d, clientTaxId: "  ", metaJson: { ...d.metaJson } });
    expect(payload.meta_json).not.toHaveProperty("client_tax_id");
  });

  it("round-trips through the editor form", () => {
    const base = toDraft(row({ client_tax_id: "OLD" }), "AED");
    const form = formDefaults(base);
    expect(form.clientTaxId).toBe("OLD");
    expect(documentFormSchema.safeParse({ ...form, clientTaxId: "X".repeat(51) }).success).toBe(false);
    const edited = formDraft(base, { ...form, clientTaxId: " NEW-1 " });
    expect(edited.clientTaxId).toBe("NEW-1");
    expect(edited.metaJson.client_tax_id).toBe("NEW-1");
    const cleared = formDraft(base, { ...form, clientTaxId: "" });
    expect(cleared.clientTaxId).toBe("");
    expect(cleared.metaJson).not.toHaveProperty("client_tax_id");
    expect(documentPayload(cleared).meta_json).not.toHaveProperty("client_tax_id");
  });

  it("survives the local draft JSON through the meta_json it lives in", () => {
    const d = documentDraft({
      orgId: 1,
      kind: "invoice",
      issueDate: "2026-10-10",
      metaJson: { client_tax_id: "LOCAL-1" },
    });
    expect(draftFromJson(draftToJson(d)).clientTaxId).toBe("LOCAL-1");
  });

  it("starts from the saved client on a milestone invoice", () => {
    const d = milestoneInvoiceDraft(
      { id: 1, currency: "AED" },
      { id: 2, client_id: 3, name: "Tower" },
      { id: 1, title: "M", amount: 100, billing_percentage: 10 },
      { id: 3, name: "Acme", tax_id: "ACME-1", email: "", address: "", meta_json: {} } as never,
    );
    expect(d.clientTaxId).toBe("ACME-1");
  });
});
