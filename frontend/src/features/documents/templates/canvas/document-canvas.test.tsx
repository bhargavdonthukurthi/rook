import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DocumentCanvas } from "./document-canvas";
import { DESIGNS, designSchema } from "../template-model";
import type { TemplateLayoutSchema } from "../types/template-schema";

const blocksOf = (schema: TemplateLayoutSchema) =>
  schema.rows.flatMap((row) => row.columns.map((column) => column.block));

describe("DocumentCanvas renders every built-in design", () => {
  it.each(DESIGNS.map((design) => [design.id, design] as const))(
    "%s: the sheet, every visible row and every block type",
    (_id, design) => {
      const schema = designSchema(design);
      const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
      expect(container.querySelector(".canvas-a4-sheet")).toBeInTheDocument();
      for (const row of schema.rows.filter((r) => r.visible !== false))
        expect(container.querySelector(`[data-row-id="${row.id}"]`)).toBeInTheDocument();
      for (const block of blocksOf(schema))
        expect(
          container.querySelector(`[data-block-id="${block.id}"], [data-block-type="${block.type}"]`),
        ).toBeInTheDocument();
    },
  );

  it("a letter design has no table and no totals block", () => {
    const schema = designSchema("offer_letter");
    const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelector(".waterfall-totals-container")).toBeNull();
  });

  it("the payment application design is landscape with a wide table", () => {
    const schema = designSchema("ipc_payment_application");
    expect(schema.pageConfig.orientation).toBe("landscape");
    const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
    expect(container.querySelectorAll("table th").length).toBeGreaterThanOrEqual(8);
  });

  it("the tax invoice design carries the standard heading", () => {
    const schema = designSchema("tax_invoice");
    render(<DocumentCanvas schema={schema} sampleMode={true} />);
    expect(screen.getByText(/tax invoice/i)).toBeInTheDocument();
  });
});

describe("DocumentCanvas behaviour", () => {
  it("supports clicking a block to trigger onSelectBlock callback", () => {
    let selectedId = "";
    const schema = designSchema("quotation");
    const titleBlock = blocksOf(schema).find((block) => block.type === "document_title")!;
    const { container } = render(
      <DocumentCanvas
        schema={schema}
        sampleMode={true}
        onSelectBlock={(id) => {
          selectedId = id;
        }}
      />,
    );
    // A click anywhere inside the block selects it (the wrapper is not an interactive role).
    const titleEl = container.querySelector(
      '[data-block-type="document_title"] .doc-title-text',
    ) as HTMLElement;
    titleEl.click();
    expect(selectedId).toBe(titleBlock.id);
    // The keyboard way: the named button in the block's corner.
    selectedId = "";
    screen.getByRole("button", { name: /^Edit Document title, row \d+$/ }).click();
    expect(selectedId).toBe(titleBlock.id);
  });

  it("is the read-only sheet: hidden rows are left out, with no editing chrome", () => {
    const schema = designSchema("quotation");
    schema.rows[1]!.visible = false;
    const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
    expect(container.querySelector(`[data-row-id="${schema.rows[1]!.id}"]`)).toBeNull();
    expect(container.querySelector(".studio-row-toolbar")).toBeNull();
    expect(container.querySelector('[data-testid="margin-guides"]')).toBeNull();
  });

  it("renders payment terms and bank details blocks", () => {
    const schema = designSchema("blank_invoice");
    schema.rows = [
      {
        id: "row_terms_bank",
        visible: true,
        columns: [
          {
            id: "col_terms",
            widthPct: 50,
            block: {
              type: "payment_terms",
              id: "terms_1",
              title: "Payment Terms:",
              terms: ["Due within 30 days.", "Retention released on handover."],
            },
          },
          {
            id: "col_bank",
            widthPct: 50,
            block: {
              type: "bank_details",
              id: "bank_1",
              accountName: "Account holder",
              accountNumber: "000111222",
              iban: "XX00 TEST 0000 0000",
              bankName: "Test Bank",
            },
          },
        ],
      },
    ];
    const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
    expect(screen.getByText("Payment Terms:")).toBeInTheDocument();
    expect(screen.getByText(/Retention released on handover/i)).toBeInTheDocument();
    expect(screen.getByText("XX00 TEST 0000 0000")).toBeInTheDocument();
    expect(container.querySelector(".doc-bank-card")).toBeInTheDocument();
  });

  it("renders watermark overlay when configured", () => {
    const schema = designSchema("quotation");
    schema.pageConfig.watermark = {
      enabled: true,
      url: "https://example.com/logo.png",
      opacityPct: 8,
    };
    const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
    const watermark = container.querySelector(".doc-watermark-overlay");
    expect(watermark).toBeInTheDocument();
    expect(watermark).toHaveStyle({ opacity: "0.08" });
    expect(watermark?.querySelector("img")).toHaveAttribute("src", "https://example.com/logo.png");
  });

  it("the commercial invoice design draws a ruled totals waterfall", () => {
    const schema = designSchema("commercial_invoice");
    const { container } = render(<DocumentCanvas schema={schema} sampleMode={true} />);
    expect(container.querySelector(".waterfall-totals-container")).toBeInTheDocument();
    expect(screen.getByText(/subtotal/i)).toBeInTheDocument();
  });
});
