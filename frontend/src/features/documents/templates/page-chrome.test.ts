// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFArray, PDFDocument, PDFStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import { reserveLetterheadSpace } from "../../../api/letterhead-asset";
import { clearFontMemo } from "../../../document-engine/font-memo";
import { renderPdfBytes } from "../../../document-engine/renderer";
import {
  bilingualLetterSpec,
  invoiceSpec,
  letterSpec,
  loadFonts,
  mockShaper,
  paragraphs,
  pdfDigest,
  richLetterSpec,
} from "../../../document-engine/engine-fixtures.test-util";
import type { PdfDocumentSpec } from "../../../document-engine/types";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { classicContactLine, classicTitleStrip, formatLongDate } from "./page-chrome";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { withoutSource } from "./source-ids.test-util";
import { getTemplateConfig } from "../template-customization";
import {
  createDefaultTemplateSchema,
  pageConfigSchema,
  type CompanyHeaderBlock,
  type DocumentTitleBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

// Spec-level and operator-level checks of the classic page chrome (the Flutter look). There is no rasteriser here: the
// pages are checked from the operators the engine wrote (text positions and sizes, rule ends and thickness).

const org = {
  id: 21,
  name: "Alpha Contracting",
  name_arabic: "ألفا للمقاولات",
  currency: "AED",
  brand_color: "0F3284",
  address: "Business Bay\nDubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tagline: "We build",
  tax_id: "100200300",
  meta_json: {},
};
const W = 595.28;
const H = 841.89;
const CONTACT =
  "Phone : +971 4 000 0000 • Email: billing@alpha.test • Business Bay, Dubai";

function design(
  edit: (parts: {
    schema: TemplateLayoutSchema;
    header: CompanyHeaderBlock;
    title: DocumentTitleBlock;
  }) => void = () => {},
): TemplateLayoutSchema {
  const schema = createDefaultTemplateSchema("quote");
  // Header, title and item table only: no multi-line text, which standard Helvetica cannot encode.
  schema.rows = schema.rows.filter((row) =>
    row.columns.every((c) => ["company_header", "document_title", "dynamic_table"].includes(c.block.type)),
  );
  const blocks = schema.rows.flatMap((r) => r.columns).map((c) => c.block);
  const header = blocks.find((b): b is CompanyHeaderBlock => b.type === "company_header")!;
  const title = blocks.find((b): b is DocumentTitleBlock => b.type === "document_title")!;
  edit({ schema, header, title });
  return schema;
}
const classicDesign = (
  edit: (parts: {
    schema: TemplateLayoutSchema;
    header: CompanyHeaderBlock;
    title: DocumentTitleBlock;
  }) => void = () => {},
) =>
  design((parts) => {
    parts.schema.pageConfig.chrome = "classic";
    edit(parts);
  });
function draftOf(schema: TemplateLayoutSchema, items = 1) {
  const d = newDocument(org, "quote", "2026-11-24");
  d.reference = "Q-2026-0042";
  d.clientName = "Client Co";
  d.items = Array.from({ length: items }, (_, i) => ({
    description: `Supply and install item ${i + 1}`,
    quantity: 1,
    unitPrice: 1000,
    type: "standard" as const,
  }));
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return d;
}
const specOf = (schema: TemplateLayoutSchema, items = 1) =>
  documentPdfSpec(org, draftOf(schema, items));
const printedOf = (schema: TemplateLayoutSchema) => {
  const d = draftOf(schema);
  return schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, org as never, d.kind),
    ctx: buildVariableContext(org, d),
  });
};

/* ---------------------------------------------------- content stream reading */

async function pages(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i, PDFStream))
        : [contents as PDFStream];
    return streams
      .map((s) =>
        Buffer.from(
          decodePDFRawStream(s as Parameters<typeof decodePDFRawStream>[0]).decode(),
        ).toString("latin1"),
      )
      .join("\n")
      .replace(/-\d{6,}/g, "");
  });
}
interface Draw {
  text: string;
  x: number;
  y: number;
  size: number;
}
const draws = (stream: string): Draw[] =>
  [
    ...stream.matchAll(
      /q\nBT\n[^\n]+ rg\n\/\S+ ([0-9.]+) Tf\n[^\n]*TL\n1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) Tm\n<([0-9A-F]*)> Tj/g,
    ),
  ].map((m) => ({
    size: Number(m[1]),
    x: Number(m[2]),
    y: Number(m[3]),
    text: Buffer.from(m[4]!, "hex").toString("latin1"),
  }));
