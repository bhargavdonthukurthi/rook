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
import type { PdfDocumentSpec, PdfHeaderStyle } from "./types";

// Content-stream checks only: nothing here needs pdftotext. Text is the standard Helvetica (no font files).

/* ---------------------------------------------------------------- helpers */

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
/** A grey PNG of the given size: enough for the engine to embed and scale. */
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

/** Every page's content stream, with the random-looking suffix of font and image names removed. */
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

const DEFAULTS: PdfHeaderStyle = {
  align: "left",
  nameSizePt: 14,
  detailSizePt: 9,
  color: "accent",
  logoPosition: "above",
  logoMaxWidthPt: 80,
  logoMaxHeightPt: 40,
  offsetTopPt: 0,
};
const NAME = "Tenant One";
const DETAILS = ["Business Bay", "info@x.test"];
const PAGE_W = 595.28;
const MARGIN = 30;
const AVAILABLE = PAGE_W - 2 * MARGIN;
const TOP = 841.89 - MARGIN;
const BRAND = "0.137";

function spec(
  header?: Partial<PdfHeaderStyle>,
  extra: {
    logo?: Uint8Array;
    letterhead?: Uint8Array;
    page?: PdfDocumentSpec["page"];
    baseFontSize?: 9 | 10 | 11;
    blocks?: PdfDocumentSpec["blocks"];
    shaper?: PdfDocumentSpec["shaper"];
    details?: string[];
  } = {},
): PdfDocumentSpec {
  return {
    orgId: 1,
    title: "INVOICE",
    reference: "INV-1",
    branding: {
      orgId: 1,
      name: NAME,
      color: "#234567",
      details: extra.details ?? DETAILS,
      ...(header ? { header: { ...DEFAULTS, ...header } } : {}),
      ...(extra.logo ? { logo: { bytes: extra.logo, format: "png" } } : {}),
      ...(extra.letterhead
        ? { letterhead: { bytes: extra.letterhead, format: "png" } }
        : {}),
    },
    blocks: extra.blocks ?? [{ type: "text", text: "Body" }],
    ...(extra.page ? { page: extra.page } : {}),
    ...(extra.baseFontSize ? { baseFontSize: extra.baseFontSize } : {}),
    ...(extra.shaper ? { shaper: extra.shaper } : {}),
  };
}
const first = async (s: PdfDocumentSpec) =>
  (await pages(await renderPdfBytes(s)))[0]!;

/* ------------------------------------------------------------- the tests */

describe("company header: defaults reproduce the original header exactly", () => {
  it("no header style and the explicit default style give the same page, with and without a logo", async () => {
    for (const logo of [undefined, png(200, 100), png(30, 30)])
      for (const baseFontSize of [9, 10, 11] as const) {
        const plain = await first(spec(undefined, { logo, baseFontSize }));
        const explicit = await first(spec({}, { logo, baseFontSize }));
        expect(explicit).toBe(plain);
      }
  });

  it("the original geometry: left, 14 pt bold name, 9 pt details, logo above at most 80 x 40", async () => {
    const stream = await first(spec(undefined, { logo: png(200, 100) }));
    const [picture] = pictures(stream);
    // 2:1 logo scaled to fit 80 x 40 -> 80 x 40, top at the top margin.
    expect(picture).toMatchObject({ width: 80, height: 40, x: MARGIN });
    expect(picture!.y + picture!.height).toBeCloseTo(TOP);
    const list = draws(stream);
    const name = drawOf(list, NAME);
    expect(name).toMatchObject({ x: MARGIN, size: 14 });
    expect(name.y).toBeCloseTo(TOP - 40 - 8 - 14);
    expect(name.rg.startsWith(BRAND)).toBe(true);
    const detail = drawOf(list, DETAILS[0]!);
    expect(detail).toMatchObject({ x: MARGIN, size: 9, rg: "0 0 0" });
    expect(detail.y).toBeCloseTo(name.y - (18 - 14) - 9);
    expect(drawOf(list, DETAILS[1]!).y).toBeCloseTo(detail.y - 12);
  });
});

