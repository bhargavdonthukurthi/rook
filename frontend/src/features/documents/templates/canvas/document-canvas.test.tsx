import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DocumentCanvas } from "./document-canvas";
import { createDefaultTemplateSchema } from "../types/template-schema";
import { getPresetSchemaV2 } from "../template-migration";

describe("DocumentCanvas & Atomic Blocks DOM Rendering", () => {
  it("renders quote default template with 2-column party & metadata row", () => {
    const schema = createDefaultTemplateSchema("quote");
    const { container } = render(
      <DocumentCanvas schema={schema} sampleMode={true} />,
    );

    // Canvas sheet present
    const sheet = container.querySelector(".canvas-a4-sheet");
    expect(sheet).toBeInTheDocument();

    // Check title
    expect(
      screen.getByText("QUOTATION / BILL OF QUANTITIES"),
    ).toBeInTheDocument();

    // Check 2-column layout row
    const partyCol = container.querySelector('[data-col-id="col_party"]');
    const metaCol = container.querySelector('[data-col-id="col_meta"]');
    expect(partyCol).toBeInTheDocument();
    expect(metaCol).toBeInTheDocument();
    expect(partyCol).toHaveStyle({ width: "55%" });
    expect(metaCol).toHaveStyle({ width: "45%" });

    // Check TRN badge
    expect(screen.getAllByText(/TRN:/i).length).toBeGreaterThan(0);

    // Check Waterfall Totals block
    expect(screen.getByText("Subtotal")).toBeInTheDocument();
    expect(screen.getByText(/5% UAE VAT/i)).toBeInTheDocument();
    expect(screen.getByText(/Total Amount \(AED\)/i)).toBeInTheDocument();

    // Check Signature Matrix
    expect(screen.getByText("Authorized Signatory")).toBeInTheDocument();
    expect(screen.getByText("Official Stamp")).toBeInTheDocument();
  });

  it("renders 10-column Interim Payment Application (IPC) table correctly", () => {
    const ipcSchema = getPresetSchemaV2("subcontractor_ipc");
    const { container } = render(
      <DocumentCanvas schema={ipcSchema} sampleMode={true} />,
    );

    expect(
      screen.getByText("INTERIM PAYMENT APPLICATION (IPC)"),
    ).toBeInTheDocument();

    // Verify 10 column headers
    expect(screen.getByText("Contract Qty")).toBeInTheDocument();
    expect(screen.getByText("Rate (AED)")).toBeInTheDocument();
    expect(screen.getByText("Prev Qty")).toBeInTheDocument();
    expect(screen.getByText("Curr Qty")).toBeInTheDocument();
    expect(screen.getByText("Cum Qty")).toBeInTheDocument();
    expect(screen.getByText("Work %")).toBeInTheDocument();

    // Verify IPC Waterfall Totals
    expect(
      screen.getByText("Total Cumulative Work Done"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Less: Previously Certified"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Total Certified for Payment"),
    ).toBeInTheDocument();

    // Verify 3-party signatures (Subcontractor, Main Contractor, Consultant)
    expect(
      screen.getByText(/Prepared By \(Subcontractor\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Verified By \(Main Contractor\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Approved By \(Consultant\)/i)).toBeInTheDocument();
  });

  it("renders table-free Offer Letter without tables or waterfall totals", () => {
    const offerSchema = getPresetSchemaV2("formal_offer_letter");
    const { container } = render(
      <DocumentCanvas schema={offerSchema} sampleMode={true} />,
    );

    expect(
      screen.getByText("FORMAL JOB OFFER LETTER"),
    ).toBeInTheDocument();
    expect(screen.getByText("Offer Terms & Job Scope")).toBeInTheDocument();

    // No table should be present
    expect(container.querySelector("table")).toBeNull();
    // No waterfall totals block
    expect(
      container.querySelector(".waterfall-totals-container"),
    ).toBeNull();
  });

  it("supports clicking a block to trigger onSelectBlock callback", () => {
    let selectedId = "";
    const schema = createDefaultTemplateSchema("quote");
    render(
      <DocumentCanvas
        schema={schema}
        sampleMode={true}
        onSelectBlock={(id) => {
          selectedId = id;
        }}
      />,
    );

    const titleEl = screen.getByText("QUOTATION / BILL OF QUANTITIES");
    titleEl.click();
    expect(selectedId).toBe("doc_title_1");
  });

  it("renders UAE Tax Invoice with 3-part centered title layout (Ref left, TAX INVOICE centered & underlined, Date right)", () => {
    const taxInvoiceSchema = getPresetSchemaV2("uae_tax_invoice");
    const { container } = render(
      <DocumentCanvas schema={taxInvoiceSchema} sampleMode={true} />,
    );

    // Verify 3-column container
    const title3Col = container.querySelector(".doc-title-3col");
    expect(title3Col).toBeInTheDocument();

    // Verify left reference
    const refLeft = container.querySelector(".doc-title-ref-left");
    expect(refLeft).toBeInTheDocument();
    expect(refLeft?.textContent).toContain("Ref:");
    expect(refLeft?.textContent).toContain("INV-2026-0006");

    // Verify center title with underline
    const centerTitle = container.querySelector(".doc-title-center .doc-title-text");
    expect(centerTitle).toBeInTheDocument();
    expect(centerTitle?.textContent).toBe("TAX INVOICE");
    expect(centerTitle).toHaveStyle({ textDecoration: "underline" });

    // Verify right date
    const dateRight = container.querySelector(".doc-title-date-right");
    expect(dateRight).toBeInTheDocument();
    expect(dateRight?.textContent).toContain("Date:");
    expect(dateRight?.textContent).toContain("September 29, 2026");
  });
});
