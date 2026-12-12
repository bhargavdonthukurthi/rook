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
      "project.site_address",
      "doc.valuation_period",
      "doc.billing_period",
      "doc.contract_ref",
      "doc.subcontract_no",
      "doc.variation_ref",
      "project.consultant",
      "doc.reference",
      "totals.previous_billed",
    ])
      expect(keys).toContain(k);
  });

  it("populates subcontracting variables from meta_json/fallbacks and filters by capabilities", async () => {
    const { variablesForSchemaKind } = await import("./variables");
    const subDraft = documentDraft({
      orgId: 1,
      kind: "invoice",
      reference: "PA-04",
      project: "Tower B",
      issueDate: "2026-11-15",
      currencyCode: "AED",
      items: [{ description: "MEP rough-in", quantity: 1, unitPrice: 1000 }],
      metaJson: {
        site_address: "Sector 14, Plot 8",
        subcontract_no: "SC-901",
        billing_period: "01 Nov - 30 Nov 2026",
        variation_ref: "VO-12",
        previous_billed_minor: 500_000,
      },
    });
    const ctx = buildVariableContext(org, subDraft);
    expect(ctx["project.site_address"]).toBe("Sector 14, Plot 8");
    expect(ctx["doc.subcontract_no"]).toBe("SC-901");
    expect(ctx["doc.billing_period"]).toBe("01 Nov - 30 Nov 2026");
    expect(ctx["doc.variation_ref"]).toBe("VO-12");
    expect(ctx["totals.previous_billed"]).toBe("5000.00");

    const retailVars = variablesForSchemaKind("tax_invoice", {
      modules: ["dashboard", "clients", "invoices", "sales", "customer_accounts"],
      organization: { meta_json: {} },
    }).map((v) => v.key);
    expect(retailVars).not.toContain("project.site_address");
    expect(retailVars).not.toContain("doc.subcontract_no");
    expect(retailVars).not.toContain("totals.previous_billed");

    const subVars = variablesForSchemaKind("ipc_payment_app", {
      modules: ["dashboard", "clients", "projects", "quotes", "invoices", "payment_applications"],
      organization: { meta_json: { features: { milestone_billing: true } } },
    }).map((v) => v.key);
    expect(subVars).toContain("project.site_address");
    expect(subVars).toContain("doc.subcontract_no");
    expect(subVars).toContain("doc.billing_period");
    expect(subVars).toContain("doc.variation_ref");
    expect(subVars).toContain("totals.previous_billed");

    const letterWithoutHrOrProjects = variablesForSchemaKind("offer_letter", {
      modules: ["dashboard", "clients", "invoices", "letters"],
      organization: { meta_json: {} },
    }).map((v) => v.key);
    expect(letterWithoutHrOrProjects).not.toContain("employee.name");
    expect(letterWithoutHrOrProjects).not.toContain("offer.salary");
    expect(letterWithoutHrOrProjects).not.toContain("undertaking.project");
    expect(letterWithoutHrOrProjects).toContain("letter.subject");

    const letterWithHrOnly = variablesForSchemaKind("offer_letter", {
      modules: ["dashboard", "employees", "letters"],
      organization: { meta_json: {} },
    }).map((v) => v.key);
    expect(letterWithHrOnly).toContain("employee.name");
    expect(letterWithHrOnly).toContain("offer.salary");
    expect(letterWithHrOnly).not.toContain("undertaking.project");
  });
});
