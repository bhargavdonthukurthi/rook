// @vitest-environment node
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfBytes } from "./renderer";
import type { PdfDocumentSpec } from "./types";
import { loadFonts } from "./engine-fixtures.test-util";

// Content-stream checks only (no rasteriser here): positions are read back from the operators the engine wrote.

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function png(width: number, height: number): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8);
  const raw = new Uint8Array((width + 1) * height);
  for (let row = 0; row < height; row++)
    raw.fill(90, row * (width + 1) + 1, (row + 1) * (width + 1));
  return Uint8Array.from(
    [
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array()),
    ].flatMap((part) => [...part]),
  );
}
async function pages(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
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
      .join("\n")
      .replace(/-\d{6,}/g, "");
  });
}
interface Draw {
  text: string;
  x: number;
  y: number;
  size: number;
  rg: string;
}
function draws(stream: string): Draw[] {
  return [
    ...stream.matchAll(
      /q\nBT\n([^\n]+) rg\n\/\S+ ([0-9.]+) Tf\n[^\n]*TL\n1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) Tm\n<([0-9A-F]*)> Tj/g,
    ),
  ].map((m) => ({
    rg: m[1]!,
    size: Number(m[2]),
    x: Number(m[3]),
    y: Number(m[4]),
    text: Buffer.from(m[5]!, "hex").toString("latin1"),
  }));
}
interface Line {
  rg: string;
  thickness: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
function lines(stream: string): Line[] {
  return [
    ...stream.matchAll(
      /q\n([^\n]+) RG\n([0-9.]+) w\n\[\] 0 d\n(-?[0-9.]+) (-?[0-9.]+) m\n(?:-?[0-9.]+ -?[0-9.]+ m\n)?(-?[0-9.]+) (-?[0-9.]+) l\nS\nQ/g,
    ),
  ].map((m) => ({
    rg: m[1]!,
    thickness: Number(m[2]),
    x1: Number(m[3]),
    y1: Number(m[4]),
    x2: Number(m[5]),
    y2: Number(m[6]),
  }));
}
interface Picture {
  width: number;
  height: number;
  x: number;
  y: number;
}
function pictures(stream: string): Picture[] {
  return [
    ...stream.matchAll(
      /q\n1 0 0 1 (-?[0-9.]+) (-?[0-9.]+) cm\n1 0 0 1 0 0 cm\n(-?[0-9.]+) 0 0 (-?[0-9.]+) 0 0 cm\n1 0 0 1 0 0 cm\n\/\S+ Do\nQ/g,
    ),
  ].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    width: Number(m[3]),
    height: Number(m[4]),
  }));
}
const drawOf = (list: Draw[], text: string) => {
  const found = list.find((d) => d.text === text);
  if (!found) throw new Error(`"${text}" was not drawn`);
  return found;
};
async function widthOf(text: string, size: number, bold = false) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(
    bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
  );
  return font.widthOfTextAtSize(text, size);
}

const W = 595.28;
const H = 841.89;
const BRAND = "0.137";
const CONTACT = "Phone : 050 123 4567 • Email: info@x.test • Business Bay, Dubai";
const classicPage = { chrome: "classic", margin: 30, top: 120, bottom: 60 } as const;

function spec(
  extra: {
    logo?: Uint8Array;
    letterhead?: Uint8Array;
    page?: PdfDocumentSpec["page"];
    blocks?: PdfDocumentSpec["blocks"];
    branding?: Partial<PdfDocumentSpec["branding"]>;
    strip?: PdfDocumentSpec["titleStrip"];
    shaper?: PdfDocumentSpec["shaper"];
    footerNote?: string;
  } = {},
): PdfDocumentSpec {
  return {
    orgId: 1,
    title: "INVOICE",
    reference: "Ref: INV-1",
    branding: {
      orgId: 1,
      name: "Tenant One",
      color: "#234567",
      contactLine: CONTACT,
      ...(extra.logo ? { logo: { bytes: extra.logo, format: "png" } } : {}),
      ...(extra.letterhead
        ? { letterhead: { bytes: extra.letterhead, format: "png" } }
        : {}),
      ...extra.branding,
    },
    blocks: extra.blocks ?? [{ type: "text", text: "Body" }],
    page: extra.page ?? classicPage,
    ...(extra.strip ? { titleStrip: extra.strip } : {}),
    ...(extra.shaper ? { shaper: extra.shaper } : {}),
    ...(extra.footerNote ? { footerNote: extra.footerNote } : {}),
  };
}
const render = async (s: PdfDocumentSpec) => pages(await renderPdfBytes(s));
/** Enough body text for three pages. */
const longBody = (): PdfDocumentSpec["blocks"] =>
  Array.from({ length: 120 }, (_, i) => ({
    type: "text" as const,
    text: `Line ${i + 1} of the body text of this document.`,
  }));

