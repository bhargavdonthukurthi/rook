// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { renderPdfBytes } from "./renderer";
import type { PdfBlock, PdfBulletList, PdfLabelledBox } from "./types";
import { pageOps, rects, texts, type Op } from "./content-ops.test-util";

/** The labelled box (Flutter bank details) and the bullet list (Flutter notes and terms). */
const PAGE_WIDTH = 595.28;
const MARGIN = 30;
const AVAILABLE = PAGE_WIDTH - 2 * MARGIN;

const render = (blocks: PdfBlock[], baseFontSize?: 9 | 10 | 11) =>
  renderPdfBytes({
    orgId: 1,
    title: "INVOICE",
    reference: "INV-1",
    branding: { orgId: 1, name: "Tenant One", color: "#234567" },
    blocks,
    ...(baseFontSize ? { baseFontSize } : {}),
  });
const pages = async (blocks: PdfBlock[], baseFontSize?: 9 | 10 | 11) =>
  pageOps(await render(blocks, baseFontSize));

async function helvetica() {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  return (value: string, size: number) => font.widthOfTextAtSize(value, size);
}

/** The frame of a box: an unfilled 1 pt black rectangle as wide as the content area. */
const frames = (ops: Op[]) =>
  rects(ops).filter(
    (r) => Math.abs(r.width - AVAILABLE) < 0.01 && r.stroke === "#000000" && r.lineWidth === 1,
  );
const at = (ops: Op[], value: string) => texts(ops).find((t) => t.text === value)!;

const INTRO = "Kindly transfer the payment to the following bank account:";
const box = (extra: Partial<PdfLabelledBox> = {}): PdfLabelledBox => ({
  type: "box",
  intro: INTRO,
  rows: [
    { label: "Account name", value: "Alpha Contracting LLC" },
    { label: "IBAN", value: "AE070331234567890123456" },
    { label: "Bank", value: "Emirates NBD" },
  ],
  ...extra,
});
/** `count` one-line paragraphs (21 pt each with their gap). */
const filler = (count: number): PdfBlock[] =>
  Array.from({ length: count }, (_, i) => ({ type: "text", text: `Filler line ${i + 1}` }));