interface Rule {
  thickness: number;
  x1: number;
  x2: number;
  y: number;
}
const rules = (stream: string): Rule[] =>
  [
    ...stream.matchAll(
      /q\n[^\n]+ RG\n([0-9.]+) w\n\[\] 0 d\n(-?[0-9.]+) (-?[0-9.]+) m\n(?:-?[0-9.]+ -?[0-9.]+ m\n)?(-?[0-9.]+) (-?[0-9.]+) l\nS\nQ/g,
    ),
  ].map((m) => ({
    thickness: Number(m[1]),
    x1: Number(m[2]),
    y: Number(m[3]),
    x2: Number(m[4]),
  }));
const has = (stream: string, text: string) => draws(stream).some((d) => d.text === text);
const drawOf = (stream: string, text: string) => {
  const found = draws(stream).find((d) => d.text === text);
  if (!found) throw new Error(`"${text}" was not drawn`);
  return found;
};
const widthOf = async (text: string, size: number, bold = false) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
  return font.widthOfTextAtSize(text, size);
};
// Standard Helvetica (no font files) with the mock shaper: the design keeps to single-line Latin text.
const render = async (spec: PdfDocumentSpec) =>
  pages(await renderPdfBytes({ shaper: mockShaper, ...spec }));
/** A valid 1 x 1 PNG for letterhead and logo pictures. */
const TINY = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
    "base64",
  ),
);

/* --------------------------------------------------------------- the tests */

describe("a design without the classic chrome prints exactly as before", () => {
  it("adds nothing to the spec", () => {
    const spec = specOf(design());
    expect(spec.page && "chrome" in spec.page).toBe(false);
    expect("titleStrip" in spec).toBe(false);
    expect("arabicName" in spec.branding).toBe(false);
    expect("contactLine" in spec.branding).toBe(false);
    expect(spec.branding.header).toBeUndefined();
    const out = printedOf(design());
    expect(out.chrome).toBeUndefined();
    expect(out.titleStrip).toBeUndefined();
  });

  it("an explicit standard chrome renders the same bytes as no chrome, for the engine's four reference documents", async () => {
    const fonts = await loadFonts();
    const fresh = () => ({ regular: new Uint8Array(fonts.regular), bold: new Uint8Array(fonts.bold!) });
    const builders: Array<() => PdfDocumentSpec> = [
      invoiceSpec,
      richLetterSpec,
      bilingualLetterSpec,
      () => letterSpec(paragraphs(30)),
    ];
    for (const build of builders) {
      const plain = build();
      const standard = build();
      standard.page = { ...standard.page, chrome: "standard" };
      // A cold font memo for each render (a warm one changes object numbering, not what is printed).
      clearFontMemo();
      const a = await renderPdfBytes({ ...plain, fonts: fresh(), shaper: mockShaper });
      clearFontMemo();
      const b = await renderPdfBytes({ ...standard, fonts: fresh(), shaper: mockShaper });
      expect(await pdfDigest(b)).toBe(await pdfDigest(a));
    }
  }, 120_000);

  it("the title block's new options change nothing while they are absent (iso date line, one title line)", () => {
    const spec = specOf(design(({ title }) => (title.showDate = true)));
    const dates = spec.blocks.filter((b) => b.type === "text" && b.text.startsWith("Date:"));
    expect(withoutSource(dates)).toEqual([{ type: "text", text: "Date: 2026-11-24" }]);
  });
});