describe("classic chrome: header on every page", () => {
  it("draws the logo (95 x 70, left), the name beside it and a 1.5 pt brand rule on page 1 and on page 2", async () => {
    const all = await render(spec({ logo: png(190, 140), blocks: longBody() }));
    expect(all.length).toBeGreaterThan(1);
    for (const stream of all) {
      const [picture] = pictures(stream);
      expect(picture).toMatchObject({ width: 95, height: 70, x: 20 });
      expect(picture!.y + picture!.height).toBeCloseTo(H - 20);
      const name = drawOf(draws(stream), "Tenant One");
      expect(name).toMatchObject({ x: 20 + 95 + 14, size: 14 });
      expect(name.rg.startsWith(BRAND)).toBe(true);
      expect(name.y).toBeCloseTo(H - 20 - 14);
      const rule = lines(stream).find((l) => l.thickness === 1.5 && l.y1 > H / 2);
      expect(rule).toBeDefined();
      expect(rule!.x1).toBe(20);
      expect(rule!.x2).toBeCloseTo(W - 20);
      expect(rule!.y1).toBeCloseTo(H - 20 - 70 - 8 - 0.75);
      expect(rule!.rg.startsWith(BRAND)).toBe(true);
    }
  });

  it("starts the body at the 120 pt top margin on every page", async () => {
    const all = await render(spec({ logo: png(190, 140), blocks: longBody() }));
    // Page 1 carries the title line under the header; every later page starts at the margin.
    for (const stream of all.slice(1)) {
      const body = draws(stream).filter((d) => d.text.startsWith("Line "));
      const highest = Math.max(...body.map((d) => d.y));
      // The first line's top (baseline + 10 pt text) sits at or under the margin line, within the line leading.
      expect(highest).toBeLessThanOrEqual(H - 120);
      expect(highest).toBeGreaterThan(H - 120 - 14);
    }
  });

  it("draws the standard header on the first page only (no repeat, no rule)", async () => {
    const all = await render(
      spec({ page: { margin: 30, top: 35, bottom: 35 }, blocks: longBody() }),
    );
    expect(all.length).toBeGreaterThan(1);
    expect(draws(all[0]!).some((d) => d.text === "Tenant One")).toBe(true);
    expect(draws(all[1]!).some((d) => d.text === "Tenant One")).toBe(false);
    expect(lines(all[0]!).some((l) => l.thickness === 1.5)).toBe(false);
  });

  it("without a logo draws a 70 x 70 initials badge when the header asks for it, none otherwise", async () => {
    const header = {
      align: "left",
      nameSizePt: 14,
      detailSizePt: 9,
      color: "accent",
      logoPosition: "above",
      logoMaxWidthPt: 80,
      logoMaxHeightPt: 40,
      offsetTopPt: 0,
    } as const;
    const [badge] = await render(
      spec({ branding: { header: { ...header, initialsBadge: true } } }),
    );
    const list = draws(badge!);
    const initials = drawOf(list, "TO");
    expect(initials.size).toBe(24);
    expect(initials.rg).toBe("1 1 1");
    expect(badge).toContain(`${20} ${H - 20} cm`.replace(/\./g, "."));
    expect(drawOf(list, "Tenant One").x).toBeCloseTo(20 + 70 + 14);
    const [plain] = await render(spec());
    expect(draws(plain!).some((d) => d.text === "TO")).toBe(false);
    expect(drawOf(draws(plain!), "Tenant One").x).toBeCloseTo(20);
  });

  it("puts the logo at the right for logoPosition right", async () => {
    const header = {
      align: "left",
      nameSizePt: 14,
      detailSizePt: 9,
      color: "accent",
      logoPosition: "right",
      logoMaxWidthPt: 80,
      logoMaxHeightPt: 40,
      offsetTopPt: 0,
    } as const;
    const [first] = await render(
      spec({ logo: png(190, 140), branding: { header } }),
    );
    const [picture] = pictures(first!);
    expect(picture!.x + picture!.width).toBeCloseTo(W - 20);
    expect(drawOf(draws(first!), "Tenant One").x).toBeCloseTo(20);
  });

  it("scales the logo box with the logo size dropdown (small is 70% of 95 x 70)", async () => {
    const header = {
      align: "left",
      nameSizePt: 14,
      detailSizePt: 9,
      color: "accent",
      logoPosition: "left",
      logoMaxWidthPt: 56,
      logoMaxHeightPt: 28,
      offsetTopPt: 0,
    } as const;
    const [first] = await render(
      spec({ logo: png(190, 140), branding: { header } }),
    );
    expect(pictures(first!)[0]!.width).toBeCloseTo(95 * 0.7);
  });

  it("draws the header, the foot rule and the contact line on top of a letterhead only with headerOverBackground", async () => {
    const letterhead = png(210, 297);
    const hidden = (
      await render(spec({ letterhead, page: { ...classicPage, top: 105 } }))
    )[0]!;
    expect(draws(hidden).some((d) => d.text === "Tenant One")).toBe(false);
    expect(draws(hidden).some((d) => d.text.startsWith("Phone"))).toBe(false);
    expect(lines(hidden).filter((l) => l.thickness === 1.5)).toHaveLength(0);
    // The page label is still printed.
    expect(draws(hidden).some((d) => d.text === "Page 1 of 1")).toBe(true);
    const printed = (
      await render(
        spec({
          letterhead,
          page: { ...classicPage, top: 105, headerOverBackground: true },
        }),
      )
    )[0]!;
    expect(draws(printed).some((d) => d.text === "Tenant One")).toBe(true);
    expect(lines(printed).filter((l) => l.thickness === 1.5)).toHaveLength(2);
    expect(draws(printed).some((d) => d.text.startsWith("Phone"))).toBe(true);
  });

  it("prints nothing of the chrome on pre-printed stationery", async () => {
    const [first] = await render(
      spec({ page: { ...classicPage, preprinted: true } }),
    );
    expect(draws(first!).some((d) => d.text === "Tenant One")).toBe(false);
    expect(lines(first!).filter((l) => l.thickness === 1.5)).toHaveLength(0);
    expect(draws(first!).some((d) => d.text === "Page 1 of 1")).toBe(true);
  });

  it("grows the body start under a header taller than the top margin", async () => {
    const [first] = await render(
      spec({
        page: { chrome: "classic", margin: 30, top: 40, bottom: 60 },
        branding: { details: ["Tagline one", "Tagline two"] },
      }),
    );
    const list = draws(first!);
    const tagline = drawOf(list, "Tagline two");
    const body = drawOf(list, "Body");
    expect(body.y).toBeLessThan(tagline.y - 20);
  });
});

