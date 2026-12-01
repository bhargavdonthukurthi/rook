// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { renderPdfBytes } from "./renderer";
import type { PdfBlock, PdfMoney } from "./types";
import { customTable } from "../domain/custom-table";
import { lines, pageOps, run, texts, type Op } from "./content-ops.test-util";

/** The ruled totals (Flutter): a 240 pt box at the right edge, grey rows, a bold final row between two 1 pt black rules. */
const PAGE_WIDTH = 595.28;
const MARGIN = 30;
const RIGHT = PAGE_WIDTH - MARGIN;
const BOX = 240;

const money = (label: string, minor: number, ruled?: PdfMoney["ruled"]): PdfMoney => ({
  type: "money",
  label,
  minor,
  currency: "USD",
  ...(ruled ? { ruled } : {}),
});

const render = (blocks: PdfBlock[]) =>
  renderPdfBytes({
    orgId: 1,
    title: "INVOICE",
    reference: "INV-1",
    branding: { orgId: 1, name: "Tenant One", color: "#234567" },
    blocks,
  });
const ops = async (blocks: PdfBlock[]) => (await pageOps(await render(blocks)))[0]!;

async function helvetica(bold: boolean) {
  const font = await (await PDFDocument.create()).embedFont(
    bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
  );
  return (value: string, size: number) => font.widthOfTextAtSize(value, size);
}

const RULED: PdfBlock[] = [
  money("Subtotal", 100000, "row"),
  money("Discount", -10000, "row"),
  money("Tax (7.5%)", 6750, "row"),
  money("Gross Total", 96750, "row"),
  money("Retention (5%)", -4837, "row"),
  money("Balance Due Now", 91913, "final"),
];

