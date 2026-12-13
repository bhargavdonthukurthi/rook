import { describe, expect, test } from "vitest";
import { presets } from "../organizations/public";
import { searchSettings } from "./settings-search";
import { coreOrg } from "../../test/core-fixtures";

const uaeSubcontractorOrg = {
  ...coreOrg,
  business_type: "subcontractor",
  currency: "AED",
  meta_json: { country: "AE" },
};

const indiaRetailOrg = {
  ...coreOrg,
  business_type: "retail",
  currency: "INR",
  meta_json: { country: "IN" },
};

describe("searchSettings internal index", () => {
  test("supports multi-word queries and partial prefixes inside Settings", () => {
    const bankResults = searchSettings("bank details", {
      orgId: 21,
      modules: presets.subcontractor.modules,
      organization: uaeSubcontractorOrg,
      role: "owner",
    });
    expect(bankResults.some((r) => r.anchorId === "general-bank")).toBe(true);
    expect(bankResults[0]?.href).toContain("/org/21/settings/general?focus=general-bank");

    const retentionResults = searchSettings("ret", {
      orgId: 21,
      modules: presets.subcontractor.modules,
      organization: uaeSubcontractorOrg,
      role: "owner",
    });
    expect(retentionResults.some((r) => r.id === "modules-retention")).toBe(true);

    const dueResults = searchSettings("due days", {
      orgId: 21,
      modules: presets.subcontractor.modules,
      organization: uaeSubcontractorOrg,
      role: "owner",
    });
    expect(dueResults.some((r) => r.anchorId === "general-operations")).toBe(true);
  });

  test("strictly isolates UAE Subcontractor from India GST, UPI, Tally, and Retail POS items", () => {
    expect(
      searchSettings("tally", {
        orgId: 21,
        modules: presets.subcontractor.modules,
        organization: uaeSubcontractorOrg,
        role: "owner",
      }),
    ).toEqual([]);

    expect(
      searchSettings("upi", {
        orgId: 21,
        modules: presets.subcontractor.modules,
        organization: uaeSubcontractorOrg,
        role: "owner",
      }),
    ).toEqual([]);

    expect(
      searchSettings("bill numbers", {
        orgId: 21,
        modules: presets.subcontractor.modules,
        organization: uaeSubcontractorOrg,
        role: "owner",
      }),
    ).toEqual([]);

    const iban = searchSettings("iban", {
      orgId: 21,
      modules: presets.subcontractor.modules,
      organization: uaeSubcontractorOrg,
      role: "owner",
    });
    expect(iban.some((r) => r.id === "general-bank-uae")).toBe(true);
    expect(iban.some((r) => r.id === "general-bank-india")).toBe(false);
  });

  test("strictly isolates India Retail from UAE Arabic, TRN, and Subcontractor Retention items", () => {
    expect(
      searchSettings("arabic", {
        orgId: 21,
        modules: presets.retail.modules,
        organization: indiaRetailOrg,
        role: "owner",
      }),
    ).toEqual([]);

    expect(
      searchSettings("vat 201", {
        orgId: 21,
        modules: presets.retail.modules,
        organization: indiaRetailOrg,
        role: "owner",
      }),
    ).toEqual([]);

    expect(
      searchSettings("retention", {
        orgId: 21,
        modules: presets.retail.modules,
        organization: indiaRetailOrg,
        role: "owner",
      }),
    ).toEqual([]);

    const gstin = searchSettings("gstin", {
      orgId: 21,
      modules: presets.retail.modules,
      organization: indiaRetailOrg,
      role: "owner",
    });
    expect(gstin.some((r) => r.id === "profile-gstin")).toBe(true);

    const upi = searchSettings("upi", {
      orgId: 21,
      modules: presets.retail.modules,
      organization: indiaRetailOrg,
      role: "owner",
    });
    expect(upi.some((r) => r.id === "payments-upi")).toBe(true);
  });

  test("hides admin/owner settings from viewer role", () => {
    expect(
      searchSettings("api key", {
        orgId: 21,
        modules: presets.retail.modules,
        organization: indiaRetailOrg,
        role: "viewer",
      }),
    ).toEqual([]);

    expect(
      searchSettings("delete organization", {
        orgId: 21,
        modules: presets.retail.modules,
        organization: indiaRetailOrg,
        role: "admin",
      }),
    ).toEqual([]);
  });

  test("indexes Timesheets & Payroll workweek and max-hours settings when workforce modules are enabled", () => {
    const maxCap = searchSettings("max hours", {
      orgId: 21,
      modules: [...presets.subcontractor.modules, "employees", "timesheets"],
      organization: uaeSubcontractorOrg,
      role: "owner",
    });
    expect(maxCap.some((r) => r.sectionId === "workforce")).toBe(true);
    expect(maxCap[0]?.href).toContain("/org/21/settings/workforce?focus=workforce-hours-caps");

    expect(
      searchSettings("max hours", {
        orgId: 21,
        modules: ["invoices", "clients"],
        organization: uaeSubcontractorOrg,
        role: "owner",
      }),
    ).toEqual([]);
  });
});