describe("classic chrome: foot", () => {
  it("draws a brand rule, the centred contact line and a grey right-aligned Page X of Y on every page", async () => {
    const all = await render(spec({ blocks: longBody() }));
    expect(all.length).toBeGreaterThan(1);
    for (const [index, stream] of all.entries()) {
      const list = draws(stream);
      const label = drawOf(list, `Page ${index + 1} of ${all.length}`);
      expect(label.size).toBe(9);
      expect(label.rg.startsWith("0.619")).toBe(true);
      expect(label.x + (await widthOf(label.text, 9))).toBeCloseTo(W - 30);
      const contact = list.find((d) => d.text.startsWith("Phone : 050"));
      expect(contact).toBeDefined();
      // Times is WinAnsi: the bullet is the single byte 0x95.
      expect(contact!.text).toBe(CONTACT.replaceAll("•", String.fromCharCode(0x95)));
      expect(contact!.size).toBe(10);
      expect(contact!.y).toBeCloseTo(28);
      // Times Roman, centred on the page.
      const timesWidth = await (async () => {
        const doc = await PDFDocument.create();
        const font = await doc.embedFont(StandardFonts.TimesRoman);
        return font.widthOfTextAtSize(CONTACT, 10);
      })();
      expect(contact!.x).toBeCloseTo((W - timesWidth) / 2);
      const rule = lines(stream).find((l) => l.thickness === 1.5 && l.y1 < 100);
      expect(rule).toBeDefined();
      expect(rule!.x1).toBe(20);
      expect(rule!.x2).toBeCloseTo(W - 20);
      expect(rule!.y1).toBeCloseTo(25 + 12 + 10 + 0.75);
      expect(rule!.rg.startsWith(BRAND)).toBe(true);
    }
  });

  it("keeps the body above the foot rule", async () => {
    const all = await render(spec({ blocks: longBody() }));
    for (const stream of all) {
      const body = draws(stream).filter((d) => d.text.startsWith("Line "));
      expect(Math.min(...body.map((d) => d.y))).toBeGreaterThanOrEqual(60 - 0.01);
    }
  });

  it("prints no rule and no contact line when there is no contact line", async () => {
    const [first] = await render(spec({ branding: { contactLine: undefined } }));
    expect(lines(first!).filter((l) => l.y1 < 100)).toHaveLength(0);
    expect(draws(first!).some((d) => d.text.startsWith("Phone"))).toBe(false);
    expect(draws(first!).some((d) => d.text === "Page 1 of 1")).toBe(true);
  });

  it("wraps a long contact line and keeps the body clear of the rule above it", async () => {
    const long = `Phone : 050 123 4567 • Email: info@x.test • ${"A long address line, ".repeat(9)}`;
    const [first] = await render(spec({ branding: { contactLine: long } }));
    const contact = draws(first!).filter((d) => d.size === 10 && d.y < 80);
    expect(contact.length).toBeGreaterThan(1);
    const rule = lines(first!).find((l) => l.thickness === 1.5 && l.y1 < 100)!;
    expect(rule.y1).toBeCloseTo(25 + contact.length * 12 + 10 + 0.75);
  });

  it("stacks the design's footer text above the rule", async () => {
    const [first] = await render(spec({ footerNote: "Thank you for your business" }));
    const note = drawOf(draws(first!), "Thank you for your business");
    const rule = lines(first!).find((l) => l.thickness === 1.5 && l.y1 < 100)!;
    expect(note.y).toBeGreaterThan(rule.y1);
  });
});

