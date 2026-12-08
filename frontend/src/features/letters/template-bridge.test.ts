// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../document-engine/renderer";
import type { Organization } from "../../api/contracts";
import { employeeSchema } from "../employees/model";
import { letterStarterById } from "../documents/templates/letter-starters";
import type { TemplateItem } from "../documents/templates/template-model";
import { letterDefaults } from "./model";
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
});