describe("company header: alignment", () => {
  it("centres and right-aligns the name and every detail line within the printable width", async () => {
    for (const align of ["center", "right"] as const) {
      const list = draws(await first(spec({ align })));
      const place = (w: number) =>
        align === "center"
          ? MARGIN + (AVAILABLE - w) / 2
          : MARGIN + AVAILABLE - w;
      expect(drawOf(list, NAME).x).toBeCloseTo(
        place(await widthOf(NAME, 14, true)),
      );
      for (const detail of DETAILS)
        expect(drawOf(list, detail).x).toBeCloseTo(
          place(await widthOf(detail, 9)),
        );
    }
  });

  it("aligns each wrapped line of a long name on its own", async () => {
    const long =
      "A very long company name that has to wrap onto several lines of the header LLC";
    const s = spec({ align: "right", nameSizePt: 18 });
    s.branding.name = long;
    const list = draws(await first(s)).filter((d) => d.size === 18);
    expect(list.length).toBeGreaterThan(1);
    for (const line of list)
      expect(line.x + (await widthOf(line.text, 18, true))).toBeCloseTo(
        MARGIN + AVAILABLE,
      );
    // Different line widths, so different left edges.
    expect(new Set(list.map((l) => l.x.toFixed(2))).size).toBeGreaterThan(1);
  });

  it("aligns the logo above the text the same way", async () => {
    const logo = png(200, 100);
    expect(pictures(await first(spec({ align: "center" }, { logo })))[0]!.x).toBeCloseTo(
      MARGIN + (AVAILABLE - 80) / 2,
    );
    expect(pictures(await first(spec({ align: "right" }, { logo })))[0]!.x).toBeCloseTo(
      MARGIN + AVAILABLE - 80,
    );
  });
});

describe("company header: size, colour and offset", () => {
  it("draws the name and details at the chosen sizes and keeps the original line proportions", async () => {
    const stream = await first(spec({ nameSizePt: 18, detailSizePt: 11 }));
    const list = draws(stream);
    const name = drawOf(list, NAME);
    expect(name.size).toBe(18);
    expect(name.y).toBeCloseTo(TOP - 18);
    const detail = drawOf(list, DETAILS[0]!);
    expect(detail.size).toBe(11);
    // after the name the cursor moved down by 18 * 18 / 14, then the detail baseline is its size below
    expect(detail.y).toBeCloseTo(TOP - (18 * 18) / 14 - 11);
    expect(drawOf(list, DETAILS[1]!).y).toBeCloseTo(detail.y - (11 * 12) / 9);
    const small = draws(await first(spec({ nameSizePt: 11, detailSizePt: 8 })));
    expect(drawOf(small, NAME).size).toBe(11);
    expect(drawOf(small, DETAILS[0]!).size).toBe(8);
  });

  it("content below the header moves with the header size", async () => {
    const small = drawOf(draws(await first(spec({ nameSizePt: 11 }))), "INVOICE INV-1");
    const large = drawOf(draws(await first(spec({ nameSizePt: 18 }))), "INVOICE INV-1");
    expect(large.y).toBeLessThan(small.y);
  });

  it("scales the chosen sizes with the document base font size like the defaults", async () => {
    const list = draws(await first(spec({ nameSizePt: 18 }, { baseFontSize: 11 })));
    expect(drawOf(list, NAME).size).toBeCloseTo(18 * 1.1);
  });

  it("colours the name accent, dark or muted; muted also greys the details", async () => {
    const colours = async (color: PdfHeaderStyle["color"]) => {
      const list = draws(await first(spec({ color })));
      return [drawOf(list, NAME).rg, drawOf(list, DETAILS[0]!).rg];
    };
    const [accent, dark, muted] = [
      await colours("accent"),
      await colours("dark"),
      await colours("muted"),
    ];
    expect(accent[0]!.startsWith(BRAND)).toBe(true);
    expect(accent[1]).toBe("0 0 0");
    expect(dark).toEqual(["0 0 0", "0 0 0"]);
    expect(muted[0]!.startsWith("0.42 0.45 0.5")).toBe(true);
    expect(muted[1]).toBe(muted[0]);
  });

  it("moves the header down by the offset and everything after it with it", async () => {
    const base = draws(await first(spec({ offsetTopPt: 0 })));
    const moved = draws(await first(spec({ offsetTopPt: 30 })));
    for (const text of [NAME, DETAILS[0]!, "INVOICE INV-1", "Body"])
      expect(drawOf(moved, text).y).toBeCloseTo(drawOf(base, text).y - 30);
    const withLogo = pictures(
      await first(spec({ offsetTopPt: 30 }, { logo: png(200, 100) })),
    )[0]!;
    expect(withLogo.y + withLogo.height).toBeCloseTo(TOP - 30);
  });

  it("keeps the printable-space guard: an offset that pushes the content off the page is refused", async () => {
    const page = { height: 200 };
    await expect(
      renderPdfBytes(spec({ offsetTopPt: 0 }, { page })),
    ).resolves.toBeInstanceOf(Uint8Array);
    await expect(
      renderPdfBytes(spec({ offsetTopPt: 100 }, { page })),
    ).rejects.toThrow("Branding leaves insufficient printable space.");
  });

  it("refuses sizes the engine cannot draw", async () => {
    await expect(renderPdfBytes(spec({ nameSizePt: 500 }))).rejects.toThrow(
      "Invalid header name size.",
    );
    await expect(renderPdfBytes(spec({ offsetTopPt: -5 }))).rejects.toThrow(
      "Invalid header offset.",
    );
  });
});