describe("labelled box", () => {
  it("frames the whole content width with a 1 pt black unfilled border", async () => {
    const [first] = await pages([box()]);
    const [frame, ...more] = frames(first!);
    expect(more).toHaveLength(0);
    expect(frame!.x).toBeCloseTo(MARGIN, 2);
    expect(frame!.fill).toBeUndefined();
    // padding 16 top and bottom + intro (11 pt x 1.3 + 5 gap) + three rows (10 pt x 1.2 + 2 + 2).
    expect(frame!.height).toBeCloseTo(32 + (11 * 1.3 + 5) + 3 * 16, 2);
  });

  it("pads 16 pt: the intro starts 16 pt inside and 16 pt below the top edge", async () => {
    const [first] = await pages([box()]);
    const frame = frames(first!)[0]!,
      top = frame.y + frame.height,
      intro = at(first!, INTRO);
    expect(intro.x).toBeCloseTo(MARGIN + 16, 2);
    expect(intro.size).toBe(11);
    expect(intro.bold).toBe(false);
    expect(intro.y).toBeCloseTo(top - 16 - 11, 2);
  });

  it("lays the rows out as label 100 pt / colon 15 pt / value, 10 pt regular, 2 pt above each row", async () => {
    const [first] = await pages([box()]);
    const frame = frames(first!)[0]!,
      top = frame.y + frame.height,
      left = MARGIN + 16;
    const label = at(first!, "Account name"),
      value = at(first!, "Alpha Contracting LLC");
    expect(label.x).toBeCloseTo(left, 2);
    expect(value.x).toBeCloseTo(left + 100 + 15, 2);
    expect(label.size).toBe(10);
    expect(label.bold).toBe(false);
    const colons = texts(first!).filter((t) => t.text === ":");
    expect(colons).toHaveLength(3);
    for (const colon of colons) expect(colon.x).toBeCloseTo(left + 100, 2);
    // First row: below the padding and the intro, 2 pt row padding above the 10 pt line.
    expect(label.y).toBeCloseTo(top - 16 - (11 * 1.3 + 5) - 2 - 10, 2);
    // The next row is one row (12 + 4 pt) lower.
    expect(at(first!, "IBAN").y).toBeCloseTo(label.y - 16, 2);
    expect(colons[0]!.y).toBeCloseTo(label.y, 2);
    expect(value.y).toBeCloseTo(label.y, 2);
  });

  it("prints no intro when the block has none, and the rows move up to the padding", async () => {
    const [first] = await pages([box({ intro: undefined })]);
    const frame = frames(first!)[0]!;
    expect(texts(first!).some((t) => t.text === INTRO)).toBe(false);
    expect(frame.height).toBeCloseTo(32 + 3 * 16, 2);
    expect(at(first!, "Account name").y).toBeCloseTo(frame.y + frame.height - 16 - 2 - 10, 2);
  });

  it("splits the line at the first colon only: the value keeps later colons (done by the caller), no colon without a label", async () => {
    const [first] = await pages([
      box({
        rows: [
          { label: "Note", value: "ref: 12" },
          { value: "Payable on receipt" },
        ],
      }),
    ]);
    expect(at(first!, "ref: 12").x).toBeCloseTo(MARGIN + 16 + 115, 2);
    // A row without a label spans the inner width from the left padding and has no colon.
    expect(at(first!, "Payable on receipt").x).toBeCloseTo(MARGIN + 16, 2);
    expect(texts(first!).filter((t) => t.text === ":")).toHaveLength(1);
  });

  it("wraps a long value inside the value column and grows the row", async () => {
    const long = "word ".repeat(40).trim();
    const [first] = await pages([box({ intro: undefined, rows: [{ label: "Address", value: long }] })]);
    const measure = await helvetica();
    const valueRuns = texts(first!).filter((t) => t.x > MARGIN + 100);
    const valueRows = valueRuns.filter((t) => t.text !== ":");
    expect(valueRows.length).toBeGreaterThan(1);
    const column = AVAILABLE - 32 - 115;
    for (const t of valueRows) expect(measure(t.text, 10)).toBeLessThanOrEqual(column + 0.01);
    // Consecutive lines are 12 pt apart and the frame grows with them.
    expect(valueRows[0]!.y - valueRows[1]!.y).toBeCloseTo(12, 2);
    expect(frames(first!)[0]!.height).toBeCloseTo(32 + valueRows.length * 12 + 4, 2);
  });

  it("scales its text with the base font size but keeps the padding and frame", async () => {
    const [first] = await pages([box()], 11);
    expect(at(first!, "Account name").size).toBeCloseTo(11, 2);
    expect(at(first!, INTRO).size).toBeCloseTo(12.1, 2);
    expect(frames(first!)[0]!.x).toBeCloseTo(MARGIN, 2);
    expect(at(first!, INTRO).x).toBeCloseTo(MARGIN + 16, 2);
  });

  it("draws nothing for an empty box", async () => {
    const [first] = await pages([box({ intro: undefined, rows: [{ label: " ", value: " " }] })]);
    expect(frames(first!)).toHaveLength(0);
  });

  it("moves to the next page whole when it does not fit the space left", async () => {
    // 28 filler paragraphs leave room for the box; 32 do not (the box is about 100 pt high).
    const fits = await pages([...filler(28), box()]);
    expect(fits).toHaveLength(1);
    const moved = await pages([...filler(32), box()]);
    expect(moved).toHaveLength(2);
    expect(frames(moved[0]!)).toHaveLength(0);
    expect(frames(moved[1]!)).toHaveLength(1);
    // Everything of the box is on the second page, none of it on the first.
    for (const value of [INTRO, "Account name", "IBAN", "Bank", "Emirates NBD"]) {
      expect(texts(moved[0]!).some((t) => t.text === value)).toBe(false);
      expect(texts(moved[1]!).some((t) => t.text === value)).toBe(true);
    }
    const frame = frames(moved[1]!)[0]!;
    // The whole box stands on the page: nothing of it is cut off below the bottom margin.
    expect(frame.y).toBeGreaterThanOrEqual(MARGIN);
  });

  it("keeps the box and the heading before it together", async () => {
    const heading: PdfBlock = { type: "text", text: "Bank Details", bold: true, keepWithNext: true };
    const moved = await pages([...filler(31), heading, box()]);
    const headingPage = moved.findIndex((ops) => texts(ops).some((t) => t.text === "Bank Details"));
    const framePage = moved.findIndex((ops) => frames(ops).length > 0);
    expect(headingPage).toBe(framePage);
  });

  it("splits a box taller than a page, one frame per page, with no row lost", async () => {
    const rows = Array.from({ length: 90 }, (_, i) => ({ label: `Row ${i + 1}`, value: `Value ${i + 1}` }));
    const out = await pages([box({ rows })]);
    expect(out.length).toBeGreaterThan(1);
    for (const ops of out) {
      const found = frames(ops);
      expect(found).toHaveLength(1);
      expect(found[0]!.y).toBeGreaterThanOrEqual(MARGIN - 0.01);
    }
    const printed = out.flatMap((ops) => texts(ops).map((t) => t.text));
    for (const i of [1, 45, 90]) {
      expect(printed).toContain(`Row ${i}`);
      expect(printed).toContain(`Value ${i}`);
    }
    // The intro is printed once, on the first page.
    expect(printed.filter((t) => t === INTRO)).toHaveLength(1);
  });

  it("leaves the following text 8 pt below the frame", async () => {
    const [first] = await pages([box(), { type: "text", text: "After" }]);
    const frame = frames(first!)[0]!;
    // 8 pt gap, then the 10 pt line sits 10 pt under its top.
    expect(at(first!, "After").y).toBeCloseTo(frame.y - 8 - 10, 2);
  });
});

