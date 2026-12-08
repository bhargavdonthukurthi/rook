import { describe, expect, it } from "vitest";
import { letterStarterById } from "./letter-starters";
import { introspectTemplateInputs } from "./template-introspection";
import { createDefaultTemplateSchema } from "./types/template-schema";

describe("introspectTemplateInputs", () => {
  it("detects roster_table, client, project, and PII requirements on HSE undertaking", () => {
    const schema = letterStarterById("starter-letter-undertaking-hse")!.build();
    const reqs = introspectTemplateInputs(schema);
    expect(reqs.hasRosterTable).toBe(true);
    expect(reqs.needsWorkerPii).toBe(true);
    expect(reqs.needsClient).toBe(true);
    expect(reqs.needsProject).toBe(true);
    expect(reqs.needsEmployee).toBe(true);
    expect(reqs.fillableTables).toEqual([]);
  });

  it("synthesizes undeclared {{custom.*}} fields and keeps declared customFields & per_document tables", () => {
    const base = createDefaultTemplateSchema("noc_letter");
    const schema = {
      ...base,
      customFields: [
        {
          key: "gate_number",
          label: "Gate number",
          type: "select" as const,
          options: ["Gate A", "Gate B"],
        },
      ],
      rows: [
        ...base.rows,
        {
          id: "r_custom",
          visible: true,
          columns: [
            {
              id: "c_txt",
              widthPct: 100,
              block: {
                type: "text" as const,
                id: "t_custom",
                text: "Pass for {{custom.gate_number}} and {{custom.vehicle_no}} ({{custom.1}})",
              },
            },
          ],
        },
        {
          id: "r_tbl",
          visible: true,
          columns: [
            {
              id: "c_tbl",
              widthPct: 100,
              block: {
                type: "custom_table" as const,
                id: "tbl_items",
                title: "Tools",
                fillMode: "per_document" as const,
                columns: [{ id: "col1", label: "Tool", widthPct: 100, align: "left" as const }],
                rows: [{ id: "row1", cells: { col1: "Drill" } }],
                density: "standard" as const,
                gridStyle: "bordered" as const,
                headerStyle: "solid" as const,
              },
            },
          ],
        },
      ],
    };
    const reqs = introspectTemplateInputs(schema);
    expect(reqs.customFields.map((f) => f.key)).toEqual([
      "gate_number",
      "vehicle_no",
    ]);
    expect(reqs.customFields[1]).toMatchObject({
      key: "vehicle_no",
      label: "Vehicle no",
      type: "text",
    });
    expect(reqs.fillableTables.map((t) => t.id)).toEqual(["tbl_items"]);
  });
});