describe("classic chrome: title strip", () => {
  const strip = {
    title: "INVOICE",
    align: "center",
    left: "Ref: INV-1",
    right: "Date: November 24, 2026",
    underline: true,
  } as const;

  it("prints the reference left, the title centred (15 pt bold black) and the date right on one baseline, with a 60 pt underline", async () => {
    const [first] = await render(spec({ strip }));
    const list = draws(first!);
    const title = drawOf(list, "INVOICE");
    const left = drawOf(list, "Ref: INV-1");
    const right = drawOf(list, "Date: November 24, 2026");
    const titleWidth = await widthOf("INVOICE", 15, true);
    expect(title).toMatchObject({ size: 15, rg: "0 0 0" });
    expect(title.x).toBeCloseTo((W - titleWidth) / 2);
    expect(left).toMatchObject({ x: 30, size: 11 });
    expect(right.size).toBe(11);
    expect(right.x + (await widthOf(right.text, 11))).toBeCloseTo(W - 30);
    expect(left.y).toBeCloseTo(title.y);
    expect(right.y).toBeCloseTo(title.y);
    const underline = lines(first!).find((l) => l.thickness === 1 && l.rg === "0 0 0");
    expect(underline).toBeDefined();
    expect(underline!.x2 - underline!.x1).toBeCloseTo(60);
    expect((underline!.x1 + underline!.x2) / 2).toBeCloseTo(W / 2);
    expect(underline!.y1).toBeCloseTo(title.y - 5);
    // The strip is the first thing under the top margin, and the body follows below it.
    expect(title.y + 15).toBeLessThanOrEqual(H - 120 + 0.01);
    expect(drawOf(list, "Body").y).toBeLessThan(underline!.y1 - 15);
  });

  it("prints the strip on page 1 only", async () => {
    const all = await render(spec({ strip, blocks: longBody() }));
    expect(all.length).toBeGreaterThan(1);
    expect(draws(all[1]!).some((d) => d.text === "INVOICE")).toBe(false);
    expect(draws(all[0]!).some((d) => d.text === "INVOICE")).toBe(true);
  });

  it("draws no underline unless asked", async () => {
    const [first] = await render(spec({ strip: { ...strip, underline: false } }));
    expect(lines(first!).some((l) => l.thickness === 1)).toBe(false);
  });

  it("puts a left-aligned title at the left margin with the right text opposite", async () => {
    const [first] = await render(
      spec({ strip: { title: "QUOTATION", align: "left", right: "Ref: Q-1", underline: true } }),
    );
    const list = draws(first!);
    expect(drawOf(list, "QUOTATION").x).toBe(30);
    expect(drawOf(list, "Ref: Q-1").x + (await widthOf("Ref: Q-1", 11))).toBeCloseTo(W - 30);
    const underline = lines(first!).find((l) => l.thickness === 1)!;
    expect(underline.x1).toBe(30);
  });

  it("puts the side texts on a line of their own when the three do not fit on one", async () => {
    const [first] = await render(
      spec({
        strip: {
          ...strip,
          left: "Ref: A-VERY-LONG-REFERENCE-NUMBER-THAT-TAKES-THE-ROOM-0000000001",
        },
      }),
    );
    const list = draws(first!);
    const left = drawOf(list, "Ref: A-VERY-LONG-REFERENCE-NUMBER-THAT-TAKES-THE-ROOM-0000000001");
    const title = drawOf(list, "INVOICE");
    expect(left.y).toBeGreaterThan(title.y);
    expect(drawOf(list, "Date: November 24, 2026").y).toBeCloseTo(left.y);
  });

  it("falls back to the usual title line when the classic page has no strip", async () => {
    const [first] = await render(spec());
    const title = drawOf(draws(first!), "INVOICE Ref: INV-1");
    expect(title).toMatchObject({ x: 30, size: 12 });
    expect(title.rg.startsWith(BRAND)).toBe(true);
  });
});