const bullets = (items: string[], size?: number): PdfBulletList => ({
  type: "bullets",
  items,
  ...(size ? { size } : {}),
});
const MARKER = "\u0095"; // the Windows-1252 byte of the bullet, as the content stream spells it
const markers = (ops: Op[]) => texts(ops).filter((t) => t.text === MARKER);

describe("bullet list", () => {
  it("prints the marker at the margin and the text 12 pt in", async () => {
    const [first] = await pages([bullets(["First point", "Second point"])]);
    const marks = markers(first!);
    expect(marks).toHaveLength(2);
    for (const mark of marks) expect(mark.x).toBeCloseTo(MARGIN, 2);
    expect(at(first!, "First point").x).toBeCloseTo(MARGIN + 12, 2);
    expect(at(first!, "Second point").x).toBeCloseTo(MARGIN + 12, 2);
    // The marker and its text share a baseline and a size.
    expect(marks[0]!.y).toBeCloseTo(at(first!, "First point").y, 2);
    expect(marks[0]!.size).toBe(at(first!, "First point").size);
  });

  it("indents wrapped lines to the text, not the marker, and gives only the first line a marker", async () => {
    const long = "alpha ".repeat(60).trim();
    const [first] = await pages([bullets([long])]);
    const measure = await helvetica();
    const body = texts(first!).filter((t) => t.text !== MARKER && t.x >= MARGIN && t.y < 800);
    const lines = body.filter((t) => t.text.startsWith("alpha"));
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.x).toBeCloseTo(MARGIN + 12, 2);
      expect(measure(line.text, 10)).toBeLessThanOrEqual(AVAILABLE - 12 + 0.01);
    }
    expect(markers(first!)).toHaveLength(1);
    // Lines of one item sit 13 pt apart.
    expect(lines[0]!.y - lines[1]!.y).toBeCloseTo(13, 2);
  });

  it("puts 2 pt between items and 8 pt after the list", async () => {
    const [first] = await pages([bullets(["One", "Two"]), { type: "text", text: "After" }]);
    expect(at(first!, "One").y - at(first!, "Two").y).toBeCloseTo(13 + 2, 2);
    expect(at(first!, "Two").y - at(first!, "After").y).toBeCloseTo(13 + 2 + 6, 2);
  });

  it("skips blank items and prints nothing for an empty list", async () => {
    const [first] = await pages([bullets(["", "  ", "Only one"]), bullets([" "])]);
    expect(markers(first!)).toHaveLength(1);
  });

  it("honours a size and scales the indent with the base font size", async () => {
    const [first] = await pages([bullets(["Sized"], 11)], 11);
    expect(at(first!, "Sized").size).toBe(11);
    expect(at(first!, "Sized").x).toBeCloseTo(MARGIN + 12 * 1.1, 2);
  });

  it("flows onto the next page line by line and keeps a heading with its first bullet", async () => {
    const heading: PdfBlock = { type: "text", text: "Notes:", bold: true, keepWithNext: true };
    const items = Array.from({ length: 80 }, (_, i) => `Point ${i + 1}`);
    const out = await pages([...filler(33), heading, bullets(items)]);
    expect(out.length).toBeGreaterThan(1);
    const headingPage = out.findIndex((ops) => texts(ops).some((t) => t.text === "Notes:"));
    expect(texts(out[headingPage]!).some((t) => t.text === "Point 1")).toBe(true);
    const total = out.reduce((sum, ops) => sum + markers(ops).length, 0);
    expect(total).toBe(80);
  });
});