describe("page-chrome helpers", () => {
  it("writes a long date in English and leaves anything else as given", () => {
    expect(formatLongDate("2026-11-24")).toBe("November 24, 2026");
    expect(formatLongDate("2026-01-05")).toBe("January 5, 2026");
    expect(formatLongDate("2026-02-30")).toBe("2026-02-30");
    expect(formatLongDate("24 Nov 2026")).toBe("24 Nov 2026");
    expect(formatLongDate("")).toBe("");
  });

  it("joins the parts of the contact line that exist", () => {
    expect(classicContactLine(org, true)).toBe(CONTACT);
    expect(classicContactLine({ phone: " 050 " }, true)).toBe("Phone : 050");
    expect(classicContactLine({ email: "a@b.c", address: "X" }, true)).toBe("Email: a@b.c • X");
    expect(classicContactLine({}, true)).toBe("");
    expect(classicContactLine(org, false)).toBe("");
  });

  it("maps each title layout to the strip of the canvas", () => {
    const block = (layoutStyle?: DocumentTitleBlock["layoutStyle"], extra = {}): DocumentTitleBlock => ({
      type: "document_title",
      id: "t",
      title: "T",
      ...(layoutStyle ? { layoutStyle } : {}),
      ...extra,
    });
    const args = { title: "INVOICE", reference: "Ref: 1", date: "Date: x" };
    expect(classicTitleStrip({ block: block("center_title_ref_left_date_right"), ...args })).toEqual({
      title: "INVOICE",
      align: "center",
      left: "Ref: 1",
      right: "Date: x",
      underline: true,
    });
    expect(
      classicTitleStrip({ block: block("center_title_ref_left_date_right", { underline: false }), ...args }).underline,
    ).toBe(false);
    expect(classicTitleStrip({ block: block("center_title_only"), ...args })).toEqual({
      title: "INVOICE",
      align: "center",
      underline: false,
    });
    expect(classicTitleStrip({ block: block("left_title_only", { underline: true }), ...args })).toEqual({
      title: "INVOICE",
      align: "left",
      underline: true,
    });
    expect(classicTitleStrip({ block: block(), ...args })).toEqual({
      title: "INVOICE",
      align: "left",
      right: "Ref: 1",
      underline: false,
    });
  });
});

describe("schema: the new settings are valid and additive", () => {
  const page = { marginsMm: { top: 15, right: 15, bottom: 15, left: 15 } };
  it("accepts chrome standard and classic and rejects anything else", () => {
    expect(pageConfigSchema.parse({ ...page, chrome: "classic" }).chrome).toBe("classic");
    expect(pageConfigSchema.parse({ ...page, chrome: "standard" }).chrome).toBe("standard");
    expect(pageConfigSchema.parse(page).chrome).toBeUndefined();
    expect(pageConfigSchema.safeParse({ ...page, chrome: "fancy" }).success).toBe(false);
  });
});

describe("classic chrome from a design", () => {
  it("fills the spec: chrome, strip, contact line, Arabic name, header look and the Flutter margins", () => {
    const spec = specOf(classicDesign(({ title }) => (title.showDate = true)));
    expect(spec.page).toMatchObject({ chrome: "classic", margin: 30, top: 120, bottom: 60 });
    expect(spec.branding.contactLine).toBe(CONTACT);
    expect(spec.branding.arabicName).toBe("ألفا للمقاولات");
    expect(spec.branding.header).toMatchObject({ look: "classic", initialsBadge: true });
    // Address, e-mail and phone moved to the foot; tagline and tax number stay in the header.
    expect(spec.branding.details).toEqual(["We build", "Tax no.: 100200300"]);
    expect(spec.titleStrip).toBeDefined();
  });

  it("uses margins the design chose instead of the Flutter ones", () => {
    const spec = specOf(
      classicDesign(({ schema }) => (schema.pageConfig.marginsMm = { top: 20, right: 12, bottom: 18, left: 12 })),
    );
    expect(spec.page?.chrome).toBe("classic");
    expect(spec.page?.top).toBeCloseTo((20 * 72) / 25.4);
    expect(spec.page?.margin).toBeCloseTo((12 * 72) / 25.4);
  });

  it("honours headerStyle standard on the header block and the contact switch", () => {
    const standard = specOf(classicDesign(({ header }) => (header.settings = { headerStyle: "standard" })));
    expect(standard.branding.header?.look).toBe("standard");
    const noContact = specOf(classicDesign(({ header }) => (header.settings = { showContactDetails: false })));
    expect(noContact.branding.contactLine).toBeUndefined();
    const noArabic = specOf(classicDesign(({ header }) => (header.settings = { showArabicName: false })));
    expect(noArabic.branding.arabicName).toBeUndefined();
  });

  it("reserves 105 pt at the top over a letterhead and keeps a chosen margin", () => {
    const spec = specOf(classicDesign());
    expect(reserveLetterheadSpace(spec.page)).toMatchObject({ top: 105, bottom: 60, margin: 30, chrome: "classic" });
    const chosen = specOf(classicDesign(({ schema }) => (schema.pageConfig.marginsMm = { top: 50, right: 15, bottom: 15, left: 15 })));
    expect(reserveLetterheadSpace(chosen.page).top).toBeCloseTo((50 * 72) / 25.4);
    // The standard page keeps its reserve exactly.
    expect(reserveLetterheadSpace(specOf(design()).page).top).toBe(105);
  });
});

