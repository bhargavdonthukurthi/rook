// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { mockShaper } from "../../../document-engine/engine-fixtures.test-util";
import { pageOps, texts } from "../../../document-engine/content-ops.test-util";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { DESIGN_DEFS } from "./template-designs";
import { getTemplateConfig } from "../template-customization";
import { buildVariableContext } from "./variables";
import type { DocumentTitleBlock, TemplateLayoutSchema } from "./types/template-schema";

// D4: a starter design's title block set to "Reference left, title centred, date right" with the date on must print the
// date at the right of the strip on the standard page, for the preview and for a real document alike.

const org = { id: 21, name: "Alpha Contracting", currency: "AED", brand_color: "0F3284", meta_json: {} };

function taxInvoice(edit: (title: DocumentTitleBlock) => void): TemplateLayoutSchema {
  const schema = DESIGN_DEFS.find((d) => d.id === "tax_invoice")!.build();
  const title = schema.rows
    .flatMap((r) => r.columns)
    .map((c) => c.block)
    .find((b): b is DocumentTitleBlock => b.type === "document_title")!;
  edit(title);
  // Standard Helvetica (no font files) cannot encode multi-line text: keep the header, title and item table.
  schema.rows = schema.rows.filter((row) =>
    row.columns.every((c) => ["company_header", "document_title", "dynamic_table"].includes(c.block.type)),
  );
  return schema;
}
const threePart = (title: DocumentTitleBlock) => {
  title.layoutStyle = "center_title_ref_left_date_right";
  title.showDate = true;
  title.dateLabel = "Date:";
};
function draftOf(schema: TemplateLayoutSchema, issueDate = "2026-11-25") {
  const d = newDocument(org, "invoice", issueDate);
  d.reference = "INV-7";
  d.clientName = "Client Co";
  d.items = [{ description: "Cable", quantity: 1, unitPrice: 5, type: "standard" as const }];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return d;
}

describe("the standard page's three-part title strip on a starter design", () => {
  it("hands the strip the reference at the left and the date at the right", () => {
    const schema = taxInvoice(threePart);
    const d = draftOf(schema);
    const printed = schemaToPdfBlocks({
      schema,
      draft: d,
      org,
      tmpl: getTemplateConfig(d.metaJson, org as never, d.kind),
      ctx: buildVariableContext(org, d),
    });
    expect(printed.titleStrip).toMatchObject({ align: "center", left: "Invoice no.: INV-7", right: "Date: 2026-11-25" });
  });

  it("draws the date inside the right 40% of the page", async () => {
    const spec = documentPdfSpec(org, draftOf(taxInvoice(threePart)));
    expect(spec.titleStrip?.right).toBe("Date: 2026-11-25");
    const [first] = await pageOps(await renderPdfBytes({ shaper: mockShaper, ...spec }));
    const date = texts(first!).find((t) => t.text === "Date: 2026-11-25");
    expect(date).toBeDefined();
    expect(date!.x).toBeGreaterThan(595.28 * 0.6);
  });
});

describe("the live preview of a starter design", () => {
  it("prints the full tax invoice's date at the right of the strip", async () => {
    const { previewDraft } = await import("./sample");
    const schema = DESIGN_DEFS.find((d) => d.id === "tax_invoice")!.build();
    const title = schema.rows
      .flatMap((r) => r.columns)
      .map((c) => c.block)
      .find((b): b is DocumentTitleBlock => b.type === "document_title")!;
    threePart(title);
    const spec = documentPdfSpec(
      org as never,
      previewDraft(
        { ...org, meta_json: {} } as never,
        "invoice",
        { config: getTemplateConfig({}, org as never, "invoice"), pdfLayout: null, layoutSchemaV2: schema },
        "2026-11-25",
      ),
    );
    expect(spec.titleStrip?.right).toBe("Date: 2026-11-25");
    // Only the header and the strip are under test: the body's multi-line text needs an embedded font.
    const bytes = await renderPdfBytes({ shaper: mockShaper, ...spec, blocks: [] });
    const [first] = await pageOps(bytes);
    const date = texts(first!).find((t) => t.text === "Date: 2026-11-25");
    expect(date).toBeDefined();
    expect(date!.x).toBeGreaterThan(595.28 * 0.6);
  });
});

describe("the date flag of a title block", () => {
  it("prints the date only for showDate: true (the inspector's switch reads the flag the same way)", () => {
    const stripOf = (edit: (title: DocumentTitleBlock) => void) => {
      const schema = taxInvoice(edit);
      return documentPdfSpec(org, draftOf(schema)).titleStrip;
    };
    expect(stripOf((t) => (t.layoutStyle = "center_title_ref_left_date_right"))?.right).toBeUndefined();
    expect(stripOf(threePart)?.right).toBe("Date: 2026-11-25");
    expect(
      stripOf((t) => {
        threePart(t);
        t.dateFormat = "long";
      })?.right,
    ).toBe("Date: November 25, 2026");
  });
});
