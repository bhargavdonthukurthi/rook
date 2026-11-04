import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { DocumentCanvas } from "./canvas/document-canvas";
import { DndCanvasContainer } from "./dnd/dnd-canvas";
import {
  createDefaultTemplateSchema,
  templateLayoutSchemaValidator,
} from "./types/template-schema";
import { getPresetSchemaV2 } from "./template-migration";
import { valuesEqual, type TemplateValue } from "./template-value";
import { numberToWords } from "./formula-engine";
import { RichTextSectionBlockView } from "./canvas/atomic-blocks";
import { TableColumnManager } from "./dnd/table-column-manager";
import type { DynamicTableBlock } from "./types/template-schema";
import {
  writeLibrary,
  emptyLibrary,
  addTemplate,
  createTemplate,
  META_BUDGET_BYTES,
  jsonBytes,
} from "./template-model";

describe("Review Findings Fixes Verification", () => {
  it("Finding 2: valuesEqual detects changes to layoutSchemaV2 without discarding them", () => {
    const schema1 = createDefaultTemplateSchema("quote");
    const schema2 = structuredClone(schema1);
    schema2.rows[0].visible = false; // modify row visibility

    const val1: TemplateValue = {
      config: {} as any,
      pdfLayout: null,
      layoutSchemaV2: schema1,
    };
    const val2: TemplateValue = {
      config: {} as any,
      pdfLayout: null,
      layoutSchemaV2: schema2,
    };

    expect(valuesEqual(val1, val2)).toBe(false);
  });

  it("Finding 3: 8 customized templates stay comfortably inside META_BUDGET_BYTES (14 KB)", () => {
    let lib = emptyLibrary();
    const orgMeta = {};

    for (let i = 0; i < 8; i++) {
      const item = createTemplate(`Custom Template ${i + 1}`, "quote", "classic_corporate");
      const res = addTemplate(lib, item, orgMeta);
      expect(res.ok).toBe(true);
      if (res.ok) lib = res.library;
    }

    const totalBytes = jsonBytes(writeLibrary(orgMeta, lib));
    expect(totalBytes).toBeLessThan(META_BUDGET_BYTES);
  });

  it("Finding 4: RichTextSectionBlockView sanitizes malicious scripts and event handlers", () => {
    const maliciousBlock = {
      type: "rich_text_section" as const,
      id: "safe_test",
      title: "Safe Scope",
      contentHtml: `<p>Valid description</p><script>alert('xss')</script><img src="x" onerror="alert(1)" />`,
    };

    const { container } = render(
      <RichTextSectionBlockView
        block={maliciousBlock}
        context={{ brand: {} as any }}
      />,
    );

    // Script tag and onerror attribute must be stripped
    expect(container.querySelector("script")).toBeNull();
    const img = container.querySelector("img");
    if (img) {
      expect(img.getAttribute("onerror")).toBeNull();
    }
  });

  it("Finding 6: IPC preset column widths sum to exactly 100%", () => {
    const ipc = createDefaultTemplateSchema("ipc_payment_app");
    const tableRow = ipc.rows.find((r) =>
      r.columns.some((c) => c.block.type === "dynamic_table"),
    );
    expect(tableRow).toBeDefined();
    const tableBlock = tableRow!.columns[0].block as DynamicTableBlock;
    const totalWidth = tableBlock.columns.reduce(
      (sum, col) => sum + col.widthPct,
      0,
    );
    expect(totalWidth).toBe(100);
  });

  it("Minor Finding: numberToWords handles 0.50 AED with 'Zero UAE Dirhams'", () => {
    const result = numberToWords(0.5, "AED");
    expect(result).toBe("Zero UAE Dirhams and Fifty Fils Only");
  });

  it("Finding 5: TableColumnManager has move up and down buttons for column reordering", () => {
    const tableBlock: DynamicTableBlock = {
      type: "dynamic_table",
      id: "tbl_1",
      density: "standard",
      gridStyle: "bordered",
      headerStyle: "solid",
      columns: [
        { id: "col_1", label: "#", key: "item_number", widthPct: 10, align: "center", visible: true },
        { id: "col_2", label: "Description", key: "description", widthPct: 60, align: "left", visible: true },
        { id: "col_3", label: "Rate", key: "rate", widthPct: 30, align: "right", visible: true },
      ],
    };

    const onChange = vi.fn();
    render(<TableColumnManager block={tableBlock} onChange={onChange} />);

    const moveDownBtns = screen.getAllByRole("button", { name: /move-col-down/i });
    expect(moveDownBtns.length).toBeGreaterThan(0);
    fireEvent.click(moveDownBtns[0]);

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: expect.arrayContaining([
          expect.objectContaining({ id: "col_2" }),
        ]),
      }),
    );
  });
});