describe("title strip dates", () => {
  const strip = (edit: (title: DocumentTitleBlock) => void) =>
    specOf(
      classicDesign(({ title }) => {
        title.showDate = true;
        edit(title);
      }),
    );

  it("prints the long date in the right of the three-part strip and not again as a line", () => {
    const spec = strip((t) => {
      t.layoutStyle = "center_title_ref_left_date_right";
      t.referenceLabel = "Ref:";
      t.dateFormat = "long";
    });
    expect(spec.titleStrip).toMatchObject({
      align: "center",
      left: "Ref: Q-2026-0042",
      right: "Date: November 24, 2026",
      underline: true,
    });
    expect(spec.blocks.some((b) => b.type === "text" && b.text.startsWith("Date:"))).toBe(false);
  });

  it("uses the block's own date label, and the iso date by default", () => {
    const spec = strip((t) => {
      t.layoutStyle = "center_title_ref_left_date_right";
      t.dateLabel = "Issued:";
    });
    expect(spec.titleStrip?.right).toBe("Issued: 2026-11-24");
  });

  it("keeps the date as a line under the other layouts, long when asked", () => {
    const spec = strip((t) => {
      t.layoutStyle = "left_title_badge_right";
      t.dateFormat = "long";
    });
    expect(withoutSource(spec.blocks)).toContainEqual({ type: "text", text: "Date: November 24, 2026" });
    expect(spec.titleStrip?.right).toContain("Q-2026-0042");
  });

  it("prints the long date on the standard page too when the block asks for it", () => {
    const spec = specOf(
      design(({ title }) => {
        title.showDate = true;
        title.dateFormat = "long";
      }),
    );
    expect(withoutSource(spec.blocks)).toContainEqual({ type: "text", text: "Date: November 24, 2026" });
    expect("titleStrip" in spec).toBe(false);
  });
});

