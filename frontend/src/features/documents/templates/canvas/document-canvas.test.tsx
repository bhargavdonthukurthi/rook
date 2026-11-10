/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { DocumentCanvas } from "./document-canvas";
import {
  createDefaultTemplateSchema,
  createCommercialTaxInvoiceSchema,
  type TemplateLayoutSchema,
} from "../types/template-schema";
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
    render(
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

  it("renders BankDetailsBlock and PaymentTermsBlock matching INV-2026-0006", () => {
    const schema: TemplateLayoutSchema = {
      version: 2,
      kind: "tax_invoice",
      pageConfig: {
        size: "A4",
        orientation: "portrait",
        isPreprintedLetterhead: false,
        marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
        fontFamilyEn: "Inter",
        fontFamilyAr: "Cairo",
        baseFontSizePt: 10,
      },
      brandConfig: {
        accentColor: "#0F172A",
        secondaryTintColor: "#F8FAFC",
        headerLayout: "bilingual_3col",
        showLogo: true,
        showArabicName: true,
        showTagline: false,
        showContactDetails: true,
        showTrn: true,
        trnLabel: "TRN:",
        showCrn: false,
        crnLabel: "CRN:",
      },
      rows: [
        {
          id: "row_terms_bank",
          visible: true,
          columns: [
            {
              id: "col_terms",
              widthPct: 100,
              block: {
                type: "payment_terms",
                id: "terms_1",
                title: "Payment Terms:",
                terms: [
                  "90% Progress payment due within 30 days.",
                  "10% Retention upon final inspection & handover.",
                ],
              },
            },
            {
              id: "col_bank",
              widthPct: 100,
              block: {
                type: "bank_details",
                id: "bank_1",
                accountName: "NIKITH NOVA TECHNICAL SERVICES LLC",
                accountNumber: "144622145200011",
                iban: "AE62 0030 0144 6221 4920 001",
                bankName: "Abu Dhabi Commercial Bank (ADCB)",
                branch: "Al Jurf Branch, Ajman - UAE",
                swiftCode: "ADCBAEAA",
              },
            },
          ],
        },
      ],
    };

    const { container } = render(
      <DocumentCanvas schema={schema} sampleMode={true} />,
    );
    expect(screen.getByText("Payment Terms:")).toBeInTheDocument();
    expect(
      screen.getByText(/10% Retention upon final inspection/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText("AE62 0030 0144 6221 4920 001"),
    ).toBeInTheDocument();
    expect(container.querySelector(".doc-bank-card")).toBeInTheDocument();
  });

  it("renders watermark overlay when configured", () => {
    const schema = createDefaultTemplateSchema("quote");
    schema.pageConfig.watermark = {
      enabled: true,
      url: "https://example.com/logo.png",
      opacityPct: 8,
    };

    const { container } = render(
      <DocumentCanvas schema={schema} sampleMode={true} />,
    );

    const watermark = container.querySelector(".doc-watermark-overlay");
    expect(watermark).toBeInTheDocument();
    expect(watermark).toHaveStyle({ opacity: "0.08" });
    const img = watermark?.querySelector("img");
    expect(img).toHaveAttribute("src", "https://example.com/logo.png");
  });

  it("renders payment details and financial totals breakdown matching INV-0009", () => {
    const taxInvoiceSchema = createCommercialTaxInvoiceSchema();
    const { container } = render(
      <DocumentCanvas schema={taxInvoiceSchema} sampleMode={true} />,
    );

    // Verify Clean-Ruled Waterfall Totals Container
    const waterfall = container.querySelector(".waterfall-totals-container.clean-ruled");
    expect(waterfall).toBeInTheDocument();

    // Verify Line Items in Waterfall Totals
    expect(screen.getByText("Subtotal")).toBeInTheDocument();
    expect(screen.getByText("AED 713.00")).toBeInTheDocument();

    expect(screen.getByText("Discount (5%)")).toBeInTheDocument();
    expect(screen.getByText("-AED 35.65")).toBeInTheDocument();

    expect(screen.getByText("Tax (5%)")).toBeInTheDocument();
    expect(screen.getByText("AED 33.87")).toBeInTheDocument();

    expect(screen.getByText("Shipping Charges")).toBeInTheDocument();
    expect(screen.getAllByText("AED 78.00").length).toBe(3); // Shipping, Adjustment, Round Off

    expect(screen.getByText("Adjustment")).toBeInTheDocument();
    expect(screen.getByText("Round Off")).toBeInTheDocument();

    expect(screen.getByText("Gross Total")).toBeInTheDocument();
    expect(screen.getByText("AED 945.22")).toBeInTheDocument();

    expect(screen.getByText("Retention (5%) (Release: Nov 4, 2027)")).toBeInTheDocument();
    expect(screen.getByText("-AED 47.26")).toBeInTheDocument();

    // Verify Balance Due Now bold row
    expect(screen.getByText("Balance Due Now")).toBeInTheDocument();
    expect(screen.getByText("AED 897.96")).toBeInTheDocument();
    const balanceRow = container.querySelector(".waterfall-item-row.is-balance-due");
    expect(balanceRow).toBeInTheDocument();

    // Verify Payment Terms Block
    expect(screen.getByText("Payment Terms:")).toBeInTheDocument();
    expect(screen.getByText("95% Progress payment due within 15 days.")).toBeInTheDocument();
    expect(screen.getByText("5% Retention upon final inspection & handover.")).toBeInTheDocument();

    // Verify Watermark NNT text
    const watermark = container.querySelector(".doc-watermark-overlay");
    expect(watermark).toBeInTheDocument();
    expect(screen.getByText("NNT")).toBeInTheDocument();
  });
});
