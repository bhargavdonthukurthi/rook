// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { PDFArray, PDFDocument, PDFStream, decodePDFRawStream } from "pdf-lib";
import { rowsFromLibrary } from "../../../test/template-fixtures";
import { newDocument } from "../model";
import { documentPdfSpec, documentPictures } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY, layoutSnapshot, readLayoutSnapshot } from "./document-design";
import { deriveLegacyConfig } from "./derive-legacy-config";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import {
  addTemplate,
  applyTemplateToDocument,
  createTemplate,
  emptyLibrary,
  libraryFromRows,
  templateBody,
} from "./template-model";
import { buildVariableContext } from "./variables";
import {
  createDefaultTemplateSchema,
  type CompanyHeaderBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { getTemplateConfig } from "../template-customization";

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
const DETAILS = [
  "Business Bay, Dubai",
  "billing@alpha.test",
  "+971 4 000 0000",
  "We build",
  "Tax no.: 100200300",
  "Reg. no.: CR-1",
];

function design(
  edit: (schema: TemplateLayoutSchema, header: CompanyHeaderBlock) => void = () => {},
): TemplateLayoutSchema {
  const schema = createDefaultTemplateSchema("quote");
  const header = schema.rows
    .flatMap((r) => r.columns)
    .map((c) => c.block)
    .find((b): b is CompanyHeaderBlock => b.type === "company_header")!;
  edit(schema, header);
  return schema;
}
function draftOf(schema: TemplateLayoutSchema, pdfLayout?: string) {
  const d = newDocument(org, "quote", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  if (pdfLayout) d.pdfLayout = pdfLayout;
  return d;
}
function printed(schema: TemplateLayoutSchema, pdfLayout?: string) {
  const d = draftOf(schema, pdfLayout);
  return schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, org as never, d.kind),
    ctx: buildVariableContext(org, d),
  });
}

describe("a design with no header look or header-on-letterhead setting prints as before", () => {
  it("adds nothing to the spec: no header style, no headerOverBackground, same details", () => {
    const spec = documentPdfSpec(org, draftOf(design()));
    expect("header" in spec.branding).toBe(false);
    expect(spec.page && "headerOverBackground" in spec.page).toBe(false);
    expect(spec.branding.details).toEqual(DETAILS);
    expect(spec.page?.preprinted).toBe(false);
  });

  it("a header whose settings only switch parts on or off still adds no header style", () => {
    const spec = documentPdfSpec(
      org,
      draftOf(design((_, h) => (h.settings = { showTagline: false, showLogo: true }))),
    );
    expect("header" in spec.branding).toBe(false);
    expect(spec.branding.details).toEqual(DETAILS.filter((d) => d !== "We build"));
  });

  it("pre-printed stationery still drops the header, the logo and keeps 35 mm clear", () => {
    const schema = design((s) => (s.pageConfig.isPreprintedLetterhead = true));
    const out = printed(schema);
    expect(out.brandDetails).toEqual([]);
    expect(out.showLogo).toBe(false);
    expect(out.preprinted).toBe(true);
    expect(out.marginsMm.top).toBe(35);
    expect(out.headerOverBackground).toBeUndefined();
    expect(documentPdfSpec(org, draftOf(schema)).page?.preprinted).toBe(true);
    expect(documentPictures(org, draftOf(schema)).showLogo).toBe(false);
  });
});

