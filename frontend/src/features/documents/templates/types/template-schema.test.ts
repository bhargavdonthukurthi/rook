import { describe, expect, it } from "vitest";
import {
  DOCUMENT_KINDS,
  createDefaultTemplateSchema,
  templateLayoutSchemaValidator,
  type TemplateLayoutSchema,
  type DynamicTableBlock,
  type WaterfallTotalsBlock,
  type CompanyHeaderBlock,
} from "./template-schema";

describe("TemplateLayoutSchema v2 Definition & Validation", () => {
  it("defines all required DocumentKinds", () => {
    expect(DOCUMENT_KINDS).toEqual([
      "quote",
      "ipc_payment_app",
      "tax_invoice",
      "purchase_order",
      "delivery_note",
      "offer_letter",
      "noc_letter",
    ]);
  });

  it("creates a valid default schema for quote", () => {
    const schema = createDefaultTemplateSchema("quote");
    expect(schema.version).toBe(2);
    expect(schema.kind).toBe("quote");
    expect(schema.pageConfig.size).toBe("A4");
    expect(schema.pageConfig.orientation).toBe("portrait");
    expect(schema.pageConfig.marginsMm).toEqual({
      top: 15,
      right: 15,
      bottom: 15,
      left: 15,
    });
    expect(schema.brandConfig.accentColor).toBe("#0F172A");
    expect(schema.brandConfig.headerLayout).toBe("bilingual_3col");
    expect(schema.brandConfig.showTrn).toBe(true);
    expect(schema.rows.length).toBeGreaterThan(0);

    const parseResult = templateLayoutSchemaValidator.safeParse(schema);
    expect(parseResult.success).toBe(true);
  });

  it("validates all 8 atomic blocks correctly", () => {
    const headerBlock: CompanyHeaderBlock = {
      type: "company_header",
      id: "hdr-1",
      settings: {
        showLogo: true,
        showArabicName: true,
        showTagline: true,
        showContactDetails: true,
        showTrn: true,
      },
    };

    const tableBlock: DynamicTableBlock = {
      type: "dynamic_table",
      id: "tbl-1",
      columns: [
        { id: "col_num", label: "#", key: "item_number", widthPct: 5, align: "center", visible: true },
        { id: "col_desc", label: "Description", key: "description", widthPct: 45, align: "left", visible: true },
        { id: "col_uom", label: "UOM", key: "uom", widthPct: 10, align: "center", visible: true },
        { id: "col_qty", label: "Qty", key: "quantity", widthPct: 10, align: "right", visible: true },
        { id: "col_rate", label: "Rate (AED)", key: "rate", widthPct: 15, align: "right", visible: true },
        { id: "col_amt", label: "Amount (AED)", key: "amount", widthPct: 15, align: "right", visible: true, formula: "quantity * rate" },
      ],
      density: "standard",
      gridStyle: "bordered",
      headerStyle: "solid",
      showSubtotal: true,
      hasSectionHeaders: true,
    };

    const totalsBlock: WaterfallTotalsBlock = {
      type: "waterfall_totals",
      id: "tot-1",
      items: [
        { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
        { id: "advance_recovery", label: "Advance Payment Recovery", kind: "advance_recovery", visible: true, percent: 10 },
        { id: "retention", label: "Retention (10%)", kind: "retention", visible: true, percent: 10 },
        { id: "vat", label: "VAT (5%)", kind: "vat", visible: true, percent: 5 },
        { id: "grand_total", label: "Net Payable / Grand Total", kind: "grand_total", visible: true },
      ],
      showAmountInWords: true,
      currency: "AED",
    };

    const schema: TemplateLayoutSchema = {
      version: 2,
      kind: "quote",
      pageConfig: {
        size: "A4",
        orientation: "portrait",
        isPreprintedLetterhead: false,
        marginsMm: { top: 12, right: 12, bottom: 12, left: 12 },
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
        showTagline: true,
        showContactDetails: true,
        showTrn: true,
        trnLabel: "TRN:",
        showCrn: true,
        crnLabel: "License / CRN:",
      },
      rows: [
        {
          id: "r1",
          visible: true,
          columns: [{ id: "c1", widthPct: 100, block: headerBlock }],
        },
        {
          id: "r2",
          visible: true,
          columns: [
            {
              id: "c2_1",
              widthPct: 55,
              block: {
                type: "party_card",
                id: "client-card",
                title: "Billed To / Main Contractor",
                partyType: "client",
                showAddress: true,
                showEmail: true,
                showPhone: true,
                showTrn: true,
              },
            },
            {
              id: "c2_2",
              widthPct: 45,
              block: {
                type: "key_value_grid",
                id: "meta-grid",
                pairs: [
                  { label: "Date", value: "{{doc.issue_date}}" },
                  { label: "Valid Until", value: "{{doc.due_date}}" },
                  { label: "Project", value: "{{project.name}}" },
                  { label: "Plot No.", value: "{{project.plot_number}}" },
                ],
              },
            },
          ],
        },
        {
          id: "r3",
          visible: true,
          columns: [{ id: "c3", widthPct: 100, block: tableBlock }],
        },
        {
          id: "r4",
          visible: true,
          columns: [
            {
              id: "c4_1",
              widthPct: 55,
              block: {
                type: "rich_text_section",
                id: "terms-notes",
                title: "Terms & Conditions",
                contentHtml: "<p>Payment within 30 days of submission.</p>",
              },
            },
            { id: "c4_2", widthPct: 45, block: totalsBlock },
          ],
        },
        {
          id: "r5",
          visible: true,
          columns: [
            {
              id: "c5",
              widthPct: 100,
              block: {
                type: "signature_matrix",
                id: "sig-1",
                columns: [
                  { label: "Prepared By", name: "Project Engineer", designation: "Site Engineer", date: true, stamp: false },
                  { label: "Checked & Approved By", name: "Managing Director", designation: "Authorized Signatory", date: true, stamp: true },
                ],
              },
            },
          ],
        },
      ],
    };

    const result = templateLayoutSchemaValidator.safeParse(schema);
    expect(result.success).toBe(true);
  });

  it("rejects schema with version != 2", () => {
    const invalid = {
      version: 1,
      kind: "quote",
      pageConfig: {},
      brandConfig: {},
      rows: [],
    };
    const result = templateLayoutSchemaValidator.safeParse(invalid);
    expect(result.success).toBe(false);
  });

  it("rejects invalid block types", () => {
    const invalid = {
      version: 2,
      kind: "quote",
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
        showTagline: true,
        showContactDetails: true,
        showTrn: true,
        trnLabel: "TRN:",
        showCrn: true,
        crnLabel: "License / CRN:",
      },
      rows: [
        {
          id: "r1",
          visible: true,
          columns: [
            {
              id: "c1",
              widthPct: 100,
              block: { type: "non_existent_block", id: "foo" },
            },
          ],
        },
      ],
    };
    const result = templateLayoutSchemaValidator.safeParse(invalid);
    expect(result.success).toBe(false);
  });
});