describe("company header: logo position and size", () => {
  const logo = png(200, 100);

  it("above puts the logo over the text; left and right put it beside the text, level with its top", async () => {
    const above = await first(spec({ logoPosition: "above" }, { logo }));
    const left = await first(spec({ logoPosition: "left" }, { logo }));
    const right = await first(spec({ logoPosition: "right" }, { logo }));
    // Text begins at the top (level with the logo) when beside, below the logo when above.
    expect(drawOf(draws(above), NAME).y).toBeCloseTo(TOP - 40 - 8 - 14);
    for (const stream of [left, right])
      expect(drawOf(draws(stream), NAME).y).toBeCloseTo(TOP - 14);
    expect(pictures(left)[0]).toMatchObject({ x: MARGIN, width: 80, height: 40 });
    expect(pictures(left)[0]!.y + 40).toBeCloseTo(TOP);
    expect(pictures(right)[0]!.x).toBeCloseTo(MARGIN + AVAILABLE - 80);
    // Text starts after the logo and its 10 pt gap on the left, at the margin on the right.
    expect(drawOf(draws(left), NAME).x).toBeCloseTo(MARGIN + 80 + 10);
    expect(drawOf(draws(right), NAME).x).toBeCloseTo(MARGIN);
    // A logo beside the text takes less height than one above it.
    expect(drawOf(draws(left), "INVOICE INV-1").y).toBeGreaterThan(
      drawOf(draws(above), "INVOICE INV-1").y,
    );
  });

  it("aligns the text inside the space left beside the logo", async () => {
    const list = draws(
      await first(spec({ logoPosition: "left", align: "right" }, { logo })),
    );
    expect(drawOf(list, NAME).x + (await widthOf(NAME, 14, true))).toBeCloseTo(
      MARGIN + AVAILABLE,
    );
    const centred = draws(
      await first(spec({ logoPosition: "right", align: "center" }, { logo })),
    );
    const textWidth = AVAILABLE - 80 - 10;
    expect(drawOf(centred, NAME).x).toBeCloseTo(
      MARGIN + (textWidth - (await widthOf(NAME, 14, true))) / 2,
    );
  });

  it("the header is as tall as the taller of the logo and the text", async () => {
    const tall = png(100, 100);
    const stream = await first(
      spec(
        { logoPosition: "left", logoMaxWidthPt: 120, logoMaxHeightPt: 120 },
        { logo: tall },
      ),
    );
    const [picture] = pictures(stream);
    expect(picture).toMatchObject({ width: 120, height: 120 });
    const title = drawOf(draws(stream), "INVOICE INV-1");
    // 120 pt logo, 8 pt gap, 12 pt title size.
    expect(title.y).toBeCloseTo(TOP - 120 - 8 - 12);
  });

  it("scales the logo to the chosen box", async () => {
    for (const [w, h] of [
      [56, 28],
      [80, 40],
      [120, 60],
    ] as const) {
      const [picture] = pictures(
        await first(spec({ logoMaxWidthPt: w, logoMaxHeightPt: h }, { logo })),
      );
      expect(picture!.width).toBeCloseTo(w);
      expect(picture!.height).toBeCloseTo(h);
    }
  });

  it("puts the logo above when there is no room beside the text", async () => {
    const stream = await first(
      spec(
        { logoPosition: "left", logoMaxWidthPt: 120, logoMaxHeightPt: 60 },
        { logo, page: { width: 220 } },
      ),
    );
    const [picture] = pictures(stream);
    expect(picture!.y + picture!.height).toBeCloseTo(TOP);
    expect(drawOf(draws(stream), NAME).y).toBeCloseTo(TOP - 60 - 8 - 14);
  });
});

