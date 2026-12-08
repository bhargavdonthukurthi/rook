// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import type { Organization } from "../../api/contracts";
import type { PdfDocumentSpec } from "../../document-engine/types";
import { newDocument } from "./model";
import { LAYOUT_SNAPSHOT_KEY } from "./templates/document-design";
import { designSchema } from "./templates/template-model";
import type { TemplateLayoutSchema } from "./templates/types/template-schema";
import { createDocumentPdf, documentPdfSpec } from "./pdf";
import {
  DEFAULT_TEMPLATE_CONFIG,
  TEMPLATE_PRESETS,
  getTemplateConfig,
  presetConfig,
  presetPdfLayout,
} from "./template-customization";

const rendered: PdfDocumentSpec[] = [];
vi.mock("../../api/render-document-pdf", () => ({
  renderDocumentPdf: async (spec: PdfDocumentSpec) => {
    rendered.push(spec);
    return new Blob(["pdf"], { type: "application/pdf" });
  },
}));
const assetReads: string[] = [];
const assetTypes = new Map<string, string>();
vi.mock("../../api/branding-assets", () => ({
  readBrandingAsset: async ({ url }: { url: string }) => {
    assetReads.push(url);
    const type = assetTypes.get(url) ?? "image/png";
    const bytes =
      type === "application/pdf"
        ? new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
        : new Uint8Array([137, 80, 78, 71]);
    return new Blob([bytes], { type });
  },
}));

const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  brand_color: "0F3284",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tagline: "We build",
  tax_id: "100200300",
  registration_number: "CR-1",
  meta_json: {},
};

