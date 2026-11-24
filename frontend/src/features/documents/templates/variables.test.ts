import { describe, expect, it } from "vitest";
import { documentDraft } from "../../../domain/document";
import {
  TEMPLATE_VARIABLES,
  buildVariableContext,
  resolveVariables,
  sampleVariableContext,
} from "./variables";

const org = {
  id: 1,
  name: "Acme",
  address: "1 Road",
  email: "a@acme.test",
  currency: "AED",
};
const draft = documentDraft({
  orgId: 1,
  kind: "invoice",
  reference: "INV-7",
  clientName: "Bob",
  issueDate: "2026-11-01",
  currencyCode: "AED",
  items: [{ description: "x", quantity: 2, unitPrice: 100 }],
});

describe("template variables", () => {
  it("resolves keys inside text, tolerating whitespace, leaving unknown keys", () => {
    const ctx = { "doc.reference": "R1" };
    expect(
      resolveVariables("Ref {{ doc.reference }}/{{doc.reference}} {{nope.x}}", ctx),
    ).toBe("Ref R1/R1 {{nope.x}}");
  });
  it("builds real values and has a sample for every listed key", () => {
    const ctx = buildVariableContext(org, draft);
    expect(ctx["doc.reference"]).toBe("INV-7");
    expect(ctx["client.name"]).toBe("Bob");
    expect(ctx["company.name"]).toBe("Acme");
    expect(ctx["totals.subtotal"]).toBe("200.00");
    expect(ctx["totals.currency"]).toBe("AED");
    const sample = sampleVariableContext("quote");
    for (const v of TEMPLATE_VARIABLES) {
      expect(sample[v.key], v.key).toBeTruthy();
      // A generic entry (custom.<label>) is a pattern: a document holds a value only for the labels it has.
      if (!v.generic) expect(ctx[v.key], v.key).toBeDefined();
    }
  });
  it("has the client tax number: listed, real when the document holds one, empty otherwise", () => {
    expect(TEMPLATE_VARIABLES).toContainEqual({
      key: "client.tax_id",
      label: "Client tax number",
      group: "Client",
    });
    expect(buildVariableContext(org, draft)["client.tax_id"]).toBe("");
    const withNumber = documentDraft({
      orgId: 1,
      kind: "invoice",
      issueDate: "2026-11-01",
      clientTaxId: "29ABCDE1234F1Z5",
    });
    const ctx = buildVariableContext(org, withNumber);
    expect(ctx["client.tax_id"]).toBe("29ABCDE1234F1Z5");
    expect(resolveVariables("Client GSTIN {{client.tax_id}}", ctx)).toBe("Client GSTIN 29ABCDE1234F1Z5");
    expect(sampleVariableContext("invoice")["client.tax_id"]).toBeTruthy();
  });
  it("keeps the legacy canvas tokens", () => {
    const keys = TEMPLATE_VARIABLES.map((v) => v.key);
    for (const k of [
      "doc.issue_date",
      "doc.due_date",
      "project.name",
      "project.plot_number",
      "doc.valuation_period",
      "doc.contract_ref",
      "project.consultant",
      "doc.reference",
    ])
      expect(keys).toContain(k);
  });
});