describe("ruled totals", () => {
  it("prints a 240 pt box whose labels start at the box edge and amounts end at the content edge", async () => {
    const out = await ops(RULED);
    const regular = await helvetica(false);
    for (const label of ["Subtotal", "Discount", "Tax (7.5%)", "Gross Total", "Retention (5%)"])
      expect(run(out, label)!.x).toBeCloseTo(RIGHT - BOX, 2);
    for (const [amount, size] of [
      ["$1,000.00", 10],
      ["-$100.00", 10],
      ["$67.50", 10],
    ] as const) {
      const r = run(out, amount)!;
      expect(r.x + regular(amount, size)).toBeCloseTo(RIGHT, 1);
    }
    // the final row's label starts at the same edge and its amount ends at the same edge
    const bold = await helvetica(true);
    expect(run(out, "Balance Due Now")!.x).toBeCloseTo(RIGHT - BOX, 2);
    expect(run(out, "$919.13")!.x + bold("$919.13", 11)).toBeCloseTo(RIGHT, 1);
  });

  it("plain rows are 10 pt regular grey (424242), label and amount on one baseline, no brand colour", async () => {
    const out = await ops(RULED);
    for (const [label, amount] of [
      ["Subtotal", "$1,000.00"],
      ["Tax (7.5%)", "$67.50"],
      ["Retention (5%)", "-$48.37"],
    ]) {
      const l = run(out, label!)!,
        a = run(out, amount!)!;
      for (const t of [l, a]) {
        expect(t.size).toBe(10);
        expect(t.bold).toBe(false);
        expect(t.color).toBe("#424242");
      }
      expect(a.y).toBeCloseTo(l.y, 3);
    }
    expect(texts(out).filter((t) => t.color === "#234567" && !/INVOICE|Tenant|INV/.test(t.text))).toHaveLength(0);
  });

  it("rows keep the order they were given, one under the other with a tight pitch", async () => {
    const out = await ops(RULED);
    const ys = ["Subtotal", "Discount", "Tax (7.5%)", "Gross Total", "Retention (5%)", "Balance Due Now"].map(
      (l) => run(out, l)!.y,
    );
    for (let i = 1; i < ys.length - 1; i++) expect(ys[i - 1]! - ys[i]!).toBeCloseTo(18, 1);
    expect(ys[4]!).toBeGreaterThan(ys[5]!);
  });

  it("the final row is bold 11 pt black between two 1 pt black rules, 240 pt wide", async () => {
    const out = await ops(RULED);
    const rules = lines(out);
    expect(rules).toHaveLength(2);
    for (const rule of rules) {
      expect(rule.thickness).toBe(1);
      expect(rule.color).toBe("#000000");
      expect(rule.x1).toBeCloseTo(RIGHT - BOX, 2);
      expect(rule.x2).toBeCloseTo(RIGHT, 2);
    }
    const label = run(out, "Balance Due Now")!;
    const amount = run(out, "$919.13")!;
    for (const t of [label, amount]) {
      expect(t.bold).toBe(true);
      expect(t.size).toBe(11);
      expect(t.color).toBe("#000000");
    }
    const [top, bottom] = [rules[0]!.y, rules[1]!.y];
    expect(top).toBeGreaterThan(label.y);
    expect(bottom).toBeLessThan(label.y);
    // the retention row sits above the top rule
    expect(run(out, "Retention (5%)")!.y).toBeGreaterThan(top);
  });

  it("shows a negative discount with a leading minus", async () => {
    const out = await ops(RULED);
    expect(run(out, "-$100.00")).toBeDefined();
    expect(run(out, "$100.00")).toBeUndefined();
  });

  it("a final row alone (no other lines) is still ruled above and below", async () => {
    const out = await ops([money("Total", 5000, "final")]);
    expect(lines(out)).toHaveLength(2);
    expect(run(out, "Total")!.bold).toBe(true);
  });

  it("a right-aligned note under the box (amount in words) follows the final row", async () => {
    const out = await ops([
      ...RULED,
      { type: "text", text: "Amount in words: Nine hundred nineteen dollars", align: "right" },
    ]);
    const note = texts(out).find((t) => t.text.startsWith("Amount in words"))!;
    const bottomRule = lines(out)[1]!;
    expect(note.y).toBeLessThan(bottomRule.y);
    // right aligned: the note ends at the content edge
    const regular = await helvetica(false);
    expect(note.x + regular(note.text, note.size)).toBeCloseTo(RIGHT, 1);
  });

  it("sits at the right edge of a side-by-side cell too", async () => {
    const out = await ops([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: [{ type: "text", text: "Payment terms" }] },
          { widthPct: 50, blocks: [money("Subtotal", 100000, "row"), money("Total", 100000, "final")] },
        ],
      },
    ]);
    const regular = await helvetica(false);
    const right = run(out, "$1,000.00")!;
    // the 50 % cell is narrower than 240 pt? no: (535 - 12) / 2 = 261; the box is its right 240 pt
    expect(right.x + regular("$1,000.00", 10)).toBeCloseTo(RIGHT, 1);
    expect(run(out, "Subtotal")!.x).toBeCloseTo(RIGHT - BOX, 2);
    expect(lines(out)).toHaveLength(2);
  });

  it("scales its sizes with the document base font size", async () => {
    const bytes = await renderPdfBytes({
      orgId: 1,
      title: "INVOICE",
      reference: "INV-1",
      branding: { orgId: 1, name: "Tenant One" },
      baseFontSize: 11,
      blocks: RULED,
    });
    const out = (await pageOps(bytes))[0]!;
    expect(run(out, "Subtotal")!.size).toBeCloseTo(11, 5);
    expect(run(out, "Balance Due Now")!.size).toBeCloseTo(12.1, 5);
  });

  it("a label with a word too wide for the box is refused like every other money row", async () => {
    await expect(
      render([money("Aveeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeerylongword", 100, "row")]),
    ).rejects.toThrow(/does not fit/);
  });

  it("a long label wraps onto a second line inside the box instead of overflowing it, and the rows below move down", async () => {
    const long = "Retention (5%) (Release: Nov 24, 2027) held until completion";
    const out = await ops([money(long, -4837, "row"), money("Total", 91913, "final")]);
    const first = run(out, "Retention (5%) (Release: Nov 24, 2027)")!;
    expect(first).toBeDefined();
    const regular = await helvetica(false);
    const amount = run(out, "-$48.37")!;
    // the amount stays on the first line, the label's rest is on the line under it, and nothing crosses the box
    const rest = out.filter((o): o is Extract<Op, { kind: "text" }> => o.kind === "text" && "held until completion".startsWith(o.text.trim()) && o.text.trim().length > 3)[0];
    expect(rest).toBeDefined();
    expect(first.y - rest!.y).toBeCloseTo(12, 1);
    expect(first.y).toBeCloseTo(amount.y, 1);
    expect(first.x + regular(first.text, 10)).toBeLessThanOrEqual(amount.x);
    const rules = lines(out);
    expect(rules).toHaveLength(2);
    // the final row starts a full two-line row below the wrapped one (18 pt + one 12 pt line)
    expect(first.y - rules[0]!.y).toBeGreaterThan(18);
  });

  it("keeps the whole box on one page with the table's last row", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => [String(i + 1), `Item ${i + 1}`, "1"]);
    const pages = await pageOps(
      await render([
        {
          type: "table",
          currency: "USD",
          table: customTable({
            headers: ["#", "Description", "Amount"],
            rows,
            amountColumnIndex: 2,
            showSubtotal: false,
            showTotal: false,
          }),
        },
        ...RULED,
      ]),
    );
    const holder = (page: Op[]) => run(page, "Subtotal") && run(page, "Balance Due Now");
    expect(pages.filter((p) => holder(p))).toHaveLength(1);
    const last = pages.at(-1)!;
    expect(run(last, "Subtotal")).toBeDefined();
    expect(run(last, "Balance Due Now")).toBeDefined();
    // the last item of the table prints on the same page as the totals
    expect(run(last, "Item 70")).toBeDefined();
  });
});

describe("the bold stacked money lines stay as they were", () => {
  it("without `ruled` a money line is the 10 pt bold row at a 32 pt pitch and draws no rules", async () => {
    const out = await ops([money("Subtotal", 100000), money("Total", 100000)]);
    expect(lines(out)).toHaveLength(0);
    const [a, b] = [run(out, "Subtotal")!, run(out, "Total")!];
    expect(a.bold).toBe(true);
    expect(a.size).toBe(10);
    expect(a.y - b.y).toBeCloseTo(32, 3);
    expect(a.x).toBeCloseTo(MARGIN, 3);
  });
});
