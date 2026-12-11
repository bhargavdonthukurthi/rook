// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../document-engine/renderer";
import type { Organization } from "../../api/contracts";
import { employeeSchema } from "../employees/public";
import { letterStarterById } from "../documents/public";
import type { TemplateItem } from "../documents/public";
import { letterDefaults, undertakingSpec } from "./model";
import { templateLetterSpec, workersToRosterData } from "./template-bridge";

const fonts = {
  regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
  bold: new Uint8Array(
    readFileSync("public/fonts/documents/Inter-Bold-latin.woff"),
  ),
};

const org = {
  id: 21,
  name: "Alpha Contracting LLC",
  currency: "AED",
  address: "Industrial Area 2, Dubai",
  email: "info@alpha.test",
  phone: "+971 4 000 0000",
  tax_id: "100200300",
  meta_json: {},
} as unknown as Organization;

describe("letters template bridge", () => {
  it("maps selected workers and overrides without leaking masked PII", () => {
    const visible = employeeSchema.parse({
      id: 1,
      org_id: 21,
      name: "Udai Kiran",
      role: "Electrician",
      nationality: "Indian",
      national_id: "784200095962096",
      passport_expiry: "2028-03-29",
      pii_masked: false,
    });
    const masked = employeeSchema.parse({
      id: 2,
      org_id: 21,
      name: "Hidden Worker",
      role: "Helper",
      nationality: "Indian",
      national_id: "••096",
      pii_masked: true,
    });
    const rows = workersToRosterData("Alpha Contracting LLC", [visible, masked], {
      "1": { designation: "FOREMAN", company_name: "AC" },
    });
    expect(rows[0]).toMatchObject({
      name: "Udai Kiran",
      designation: "FOREMAN",
      document_id: "784200095962096",
      eid_expiry: "29/03/2028",
      company_code: "AC",
    });
    expect(rows[1]?.document_id).toBe("");
  });

  it("renders a saved HSE undertaking template end to end via schemaToPdfBlocks", async () => {
    const schema = letterStarterById("starter-letter-undertaking-hse")!.build();
    const item: TemplateItem = {
      id: "tpl-hse-1",
      name: "Custom HSE Undertaking",
      kind: "letter",
      category: "undertaking",
      layoutSchemaV2: schema,
      updatedAt: "2026-12-07T00:00:00Z",
    };
    const worker = employeeSchema.parse({
      id: 101,
      org_id: 21,
      name: "Vishal Kumar",
      role: "Technician",
      nationality: "Indian",
      national_id: "7841992907177455",
      pii_masked: false,
    });
    const spec = templateLetterSpec(
      org,
      {
        ...letterDefaults("Alpha Contracting LLC", "2026-12-07"),
        type: "undertaking",
        client_name: "AG Engineering & Power",
        client_short_name: "AGEPC",
        client_address: "Plot 12, Dubai South",
        po_box: "54321",
        attn: "Safety Manager",
        project: "District Cooling Plant",
        project_site: "AZIZI DCP",
        hr_name: "Site Director",
        worker_ids: [101],
        worker_overrides: {
          "101": { designation: "ELE", company_name: "AC" },
        },
      },
      item,
      [worker],
    );
    expect(spec.titleFirstPageOnly).toBe(true);
    expect(spec.titleStrip).toMatchObject({
      title: "UNDERTAKING LETTER",
      align: "center",
    });
    const tableBlock = spec.blocks.find((b) => b.type === "table");
    expect(tableBlock).toBeDefined();
    if (tableBlock?.type === "table") {
      expect(tableBlock.table.rows[0]).toEqual([
        "1.",
        "VISHAL KUMAR",
        "INDIAN",
        "ELE",
        "7841992907177455",
        "AC",
      ]);
    }
    const bytes = await renderPdfBytes({ ...spec, fonts });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  }, 30_000);

  it("gates disabled undertaking fields and reorders/hides roster columns in both built-in and saved templates", () => {
    const hseStarter = letterStarterById("starter-letter-undertaking-hse")!;
    const worker = employeeSchema.parse({
      id: 101,
      org_id: 21,
      name: "Vishal Kumar",
      role: "Electrician",
      nationality: "Indian",
      department: "MEP",
      national_id: "7841992907177455",
      pii_masked: false,
    });
    const formValues = {
      ...letterDefaults("Alpha Contracting LLC", "2026-10-30"),
      type: "undertaking" as const,
      undertaking_template: "inline_table" as const,
      client_name: "Carawan Engineering",
      client_short_name: "Carawan",
      client_address: "Plot 12, Dubai South",
      po_box: "54321",
      attn: "Safety Manager",
      project: "District Cooling Plant",
      project_site: "AZIZI DCP",
      details: "Custom mobilization clause.",
      hr_name: "Site Director",
      worker_ids: [101],
      undertaking_visible_fields: {
        po_box: false,
        attn: false,
        details: false,
        hr_name: false,
      },
      undertaking_columns: [
        { key: "row_number" as const, label: "#", visible: true },
        { key: "name" as const, label: "Worker Name", visible: true },
        { key: "department" as const, label: "Trade Dept", visible: true },
        { key: "nationality" as const, label: "Nationality", visible: false },
        { key: "designation" as const, label: "Role", visible: true },
      ],
    };

    const builtInSpec = undertakingSpec(org, formValues, [worker]);
    const builtInText = JSON.stringify(builtInSpec.blocks);
    expect(builtInText).not.toContain("54321");
    expect(builtInText).not.toContain("Safety Manager");
    expect(builtInText).not.toContain("Custom mobilization clause.");
    expect(builtInText).not.toContain("Site Director");
    const builtInTable = builtInSpec.blocks.find((b) => b.type === "table");
    expect(builtInTable?.type === "table" && builtInTable.table.headers).toEqual([
      "#",
      "Worker Name",
      "Trade Dept",
      "Role",
    ]);
    expect(builtInTable?.type === "table" && builtInTable.table.rows[0]).toEqual([
      "1.",
      "VISHAL KUMAR",
      "MEP",
      "ELECTRICIAN",
    ]);

    const item: TemplateItem = {
      id: "t-hse-custom",
      name: hseStarter.name,
      kind: "letter",
      category: hseStarter.category,
      layoutSchemaV2: hseStarter.schema,
      updatedAt: "2026-10-30T00:00:00Z",
    };
    const customSpec = templateLetterSpec(org, formValues, item, [worker]);
    const customTable = customSpec.blocks.find((b) => b.type === "table");
    expect(customTable?.type === "table" && customTable.table.headers).toEqual([
      "#",
      "Worker Name",
      "Trade Dept",
      "Role",
    ]);
    const customText = JSON.stringify(customSpec.blocks);
    expect(customText).not.toContain("54321");
    expect(customText).not.toContain("Safety Manager");
    expect(customText).not.toContain("Custom mobilization clause.");
  });
});