function draft(kind: "quote" | "invoice", customization?: unknown) {
  const d = newDocument(org, kind, "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.clientAddress = "Client Street";
  d.clientEmail = "client@x.test";
  d.project = "Tower";
  d.subject = "Cable works";
  d.notes = "Note one";
  d.paymentTerms = "Net 30";
  d.bankDetails = "IBAN AE00";
  d.retentionPercent = 5;
  d.taxPercent = 5;
  d.items = [
    { description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" },
  ];
  if (customization !== undefined)
    d.metaJson.template_customization = customization;
  return d;
}
const texts = (spec: PdfDocumentSpec) =>
  spec.blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
const labels = (spec: PdfDocumentSpec) =>
  spec.blocks.flatMap((b) => (b.type === "money" ? [b.label] : []));
const order = (spec: PdfDocumentSpec, ...needles: string[]) => {
  const all = spec.blocks.map((b) =>
    b.type === "text" ? b.text : b.type === "money" ? b.label : b.type,
  );
  return needles.map((n) => all.findIndex((v) => v.includes(n)));
};

describe("page controls reach the PDF spec", () => {
  const MM = 72 / 25.4;
  test("margins, orientation and watermark follow the template", () => {
    const spec = documentPdfSpec(
      org,
      draft("quote", {
        ...presetConfig("modern", "quote"),
        pageMarginsMm: { top: 20, right: 10, bottom: 25, left: 12 },
        pageOrientation: "landscape",
        watermarkText: " DRAFT ",
      }),
    );
    expect(spec.page?.top).toBeCloseTo(20 * MM);
    expect(spec.page?.bottom).toBeCloseTo(25 * MM);
    // One side margin in the engine: the wider of left and right.
    expect(spec.page?.margin).toBeCloseTo(12 * MM);
    expect(spec.page?.orientation).toBe("landscape");
    expect(spec.page?.watermark).toEqual({ text: "DRAFT" });
  });

  test("without page controls the layout margins, portrait and no watermark stay", () => {
    const spec = documentPdfSpec(
      org,
      draft("quote", presetConfig("modern", "quote")),
    );
    expect(spec.page?.orientation).toBe("portrait");
    expect(spec.page?.watermark).toBeUndefined();
    expect(spec.page?.margin).toBeGreaterThan(0);
  });
});

describe("footer and heading flow reach the PDF spec", () => {
  test("a trimmed footer note is passed on; a blank one is omitted", () => {
    const withNote = documentPdfSpec(
      org,
      draft("invoice", {
        ...presetConfig("modern", "invoice"),
        footerNote: "  Thank you  ",
      }),
    );
    expect(withNote.footerNote).toBe("Thank you");
    const blank = documentPdfSpec(
      org,
      draft("invoice", {
        ...presetConfig("modern", "invoice"),
        footerNote: "   ",
      }),
    );
    expect(blank.footerNote).toBeUndefined();
    expect("footerNote" in blank).toBe(false);
  });

  test("notes, terms and bank-details headings stay with their content", () => {
    const spec = documentPdfSpec(
      org,
      draft("invoice", presetConfig("modern", "invoice")),
    );
    const headings = spec.blocks.filter(
      (b) => b.type === "text" && b.keepWithNext,
    );
    expect(headings.map((b) => (b.type === "text" ? b.text : ""))).toEqual(
      expect.arrayContaining(["Bank Details"]),
    );
    expect(headings.length).toBeGreaterThanOrEqual(3);
  });
});

describe("each preset reaches the PDF spec", () => {
  test.each(TEMPLATE_PRESETS.map((p) => [p.id, p] as const))(
    "%s: colour, table look, title, sections and signature follow the template",
    (id, preset) => {
      const config = presetConfig(id, "quote")!;
      const spec = documentPdfSpec(org, draft("quote", config));
      expect(spec.branding.color).toBe(preset.config.accentColor);
      expect(spec.tableStyle).toEqual({
        header: preset.config.tableHeaderStyle,
        grid: preset.config.tableGridStyle,
        density: preset.config.tableDensity ?? "standard",
      });
      expect(spec.title).toBe(preset.config.documentTitle ?? "QUOTATION");
      // Signature block and stamp only where the preset asks for them.
      expect(texts(spec).includes("Authorized Signatory")).toBe(
        !!preset.config.showSignatoryBlock &&
          !preset.config.signatoryName &&
          !!preset.config.blockOrder?.includes("signatures"),
      );
      expect(texts(spec).some((t) => t.includes("Contractor Seal"))).toBe(
        id === "construction_subcontractor",
      );
      // The section order the preset lists is the order of the PDF.
      const [scope, recipient] = order(spec, "Project:", "Client Co");
      expect(scope! < recipient!).toBe(
        preset.config.blockOrder!.indexOf("scope") <
          preset.config.blockOrder!.indexOf("recipient"),
      );
      // Boxed or inline totals.
      expect(
        spec.blocks.some(
          (b) => b.type === "money" && b.label === "Total" && b.boxed,
        ),
      ).toBe(preset.config.totalsStyle === "boxed");
    },
  );

  test("the letterhead preset drops the contact details that the letterhead already prints", () => {
    const spec = documentPdfSpec(
      org,
      draft("quote", presetConfig("letterhead", "quote")),
    );
    expect(spec.branding.details).not.toContain("billing@alpha.test");
    expect(spec.branding.details).not.toContain("Business Bay, Dubai");
  });
});

describe("applying a preset", () => {
  test("is a whole design: nothing of the previously applied preset carries over", () => {
    // Letterhead switches the logo and contact details off; Classic Corporate must bring them back.
    const classic = presetConfig("classic_corporate", "quote")!;
    expect(classic.showLogo).toBe(true);
    expect(classic.showContactInfo).toBe(true);
    // Construction sets a stamp label, signatory and compact density; Modern must not keep them.
    const modern = presetConfig("modern_agency", "quote")!;
    expect(modern.signatoryName).toBe(DEFAULT_TEMPLATE_CONFIG.signatoryName);
    expect(modern.stampBoxLabel).toBe(DEFAULT_TEMPLATE_CONFIG.stampBoxLabel);
    expect(modern.showStampBox).toBe(false);
    expect(modern.documentTitle).toBe("QUOTATION");
    const spec = documentPdfSpec(org, draft("quote", classic));
    expect(spec.branding.details).toContain("billing@alpha.test");
  });

  test("an invoice never takes the quote heading of a preset", () => {
    const config = presetConfig("construction_subcontractor", "invoice")!;
    expect(config.documentTitle).toBe("TAX INVOICE");
    expect(documentPdfSpec(org, draft("invoice", config)).title).toBe(
      "TAX INVOICE",
    );
    expect(
      presetConfig("construction_subcontractor", "quote")!.documentTitle,
    ).toBe("QUOTATION / BOQ");
  });

  test("remembers which preset it is, and the three presets that are also PDF layouts select that layout", () => {
    expect(presetConfig("clean_minimal", "quote")!.presetId).toBe(
      "clean_minimal",
    );
    expect(presetConfig("nope", "quote")).toBeNull();
    expect(presetPdfLayout("letterhead")).toBe("letterhead");
    expect(presetPdfLayout("classic_corporate")).toBe("classic_corporate");
    expect(presetPdfLayout("construction_subcontractor")).toBe(
      "construction_subcontractor",
    );
    expect(presetPdfLayout("modern_agency")).toBeUndefined();
  });
});

describe("blank template text falls back as the studio preview does", () => {
  const blank = {
    documentTitle: "  ",
    referencePrefix: "",
    recipientPrefix: "",
    notesTitle: "",
    termsTitle: "",
  };
  test("invoice", () => {
    const spec = documentPdfSpec(org, draft("invoice", blank));
    expect(spec.title).toBe("TAX INVOICE");
    expect(spec.reference).toBe("Ref: DOC-1");
    expect(texts(spec)).toContain("To, Client Co");
    expect(texts(spec)).toContain("Notes & Remarks");
    expect(texts(spec)).toContain("Commercial & Payment Terms");
  });
  test("quote", () => {
    expect(documentPdfSpec(org, draft("quote", blank)).title).toBe("QUOTATION");
  });
  test("a null saved value never wipes a default", () => {
    const config = getTemplateConfig(
      { template_customization: { showLogo: null, tableDensity: undefined } },
      null,
      "invoice",
    );
    expect(config.showLogo).toBe(true);
    expect(config.tableDensity).toBe("standard");
  });
});

describe("document-level switches are authoritative over the template's copy", () => {
  test("un-ticking Hide table headers shows the headings again", () => {
    const d = draft("invoice", {
      ...DEFAULT_TEMPLATE_CONFIG,
      hideTableHeaders: true,
    });
    d.hideTableHeaders = false;
    const table = documentPdfSpec(org, d).blocks.find(
      (b) => b.type === "table",
    );
    expect(table?.type === "table" && table.table.hideHeaders).toBe(false);
  });
  test("ticking Show subtotal on the document shows it even if the template copy is off", () => {
    const d = draft("invoice", {
      ...DEFAULT_TEMPLATE_CONFIG,
      showSubtotal: false,
    });
    d.showSubtotal = true;
    expect(labels(documentPdfSpec(org, d))).toContain("Subtotal");
  });
});

describe("the company logo follows the template's switch", () => {
  const context = { sessionKey: "s", generation: 1, userId: 7, orgId: 21 };
  const orgWithLogo = {
    ...org,
    slug: "alpha",
    business_type: "agency",
    plan_id: "trial",
    logo_url: "https://files.example.test/logo.png",
  } as unknown as Organization;
  async function build(config: unknown, layout = "modern") {
    rendered.length = 0;
    assetReads.length = 0;
    const d = draft("invoice", config);
    d.pdfLayout = layout;
    await createDocumentPdf(orgWithLogo, d, context, () => true);
    return rendered[0]!;
  }
  test("shown by default", async () => {
    expect((await build(undefined)).branding.logo).toBeDefined();
  });
  test("not drawn, and not even fetched, when the template switches it off", async () => {
    const spec = await build({ ...DEFAULT_TEMPLATE_CONFIG, showLogo: false });
    expect(spec.branding.logo).toBeUndefined();
    expect(assetReads).toEqual([]);
  });
});

describe("pictures of a canvas design reach the export", () => {
  const context = { sessionKey: "s", generation: 1, userId: 7, orgId: 21 };
  const orgWithPictures = {
    ...org,
    slug: "alpha",
    business_type: "agency",
    plan_id: "trial",
    logo_url: "https://files.example.test/logo.png",
    stamp_url: "https://files.example.test/stamp.png",
    signature_url: "https://files.example.test/signature.png",
  } as unknown as Organization;
  async function build(
    sources: ("logo" | "stamp" | "signature")[],
    page: Partial<TemplateLayoutSchema["pageConfig"]> = {},
    showLogo = false,
  ) {
    const schema = designSchema("quotation");
    schema.brandConfig.showLogo = showLogo;
    schema.pageConfig = { ...schema.pageConfig, ...page };
    schema.rows.push(
      ...sources.map((source) => ({
        id: `row_${source}`,
        visible: true,
        columns: [
          { id: `col_${source}`, widthPct: 100, block: { type: "image" as const, id: `img_${source}`, source } },
        ],
      })),
    );
    rendered.length = 0;
    assetReads.length = 0;
    const d = draft("quote");
    d.metaJson[LAYOUT_SNAPSHOT_KEY] = schema;
    await createDocumentPdf(orgWithPictures, d, context, () => true);
    return rendered[0]!;
  }
  test("a stamp and a signature picture block load the organization's pictures", async () => {
    const spec = await build(["stamp", "signature"]);
    expect(spec.branding.stamp).toBeDefined();
    expect(spec.branding.signature).toBeDefined();
    expect(assetReads.some((u) => u.endsWith("stamp.png"))).toBe(true);
    expect(assetReads.some((u) => u.endsWith("signature.png"))).toBe(true);
  });
  test("without such a block neither picture is fetched", async () => {
    const spec = await build([]);
    expect(spec.branding.stamp).toBeUndefined();
    expect(spec.branding.signature).toBeUndefined();
    expect(assetReads).toEqual([]);
  });
  test("a logo picture block loads the logo although the header logo is off", async () => {
    const spec = await build(["logo"]);
    expect(spec.branding.logo).toBeDefined();
  });
  test("a preprinted letterhead page is passed on to the engine", async () => {
    const spec = await build([], { isPreprintedLetterhead: true }, true);
    expect(spec.page?.preprinted).toBe(true);
    expect(documentPdfSpec(org, (() => {
      const d = draft("quote");
      d.metaJson[LAYOUT_SNAPSHOT_KEY] = designSchema("quotation");
      return d;
    })()).page?.preprinted).toBe(false);
  });
});

describe("branding asset format safety (PDF logo vs required stamp/signature)", () => {
  const context = { sessionKey: "s", generation: 1, userId: 7, orgId: 21 };

  test("PDF logo_url is skipped with an owner warning rather than breaking preview/thumbnail generation", async () => {
    assetTypes.set("https://files.example.test/logo.pdf", "application/pdf");
    rendered.length = 0;
    assetReads.length = 0;
    const warnings: string[] = [];
    const orgWithPdfLogo = {
      ...org,
      logo_url: "https://files.example.test/logo.pdf",
    } as unknown as Organization;
    const d = draft("invoice");
    d.pdfLayout = "modern";
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await createDocumentPdf(
        orgWithPdfLogo,
        d,
        context,
        () => true,
        undefined,
        undefined,
        undefined,
        (msg) => warnings.push(msg),
      );
      expect(rendered[0]!.branding.logo).toBeUndefined();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("company logo is a PDF");
    } finally {
      consoleWarn.mockRestore();
      assetTypes.clear();
    }
  });

  test("PDF stamp_url or signature_url blocks generation instead of silently omitting required marks", async () => {
    assetTypes.set("https://files.example.test/stamp.pdf", "application/pdf");
    assetTypes.set("https://files.example.test/signature.pdf", "application/pdf");
    try {
      for (const source of ["stamp", "signature"] as const) {
        const schema = designSchema("quotation");
        schema.brandConfig.showLogo = false;
        schema.rows.push({
          id: `row_${source}`,
          visible: true,
          columns: [
            { id: `col_${source}`, widthPct: 100, block: { type: "image", id: `img_${source}`, source } },
          ],
        });
        const d = draft("quote");
        d.metaJson[LAYOUT_SNAPSHOT_KEY] = schema;
        const orgWithBadMark = {
          ...org,
          [`${source}_url`]: `https://files.example.test/${source}.pdf`,
        } as unknown as Organization;
        await expect(
          createDocumentPdf(orgWithBadMark, d, context, () => true),
        ).rejects.toThrow(
          source === "stamp" ? /Official Seal \/ Stamp/ : /Authorized Signature/,
        );
      }
    } finally {
      assetTypes.clear();
    }
  });
});