describe("classic chrome rendered", () => {
  const threeColumn = ({ title, header }: { title: DocumentTitleBlock; header: CompanyHeaderBlock }) => {
    title.layoutStyle = "center_title_ref_left_date_right";
    title.referenceLabel = "Ref:";
    title.showDate = true;
    title.dateFormat = "long";
    header.settings = { showArabicName: false };
  };

  it("draws the header, its brand rule, the contact line and the page label on page 1 and on page 2", async () => {
    const all = await render(specOf(classicDesign(threeColumn), 60));
    expect(all.length).toBeGreaterThan(1);
    for (const [index, stream] of all.entries()) {
      expect(has(stream, "Alpha Contracting")).toBe(true);
      const top = rules(stream).find((r) => r.thickness === 1.5 && r.y > H / 2)!;
      expect(top.x1).toBe(20);
      expect(top.x2).toBeCloseTo(W - 20);
      const foot = rules(stream).find((r) => r.thickness === 1.5 && r.y < 100)!;
      expect(foot.x1).toBe(20);
      expect(foot.x2).toBeCloseTo(W - 20);
      const label = drawOf(stream, `Page ${index + 1} of ${all.length}`);
      expect(label.size).toBe(9);
      expect(label.x + (await widthOf(label.text, 9))).toBeCloseTo(W - 30);
      expect(draws(stream).some((d) => d.text.startsWith("Phone : +971") && d.size === 10)).toBe(true);
    }
  });

  it("prints the strip on page 1: Ref left, title centred over its 60 pt underline, long date right", async () => {
    const [first, second] = await render(specOf(classicDesign(threeColumn), 60));
    const ref = drawOf(first!, "Ref: Q-2026-0042");
    const title = draws(first!).find((d) => d.size === 15)!;
    const date = drawOf(first!, "Date: November 24, 2026");
    expect(ref).toMatchObject({ x: 30, size: 11 });
    expect(date.x + (await widthOf(date.text, 11))).toBeCloseTo(W - 30);
    const titleWidth = await widthOf(title.text, 15, true);
    expect(title.x).toBeCloseTo((W - titleWidth) / 2);
    expect(ref.y).toBeCloseTo(title.y);
    expect(date.y).toBeCloseTo(title.y);
    const underline = rules(first!).find((r) => r.thickness === 1)!;
    expect(underline.x2 - underline.x1).toBeCloseTo(60);
    expect(draws(second!).some((d) => d.size === 15)).toBe(false);
  });

  it("draws the Arabic company name through the shaper above the English one", async () => {
    const asked: string[] = [];
    const spec = specOf(classicDesign(({ title }) => (title.showDate = false)));
    const [first] = await render({
      ...spec,
      shaper: {
        ...mockShaper,
        rasterize: async (text, size, bold, color) => {
          asked.push(`${text}@${size}`);
          return mockShaper.rasterize(text, size, bold, color);
        },
      },
    });
    expect(asked).toContain("ألفا للمقاولات@22");
    expect(drawOf(first!, "Alpha Contracting").y).toBeCloseTo(H - 20 - (22 * 1.25 + 6) - 14);
  });

  it("without a logo prints the initials badge, and with the logo switched off no badge and the name at the edge", async () => {
    const [badge] = await render(specOf(classicDesign(({ header }) => (header.settings = { showArabicName: false }))));
    expect(drawOf(badge!, "AC")).toMatchObject({ size: 24 });
    expect(drawOf(badge!, "Alpha Contracting").x).toBeCloseTo(20 + 70 + 14);
    const [off] = await render(
      specOf(classicDesign(({ header }) => (header.settings = { showArabicName: false, showLogo: false }))),
    );
    expect(has(off!, "AC")).toBe(false);
    expect(drawOf(off!, "Alpha Contracting").x).toBeCloseTo(20);
  });

  it("follows the letterhead rules: hidden over a letterhead, printed with headerOnLetterhead print", async () => {
    const withLetterhead = (mode: "hide" | "print") => {
      const spec = specOf(
        classicDesign(({ schema, header }) => {
          schema.pageConfig.headerOnLetterhead = mode;
          header.settings = { showArabicName: false };
        }),
      );
      return {
        ...spec,
        branding: { ...spec.branding, letterhead: { bytes: TINY, format: "png" as const } },
        page: reserveLetterheadSpace(spec.page),
      };
    };
    const [hidden] = await render(withLetterhead("hide"));
    expect(has(hidden!, "Alpha Contracting")).toBe(false);
    expect(rules(hidden!).filter((r) => r.thickness === 1.5)).toHaveLength(0);
    expect(draws(hidden!).some((d) => d.text.startsWith("Phone"))).toBe(false);
    expect(has(hidden!, "Page 1 of 1")).toBe(true);
    const [shown] = await render(withLetterhead("print"));
    expect(has(shown!, "Alpha Contracting")).toBe(true);
    expect(rules(shown!).filter((r) => r.thickness === 1.5)).toHaveLength(2);
    expect(draws(shown!).some((d) => d.text.startsWith("Phone"))).toBe(true);
  });

  it("prints the three-part strip as the first line of a standard page, under the page's own header and margins", async () => {
    const spec = specOf(design(threeColumn));
    expect(spec.page && "chrome" in spec.page).toBe(false);
    const [first] = await render(spec);
    expect(rules(first!).filter((r) => r.thickness === 1.5)).toHaveLength(0);
    const margin = spec.page!.margin!;
    const ref = drawOf(first!, "Ref: Q-2026-0042");
    const date = drawOf(first!, "Date: November 24, 2026");
    const title = draws(first!).find((d) => d.size === 15)!;
    expect(ref).toMatchObject({ x: margin, size: 11 });
    expect(date.x + (await widthOf(date.text, 11))).toBeCloseTo(W - margin);
    expect(title.x).toBeCloseTo((W - (await widthOf(title.text, 15, true))) / 2);
    expect(ref.y).toBeCloseTo(title.y);
    expect(date.y).toBeCloseTo(title.y);
    // The standard page keeps its company header above the strip, and no longer prints the stacked title line.
    expect(has(first!, "Alpha Contracting")).toBe(true);
    expect(draws(first!).some((d) => d.size === 12 && d.text.includes("Q-2026-0042"))).toBe(false);
    expect(drawOf(first!, "Alpha Contracting").y).toBeGreaterThan(title.y);
  });

  it("underlines the centred title with a 60 pt rule unless underline is false", async () => {
    const [on] = await render(specOf(design(threeColumn)));
    const rule = rules(on!).find((r) => r.thickness === 1)!;
    expect(rule.x2 - rule.x1).toBeCloseTo(60);
    expect((rule.x1 + rule.x2) / 2).toBeCloseTo(W / 2);
    const [off] = await render(
      specOf(design((parts) => (threeColumn(parts), (parts.title.underline = false)))),
    );
    expect(rules(off!).some((r) => r.thickness === 1)).toBe(false);
  });

  it("prints the iso date by default and the Date label from the block", async () => {
    const [iso] = await render(
      specOf(design((parts) => (threeColumn(parts), (parts.title.dateFormat = "iso"), (parts.title.dateLabel = "Issued:")))),
    );
    expect(has(iso!, "Issued: 2026-11-24")).toBe(true);
    expect(draws(iso!).some((d) => d.text.startsWith("Date:"))).toBe(false);
  });

  it("prints the strip on page 1 only: later pages keep the 10 pt title line of the standard page", async () => {
    const all = await render(specOf(design(threeColumn), 60));
    expect(all.length).toBeGreaterThan(1);
    expect(draws(all[0]!).some((d) => d.size === 15)).toBe(true);
    for (const stream of all.slice(1)) {
      expect(draws(stream).some((d) => d.size === 15)).toBe(false);
      expect(draws(stream).some((d) => d.size === 10 && d.text.includes("Q-2026-0042"))).toBe(true);
    }
  });

  it("centres a title that asks for the centred-only layout, with no reference or date in the strip", async () => {
    const spec = specOf(design(({ title }) => ((title.layoutStyle = "center_title_only"), (title.showDate = true))));
    expect(spec.titleStrip).toEqual({ title: spec.title, align: "center", underline: false });
    const [first] = await render(spec);
    const title = draws(first!).find((d) => d.size === 15)!;
    expect(title.x).toBeCloseTo((W - (await widthOf(title.text, 15, true))) / 2);
    expect(has(first!, "Date: 2026-11-24")).toBe(true);
  });

  it("prints exactly as before for a title block with no layout, and for both left layouts", async () => {
    const without = specOf(design(({ title }) => (title.layoutStyle = undefined)));
    expect("titleStrip" in without).toBe(false);
    const reference = await render(without);
    for (const layout of ["left_title_badge_right", "left_title_only"] as const) {
      const spec = specOf(design(({ title }) => (title.layoutStyle = layout)));
      expect("titleStrip" in spec).toBe(false);
      expect(await render(spec)).toEqual(reference);
    }
    expect(draws(reference[0]!).some((d) => d.size === 12 && d.text.includes("Q-2026-0042"))).toBe(true);
    expect(draws(reference[0]!).some((d) => d.size === 15)).toBe(false);
  });

  it("draws an Arabic title of the strip through the shaper, and keeps the Latin reference and date as text", async () => {
    const asked: string[] = [];
    const spec = specOf(design((parts) => (threeColumn(parts), (parts.title.title = "فاتورة ضريبية"))));
    const [first] = await render({
      ...spec,
      shaper: {
        ...mockShaper,
        rasterize: async (text, size, bold, color) => {
          asked.push(`${text}@${size}`);
          return mockShaper.rasterize(text, size, bold, color);
        },
      },
    });
    expect(asked).toContain("فاتورة ضريبية@15");
    expect(has(first!, "Ref: Q-2026-0042")).toBe(true);
    expect(has(first!, "Date: November 24, 2026")).toBe(true);
  });
});