describe("header look: CompanyHeaderBlock.settings -> spec.branding.header", () => {
  it("maps every dropdown to the engine's concrete numbers", () => {
    const schema = design(
      (_, h) =>
        (h.settings = {
          align: "right",
          nameSize: "large",
          detailSize: "small",
          color: "dark",
          logoPosition: "left",
          logoSize: "small",
          offsetTopMm: 10,
        }),
    );
    const { header } = documentPdfSpec(org, draftOf(schema)).branding;
    expect(header).toMatchObject({
      align: "right",
      nameSizePt: 18,
      detailSizePt: 8,
      color: "dark",
      logoPosition: "left",
      logoMaxWidthPt: 56,
      logoMaxHeightPt: 28,
    });
    expect(header!.offsetTopPt).toBeCloseTo((10 * 72) / 25.4);
  });

  it("one chosen option fills the rest with the default look", () => {
    const { header } = documentPdfSpec(
      org,
      draftOf(design((_, h) => (h.settings = { align: "center" }))),
    ).branding;
    expect(header).toEqual({
      align: "center",
      nameSizePt: 14,
      detailSizePt: 9,
      color: "accent",
      logoPosition: "above",
      logoMaxWidthPt: 80,
      logoMaxHeightPt: 40,
      offsetTopPt: 0,
    });
  });

  it("the live preview path (previewDraft) reaches the same spec", async () => {
    const { previewDraft } = await import("./sample");
    const schema = design((_, h) => (h.settings = { align: "right" }));
    const spec = documentPdfSpec(
      org as never,
      previewDraft(
        { ...org, meta_json: {} } as never,
        "quote",
        {
          config: getTemplateConfig({}, org as never, "quote"),
          pdfLayout: null,
          layoutSchemaV2: schema,
        },
        "2026-10-10",
      ),
    );
    expect(spec.branding.header?.align).toBe("right");
  });
});

describe("header on a letterhead: pageConfig.headerOnLetterhead", () => {
  const preprinted = (mode?: "hide" | "print") =>
    design((s) => {
      s.pageConfig.isPreprintedLetterhead = true;
      if (mode) s.pageConfig.headerOnLetterhead = mode;
    });

  it("hide behaves exactly like absent", () => {
    const [absent, hide] = [printed(preprinted()), printed(preprinted("hide"))];
    expect(hide).toEqual(absent);
  });

  it("print on pre-printed stationery prints the header and drops the 35 mm clear space", () => {
    const out = printed(preprinted("print"));
    expect(out.brandDetails).toEqual(DETAILS);
    expect(out.showLogo).toBe(true);
    expect(out.preprinted).toBe(false);
    expect(out.marginsMm.top).toBe(design().pageConfig.marginsMm.top);
    expect(out.headerOverBackground).toBe(true);
    const spec = documentPdfSpec(org, draftOf(preprinted("print")));
    expect(spec.page).toMatchObject({ preprinted: false, headerOverBackground: true });
    expect(spec.branding.details).toEqual(DETAILS);
    expect(documentPictures(org, draftOf(preprinted("print"))).showLogo).toBe(true);
  });

  it("print respects the header's own switches", () => {
    const schema = design((s, h) => {
      s.pageConfig.isPreprintedLetterhead = true;
      s.pageConfig.headerOnLetterhead = "print";
      h.settings = { showLogo: false, showContactDetails: false };
    });
    const out = printed(schema);
    expect(out.showLogo).toBe(false);
    expect(out.brandDetails).toEqual(["We build", "Tax no.: 100200300", "Reg. no.: CR-1"]);
  });

  it("the Letterhead page layout (org level) behaves the same when the setting is absent, and flags print when set", () => {
    const absent = documentPdfSpec(org, draftOf(design(), "letterhead"));
    expect(absent).toEqual(documentPdfSpec(org, draftOf(design())));
    expect(absent.page?.preprinted).toBe(false);
    const print = documentPdfSpec(
      org,
      draftOf(design((s) => (s.pageConfig.headerOnLetterhead = "print")), "letterhead"),
    );
    expect(print.page).toMatchObject({ preprinted: false, headerOverBackground: true });
    const hide = documentPdfSpec(
      org,
      draftOf(design((s) => (s.pageConfig.headerOnLetterhead = "hide")), "letterhead"),
    );
    expect(hide.page && "headerOverBackground" in hide.page).toBe(false);
  });

  it("a letterhead background prints no name unless asked, and prints it when asked (rendered)", async () => {
    // A 1 pixel PNG as the letterhead background.
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const stream = async (mode?: "hide" | "print") => {
      const spec = documentPdfSpec(
        org,
        draftOf(
          design((s) => {
            if (mode) s.pageConfig.headerOnLetterhead = mode;
          }),
          "letterhead",
        ),
      );
      // Only the header and title are under test: the body's multi-line text needs an embedded font.
      spec.blocks = [];
      spec.branding.letterhead = { bytes: png, format: "png" };
      spec.page = { ...spec.page, top: Math.max(105, spec.page?.top ?? 0) };
      const doc = await PDFDocument.load(await renderPdfBytes(spec));
      const contents = doc.getPage(0).node.Contents();
      const streams =
        contents instanceof PDFArray
          ? Array.from({ length: contents.size() }, (_, i) =>
              contents.lookup(i, PDFStream),
            )
          : [contents as PDFStream];
      return streams
        .map((s) =>
          Buffer.from(
            decodePDFRawStream(
              s as Parameters<typeof decodePDFRawStream>[0],
            ).decode(),
          ).toString("latin1"),
        )
        .join("\n");
    };
    const hex = (text: string) => Buffer.from(text).toString("hex").toUpperCase();
    for (const mode of [undefined, "hide"] as const) {
      const out = await stream(mode);
      expect(out, String(mode)).not.toContain(hex("Alpha Contracting"));
      expect(out, String(mode)).not.toContain(hex("billing@alpha.test"));
    }
    const out = await stream("print");
    expect(out).toContain(hex("Alpha Contracting"));
    expect(out).toContain(hex("billing@alpha.test"));
  });
});