describe("classic chrome: Arabic name", () => {
  const asked: { text: string; size: number }[] = [];
  const shaper: PdfDocumentSpec["shaper"] = {
    measure: (text, size) => text.length * size * 0.5,
    rasterize: async (text, size) => {
      asked.push({ text, size });
      return {
        image: { format: "png", bytes: png(1, 1) },
        width: 20,
        height: 10,
        baselineFromTop: 8,
        offsetX: 0,
      };
    },
  };

  it("draws the Arabic name (22 pt) through the shaper above the English name", async () => {
    const arabic = "شركة الفا للتجارة";
    const [first] = await render(
      spec({ shaper, branding: { arabicName: arabic } }),
    );
    expect(asked).toContainEqual({ text: arabic, size: 22 });
    // The English name sits under the Arabic line: 22 pt * 1.25 leading + 6 pt gap below the header top.
    expect(drawOf(draws(first!), "Tenant One").y).toBeCloseTo(
      H - 20 - (22 * 1.25 + 6) - 14,
    );
  });

  it("reports unsupported text without a shaper, like every other Arabic line", async () => {
    await expect(
      renderPdfBytes(spec({ branding: { arabicName: "شركة" } })),
    ).rejects.toMatchObject({ code: "unsupported-text" });
  });
});

describe("classic chrome: other looks", () => {
  const standardLook = {
    align: "left",
    nameSizePt: 14,
    detailSizePt: 9,
    color: "accent",
    logoPosition: "above",
    logoMaxWidthPt: 80,
    logoMaxHeightPt: 40,
    offsetTopPt: 0,
    look: "standard",
  } as const;

  it("the standard header look repeats on every page under the classic chrome, with the details under the name", async () => {
    const all = await render(
      spec({
        logo: png(200, 100),
        branding: { header: standardLook, details: ["Business Bay"] },
        blocks: longBody(),
      }),
    );
    expect(all.length).toBeGreaterThan(1);
    for (const stream of all) {
      expect(pictures(stream)[0]).toMatchObject({ width: 80, height: 40 });
      expect(draws(stream).some((d) => d.text === "Business Bay" && d.size === 9)).toBe(true);
      // No classic brand rule under the header.
      expect(lines(stream).filter((l) => l.thickness === 1.5 && l.y1 > H / 2)).toHaveLength(0);
    }
  });

  it("prints side texts alone when the strip has no title", async () => {
    const [first] = await render(spec({ strip: { title: "", left: "Ref: 7", right: "Date: x" } }));
    const list = draws(first!);
    expect(drawOf(list, "Ref: 7").x).toBe(30);
    expect(drawOf(list, "Date: x").y).toBeCloseTo(drawOf(list, "Ref: 7").y);
  });

  it("draws the contact line in the document font when Times cannot (a character outside Latin-1)", async () => {
    const fonts = await loadFonts();
    const withFonts = (contactLine: string) =>
      renderPdfBytes({
        ...spec({ branding: { contactLine } }),
        fonts: { regular: new Uint8Array(fonts.regular), bold: new Uint8Array(fonts.bold!) },
      });
    const [times] = await pages(await withFonts("Phone : 050 • Email: a@b.c"));
    expect(times).toContain("/Times-Roman");
    const [inter] = await pages(await withFonts("Phone : 050 • Ω Business Bay"));
    expect(inter).not.toContain("/Times-Roman");
    // Still a centred, ruled foot.
    expect(lines(inter!).some((l) => l.thickness === 1.5 && l.y1 < 100)).toBe(true);
  });
});
