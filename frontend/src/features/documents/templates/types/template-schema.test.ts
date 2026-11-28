/* eslint-disable local/feature-policy -- document preset colours are user-facing brand data, not application theme colours (design-standard §7) */
import { describe, expect, it } from "vitest";
import {
  DOCUMENT_KINDS,
  createDefaultTemplateSchema,
  templateLayoutSchemaValidator,
  templateBlockSchema,
  pageConfigSchema,
  type TemplateLayoutSchema,
  type TemplateBlock,
  type DynamicTableBlock,
  type WaterfallTotalsBlock,
  type CompanyHeaderBlock,
} from "./template-schema";

describe("TemplateLayoutSchema v2 Definition & Validation", () => {
  it("defines all required DocumentKinds", () => {
    expect(DOCUMENT_KINDS).toEqual([
      "quote",
      "tax_invoice",
      "sales_receipt",
      "ipc_payment_app",
      "purchase_order",
      "delivery_note",
      "subcontract_agreement",
      "completion_certificate",
      "offer_letter",
      "noc_letter",
    ]);
  });

  it("validates bank_details and payment_terms blocks within templateBlockSchema", () => {
    const bankBlock: TemplateBlock = {
      type: "bank_details",
      id: "bank_1",
      accountName: "NIKITH NOVA TECHNICAL SERVICES LLC",
      accountNumber: "144622145200011",
      iban: "AE620030014462214920001",
      bankName: "Abu Dhabi Commercial Bank (ADCB)",
      branch: "Al Jurf Branch, Ajman - UAE",
      swiftCode: "ADCBAEAA",
    };
    const termsBlock: TemplateBlock = {
      type: "payment_terms",
      id: "terms_1",
      title: "Payment Terms:",
      terms: [
        "90% Progress payment due within 30 days.",
        "10% Retention upon final inspection & handover.",
      ],
    };

    expect(templateBlockSchema.safeParse(bankBlock).success).toBe(true);
    expect(templateBlockSchema.safeParse(termsBlock).success).toBe(true);
  });

  it("validates watermark configuration in pageConfigSchema", () => {
    const pageWithWatermark = {
      size: "A4",
      orientation: "portrait",
      isPreprintedLetterhead: false,
      marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
      fontFamilyEn: "Inter",
      fontFamilyAr: "Cairo",
      baseFontSizePt: 10,
      watermark: {
        enabled: true,
        url: "https://example.com/watermark.png",
        opacityPct: 6,
      },
    };
    expect(pageConfigSchema.safeParse(pageWithWatermark).success).toBe(true);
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
    expect(schema.brandConfig.accentColor).toBe("#1E3A8A");
    expect(schema.brandConfig.headerLayout).toBe("split_2col");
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

describe("company header look and header on letterhead (optional, additive)", () => {
  const withHeader = (
    settings: unknown,
    page: Record<string, unknown> = {},
  ): unknown => {
    const schema = JSON.parse(
      JSON.stringify(createDefaultTemplateSchema("quote")),
    );
    schema.pageConfig = { ...schema.pageConfig, ...page };
    const header = schema.rows
      .flatMap((r: { columns: { block: { type: string } }[] }) => r.columns)
      .map((c: { block: { type: string } }) => c.block)
      .find((b: { type: string }) => b.type === "company_header");
    header.settings = settings;
    return schema;
  };
  const headerOf = (schema: TemplateLayoutSchema) =>
    schema.rows
      .flatMap((r) => r.columns)
      .map((c) => c.block)
      .find((b): b is CompanyHeaderBlock => b.type === "company_header")!;

  it("a design saved without the new fields parses and re-serialises unchanged", () => {
    const json = JSON.parse(
      JSON.stringify(createDefaultTemplateSchema("tax_invoice")),
    );
    const parsed = templateLayoutSchemaValidator.parse(json);
    expect(parsed.version).toBe(2);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(json);
    expect("headerOnLetterhead" in parsed.pageConfig).toBe(false);
    const settings = headerOf(parsed).settings ?? {};
    for (const key of [
      "align",
      "nameSize",
      "detailSize",
      "color",
      "logoPosition",
      "logoSize",
      "offsetTopMm",
    ])
      expect(key in settings).toBe(false);
  });

  it("every built-in design survives a JSON round trip unchanged", () => {
    for (const kind of DOCUMENT_KINDS) {
      const json = JSON.parse(JSON.stringify(createDefaultTemplateSchema(kind)));
      expect(
        JSON.parse(
          JSON.stringify(templateLayoutSchemaValidator.parse(json)),
        ),
        kind,
      ).toEqual(json);
    }
  });

  it("accepts every allowed value and keeps it", () => {
    const settings = {
      showLogo: true,
      align: "center",
      nameSize: "large",
      detailSize: "small",
      color: "muted",
      logoPosition: "right",
      logoSize: "large",
      offsetTopMm: 12.5,
    };
    const parsed = templateLayoutSchemaValidator.parse(
      withHeader(settings, { headerOnLetterhead: "print" }),
    );
    expect(headerOf(parsed).settings).toEqual(settings);
    expect(parsed.pageConfig.headerOnLetterhead).toBe("print");
    expect(
      templateLayoutSchemaValidator.parse(
        withHeader({}, { headerOnLetterhead: "hide" }),
      ).pageConfig.headerOnLetterhead,
    ).toBe("hide");
  });

  it("accepts every option of each dropdown", () => {
    for (const align of ["left", "center", "right"])
      for (const logoPosition of ["above", "left", "right"])
        for (const color of ["accent", "dark", "muted"])
          for (const size of ["small", "medium", "large"])
            expect(
              templateLayoutSchemaValidator.safeParse(
                withHeader({
                  align,
                  logoPosition,
                  color,
                  nameSize: size,
                  detailSize: size,
                  logoSize: size,
                }),
              ).success,
            ).toBe(true);
    for (const offsetTopMm of [0, 60])
      expect(
        templateLayoutSchemaValidator.safeParse(withHeader({ offsetTopMm }))
          .success,
      ).toBe(true);
  });

  it("rejects values outside the allowed lists and the offset range", () => {
    const bad: Record<string, unknown>[] = [
      { align: "justify" },
      { nameSize: "huge" },
      { detailSize: "tiny" },
      { color: "red" },
      { color: "#ff0000" },
      { logoPosition: "below" },
      { logoSize: "xl" },
      { offsetTopMm: -1 },
      { offsetTopMm: 60.5 },
      { offsetTopMm: "10" },
    ];
    for (const settings of bad)
      expect(
        templateLayoutSchemaValidator.safeParse(withHeader(settings)).success,
        JSON.stringify(settings),
      ).toBe(false);
    expect(
      templateLayoutSchemaValidator.safeParse(
        withHeader({}, { headerOnLetterhead: "show" }),
      ).success,
    ).toBe(false);
  });
});