describe("the new fields travel with the design untouched", () => {
  const schema = design((s, h) => {
    s.pageConfig.headerOnLetterhead = "print";
    h.settings = {
      showLogo: true,
      align: "center",
      nameSize: "large",
      detailSize: "small",
      color: "muted",
      logoPosition: "right",
      logoSize: "large",
      offsetTopMm: 7,
    };
  });
  const headerSettings = (s: TemplateLayoutSchema | null) =>
    s?.rows
      .flatMap((r) => r.columns)
      .map((c) => c.block)
      .find((b): b is CompanyHeaderBlock => b.type === "company_header")?.settings;

  it("the stored document snapshot keeps them", () => {
    const snapshot = layoutSnapshot(schema);
    expect(snapshot?.pageConfig.headerOnLetterhead).toBe("print");
    expect(headerSettings(snapshot)).toEqual(headerSettings(schema));
    const read = readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: snapshot });
    expect(headerSettings(read)).toEqual(headerSettings(schema));
  });

  it("a template saved and read back through the library keeps them", () => {
    const item = createTemplate("With header", "quote", "quotation", {
      id: "t1",
      now: "2026-01-01T00:00:00.000Z",
      layoutSchemaV2: schema,
    });
    const added = addTemplate(emptyLibrary(), item);
    if (!added.ok) throw new Error(added.error);
    const body = templateBody(added.library.items[0]!);
    expect(body.schema.pageConfig.headerOnLetterhead).toBe("print");
    const reread = libraryFromRows(rowsFromLibrary(added.library)).items[0]!;
    expect(reread.layoutSchemaV2.pageConfig.headerOnLetterhead).toBe("print");
    expect(headerSettings(reread.layoutSchemaV2)).toEqual(headerSettings(schema));
  });

  it("using a template copies them into the document and the flat config derivation ignores them", () => {
    const item = createTemplate("With header", "quote", "quotation", {
      id: "t2",
      now: "2026-01-01T00:00:00.000Z",
      layoutSchemaV2: schema,
    });
    const applied = applyTemplateToDocument(item, "quote");
    expect(headerSettings(applied.layoutSchemaV2)).toEqual(headerSettings(schema));
    expect(applied.layoutSchemaV2.pageConfig.headerOnLetterhead).toBe("print");
    expect(deriveLegacyConfig(schema, "quote")).toEqual(
      deriveLegacyConfig(
        design((s, h) => {
          s.pageConfig.headerOnLetterhead = undefined;
          h.settings = undefined;
        }),
        "quote",
      ),
    );
  });
});