describe("company header on a letterhead", () => {
  const letterhead = png(100, 140);
  const page = { top: 105 };
  const many = Array.from({ length: 70 }, (_, i) => ({
    type: "text" as const,
    text: `Line ${i + 1}`,
  }));

  it("a letterhead alone prints no company name, details or logo (unchanged)", async () => {
    const stream = await first(spec(undefined, { letterhead, page, logo: png(200, 100) }));
    const list = draws(stream);
    expect(list.some((d) => d.text === NAME)).toBe(false);
    expect(list.some((d) => d.text === DETAILS[0])).toBe(false);
    // only the letterhead picture itself
    expect(pictures(stream)).toHaveLength(1);
    expect(drawOf(list, "INVOICE INV-1").y).toBeCloseTo(841.89 - 105 - 12);
  });

  it("with headerOverBackground the header prints on the first page, over the letterhead", async () => {
    const stream = await first(
      spec(undefined, {
        letterhead,
        page: { ...page, headerOverBackground: true },
        logo: png(200, 100),
      }),
    );
    const list = draws(stream);
    expect(drawOf(list, NAME).size).toBe(14);
    expect(drawOf(list, DETAILS[0]!)).toBeTruthy();
    // letterhead picture first, then the logo
    expect(pictures(stream)).toHaveLength(2);
    // top of the header is at the reserved top space; the title and body start below it
    const logo = pictures(stream)[1]!;
    expect(logo.y + logo.height).toBeCloseTo(841.89 - 105);
    expect(drawOf(list, "INVOICE INV-1").y).toBeLessThan(841.89 - 105 - 12 - 40);
  });

  it("the body starts below a tall header and every page still fits its content", async () => {
    const withHeader = await pages(
      await renderPdfBytes(
        spec({ nameSizePt: 18, offsetTopPt: 40 }, {
          letterhead,
          page: { ...page, headerOverBackground: true },
          blocks: many,
        }),
      ),
    );
    const without = await pages(
      await renderPdfBytes(spec(undefined, { letterhead, page, blocks: many })),
    );
    const body = (stream: string) => drawOf(draws(stream), "Line 1").y;
    expect(body(withHeader[0]!)).toBeLessThan(body(without[0]!));
    expect(withHeader.length).toBeGreaterThanOrEqual(without.length);
    // The header is on the first page only; later pages keep just the title line.
    expect(withHeader.slice(1).every((p) => !draws(p).some((d) => d.text === NAME))).toBe(true);
    expect(draws(withHeader[0]!).some((d) => d.text === NAME)).toBe(true);
    for (const stream of withHeader.slice(1))
      expect(draws(stream).some((d) => d.text === "INVOICE INV-1")).toBe(true);
  });

  it("a block that fits a later page is not refused only because the first page has a header", async () => {
    // About 48 lines of 13 pt fit a later page (title only) but not the first page below a 120 pt header offset.
    const block = {
      type: "text" as const,
      text: "word ".repeat(1000).trim(),
      keepTogether: true,
    };
    await expect(
      renderPdfBytes(
        spec({ offsetTopPt: 120 }, {
          letterhead,
          page: { ...page, headerOverBackground: true },
          blocks: [block],
        }),
      ),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it("pre-printed stationery still suppresses the header unless the caller turns that flag off", async () => {
    const stream = await first(
      spec(undefined, {
        page: { preprinted: true, headerOverBackground: true },
      }),
    );
    expect(draws(stream).some((d) => d.text === NAME)).toBe(false);
    // no letterhead file and not pre-printed: the header prints whatever headerOverBackground says
    const plain = await first(spec(undefined, { page: { headerOverBackground: true } }));
    expect(draws(plain).some((d) => d.text === NAME)).toBe(true);
    expect(plain).toBe(await first(spec(undefined)));
  });
});

describe("company header: Arabic text goes through the shaper", () => {
  it("aligns shaped details by the shaper's width and draws them as pictures", async () => {
    const mark = png(40, 10);
    const arabic = "ألفا للمقاولات";
    const s = spec({ align: "right" }, {
      details: [arabic],
      shaper: {
        measure: (text) => text.length * 5,
        rasterize: async () => ({
          image: { bytes: mark, format: "png" },
          width: 40,
          height: 10,
          baselineFromTop: 8,
          offsetX: 0,
        }),
      },
    });
    const stream = await first(s);
    const shaped = pictures(stream).find((p) => p.width === 40 && p.height === 10);
    expect(shaped).toBeTruthy();
    expect(shaped!.x).toBeCloseTo(MARGIN + AVAILABLE - arabic.length * 5);
  });

  it("refuses Arabic header text without a shaper, as before", async () => {
    await expect(
      renderPdfBytes(spec(undefined, { details: ["ألفا"] })),
    ).rejects.toThrow(/shaping/i);
  });
});
