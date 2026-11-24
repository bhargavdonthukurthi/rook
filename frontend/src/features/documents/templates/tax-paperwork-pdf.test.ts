// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PdfBlock } from "../../../document-engine/types";
import { splitGstTax } from "../../../domain/discount-math";
import type { DocumentRow } from "../model";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import { amountInWords } from "./amount-in-words";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { fixedText } from "./label-dictionary";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { DESIGN_DEFS } from "./template-designs";
import {
  type PartyCardBlock,
  type TemplateBlock,
  type TemplateLayoutSchema,
  type WaterfallTotalsBlock,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tax_id: "100200300",
  meta_json: {},
};

function draftOf(
  schema: TemplateLayoutSchema,
  extra: {
    taxId?: string;
    unitPrice?: number;
    taxPercent?: number;
    currency?: string;
  } = {},
) {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "INV-1";
  d.clientName = "Client Co";
  d.clientAddress = "Client Street";
  d.clientEmail = "client@x.test";
  d.clientTaxId = extra.taxId ?? "";
  d.taxPercent = extra.taxPercent ?? 5;
  d.showSubtotal = true;
  if (extra.currency) d.currencyCode = extra.currency;
  d.items = [
    { description: "Cable", quantity: 1, unitPrice: extra.unitPrice ?? 5, type: "standard" },
  ];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return d;
}

function print(
  schema: TemplateLayoutSchema,
  extra?: Parameters<typeof draftOf>[1],
  saved?: Partial<DocumentRow>,
) {
  const d = draftOf(schema, extra);
  return schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, org as never, d.kind),
    ctx: buildVariableContext(org, d),
    saved,
  });
}

/** The canvas blocks of a design, mutated in place by `edit`. */
function blocksOf<T extends TemplateBlock["type"]>(
  schema: TemplateLayoutSchema,
  type: T,
): Extract<TemplateBlock, { type: T }>[] {
  return schema.rows
    .flatMap((r) => r.columns)
    .map((c) => c.block)
    .filter((b): b is Extract<TemplateBlock, { type: T }> => b.type === type);
}

/** A one-section design: a client party card and a totals block with a subtotal, tax and total line. */
function minimal(
  party: Partial<PartyCardBlock> = {},
  totals: Partial<WaterfallTotalsBlock> = {},
): TemplateLayoutSchema {
  const base = DESIGN_DEFS.find((d) => d.id === "tax_invoice")!.build();
  base.rows = [
    {
      id: "r_party",
      visible: true,
      columns: [
        {
          id: "c_party",
          widthPct: 100,
          block: { type: "party_card", id: "p", partyType: "client", title: "Bill to", ...party },
        },
      ],
    },
    {
      id: "r_totals",
      visible: true,
      columns: [
        {
          id: "c_totals",
          widthPct: 100,
          block: {
            type: "waterfall_totals",
            id: "w",
            items: [
              { id: "i1", label: "Subtotal", kind: "subtotal", visible: true },
              { id: "i2", label: "VAT", kind: "vat", visible: true, percent: 5 },
              { id: "i3", label: "Total", kind: "grand_total", visible: true },
            ],
            ...totals,
          },
        },
      ],
    },
  ];
  return base;
}

const flat = (blocks: PdfBlock[]): PdfBlock[] =>
  blocks.flatMap((b) => (b.type === "columns" ? b.cells.flatMap((c) => flat(c.blocks)) : [b]));
const texts = (blocks: PdfBlock[]) =>
  flat(blocks).flatMap((b) => (b.type === "text" ? [b.text] : []));
const moneyLines = (blocks: PdfBlock[]) =>
  flat(blocks).flatMap((b) => (b.type === "money" ? [{ label: b.label, minor: b.minor }] : []));

describe("client tax number in the party card", () => {
  it("prints '<organization tax label>: <value>' under the client's details", () => {
    const schema = minimal();
    schema.brandConfig.trnLabel = "Tax no.:";
    const out = print(schema, { taxId: "  29ABCDE1234F1Z5 " });
    expect(texts(out.blocks)).toContain("Client Street\nclient@x.test\nTax no.: 29ABCDE1234F1Z5");
  });

  it("uses the design's own tax label, with or without its colon", () => {
    for (const label of ["VAT No", "VAT No:", "VAT No: "]) {
      const schema = minimal();
      schema.brandConfig.trnLabel = label;
      expect(texts(print(schema, { taxId: "X1" }).blocks).join("\n")).toContain("VAT No: X1");
    }
  });

  it("prints nothing for an empty or blank number", () => {
    for (const taxId of ["", "   "]) {
      expect(texts(print(minimal(), { taxId }).blocks).join("\n")).not.toMatch(/Tax no\./);
    }
  });

  it("is switched off by showTaxId: false", () => {
    const out = print(minimal({ showTaxId: false }), { taxId: "X1" });
    expect(texts(out.blocks).join("\n")).not.toContain("X1");
  });

  it("prints on a client card only, never the organization's own card", () => {
    const schema = minimal({ partyType: "contractor" });
    schema.brandConfig.trnLabel = "Tax no.:";
    const out = print(schema, { taxId: "CLIENT-ONLY" });
    const lines = texts(out.blocks).join("\n");
    expect(lines).toContain("Tax no.: 100200300"); // the organization's own number, as before
    expect(lines).not.toContain("CLIENT-ONLY");
  });

  it("is the variable {{client.tax_id}} too", () => {
    const d = draftOf(minimal(), { taxId: "V-1" });
    expect(buildVariableContext(org, d)["client.tax_id"]).toBe("V-1");
    expect(buildVariableContext(org, draftOf(minimal()))["client.tax_id"]).toBe("");
  });
});

describe("defaults print exactly as before for every built-in design", () => {
  for (const def of DESIGN_DEFS) {
    it(`${def.id}: no client tax number, no new setting -> unchanged; with a number the only difference is its line`, () => {
      const schema = def.build();
      const baseline = print(schema);
      // The same design with every new setting spelled out as its default prints identically.
      const explicit = structuredClone(schema);
      for (const block of blocksOf(explicit, "party_card")) block.showTaxId = true;
      for (const block of blocksOf(explicit, "waterfall_totals")) {
        block.taxDisplay = "single";
        block.showAmountInWords = false;
      }
      expect(print(explicit).blocks).toEqual(baseline.blocks);
      // And the switch off prints what a document with a number prints when the number is not shown.
      const hidden = structuredClone(schema);
      for (const block of blocksOf(hidden, "party_card")) block.showTaxId = false;
      expect(print(hidden, { taxId: "ZZ-9" }).blocks).toEqual(baseline.blocks);
      // The number adds a line to a client card and changes nothing else.
      const withNumber = print(schema, { taxId: "ZZ-9" }).blocks;
      const hasClientCard = blocksOf(schema, "party_card").some((b) => b.partyType === "client");
      const printedLines = texts(withNumber).filter((t) => t.includes("ZZ-9"));
      expect(printedLines.length).toBe(hasClientCard ? blocksOf(schema, "party_card").filter((b) => b.partyType === "client").length : 0);
      expect(withNumber.length).toBe(baseline.blocks.length);
    });
  }
});

describe("amount in words", () => {
  const total = (out: ReturnType<typeof print>) =>
    moneyLines(out.blocks).find((l) => l.label === "Total")!.minor;

  it("prints under the totals when the toggle is on, from the document total in minor units", () => {
    const out = print(minimal({}, { showAmountInWords: true }), { unitPrice: 1190.48 });
    const t = total(out);
    expect(t).toBe(125_000); // 1,190.48 + 5% (59.52) = 1,250.00
    const words = texts(out.blocks).find((l) => l.startsWith("Amount in words: "));
    expect(words).toBe(`Amount in words: ${amountInWords(t, "AED")}`);
    expect(words).toBe("Amount in words: UAE Dirhams One Thousand Two Hundred and Fifty Only");
  });

  it("is the line right after the totals block's last money line", () => {
    const out = flat(print(minimal({}, { showAmountInWords: true })).blocks);
    const at = out.findIndex((b) => b.type === "money" && b.label === "Total");
    expect(at).toBeGreaterThan(0);
    expect(out[at + 1]).toMatchObject({ type: "text" });
    expect((out[at + 1] as { text: string }).text.startsWith("Amount in words: ")).toBe(true);
  });

  it("is off unless the toggle is exactly on", () => {
    for (const flag of [undefined, false]) {
      const out = print(minimal({}, flag === undefined ? {} : { showAmountInWords: flag }));
      expect(texts(out.blocks).some((l) => l.startsWith("Amount in words"))).toBe(false);
    }
  });

  it("follows the saved server total, which wins over the draft's math", () => {
    const out = print(minimal({}, { showAmountInWords: true }), undefined, { total_minor: 123_400 });
    expect(texts(out.blocks)).toContain(
      "Amount in words: UAE Dirhams One Thousand Two Hundred and Thirty Four Only",
    );
  });

  it("prints nothing for a total that is not positive", () => {
    for (const total_minor of [0, -500]) {
      const out = print(minimal({}, { showAmountInWords: true }), undefined, { total_minor });
      expect(texts(out.blocks).some((l) => l.startsWith("Amount in words"))).toBe(false);
    }
  });

  it("uses the document currency's names and exponent, and the Indian grouping for INR", () => {
    const kwd = print(minimal({}, { showAmountInWords: true }), { currency: "KWD", unitPrice: 1 });
    expect(texts(kwd.blocks).find((l) => l.startsWith("Amount in words"))).toBe(
      "Amount in words: Kuwaiti Dinars One and Fifty Fils Only",
    );
    const inr = print(minimal({}, { showAmountInWords: true }), { currency: "INR", unitPrice: 100_000 });
    expect(texts(inr.blocks).find((l) => l.startsWith("Amount in words"))).toContain("Indian Rupees One Lakh Five Thousand Only");
  });

  it("takes its label from the document's label language", () => {
    const schema = minimal({}, { showAmountInWords: true });
    schema.pageConfig.labelLanguage = "ar";
    const line = texts(print(schema).blocks).find((l) => l.includes("UAE Dirhams"));
    expect(line?.startsWith(`${fixedText("ar", "amount_in_words")}: `)).toBe(true);
  });
});

describe("tax display: CGST and SGST", () => {
  const taxOnly = (out: ReturnType<typeof print>) => moneyLines(out.blocks).filter((l) => /VAT|CGST|SGST/.test(l.label));

  it("single (and the default) prints the one tax line as before", () => {
    const single = print(minimal({}, { taxDisplay: "single" }));
    expect(taxOnly(single)).toEqual([{ label: "VAT (5%)", minor: 25 }]);
    expect(print(minimal()).blocks).toEqual(single.blocks);
  });

  it("splits into two lines at half the rate each that add up to the document's tax", () => {
    // 5.00 + 5% = 0.25 tax = 25 minor: an odd amount, CGST takes the ceiling half (13) and SGST the rest (12).
    const out = print(minimal({}, { taxDisplay: "cgst_sgst" }));
    expect(taxOnly(out)).toEqual([
      { label: "CGST (2.5%)", minor: 13 },
      { label: "SGST (2.5%)", minor: 12 },
    ]);
    const single = print(minimal());
    // Nothing else moves: same subtotal and total, tax replaced by its two halves.
    expect(moneyLines(out.blocks).filter((l) => !/CGST|SGST/.test(l.label))).toEqual(
      moneyLines(single.blocks).filter((l) => !/VAT/.test(l.label)),
    );
  });

  it("matches the retail receipt's split and always sums exactly, whatever the amount and rate", () => {
    for (const unitPrice of [1, 3.33, 5, 19.99, 100, 1234.56, 99999.99]) {
      for (const taxPercent of [5, 7.5, 12, 18, 28]) {
        const single = print(minimal(), { unitPrice, taxPercent });
        const split = print(minimal({}, { taxDisplay: "cgst_sgst" }), { unitPrice, taxPercent });
        const tax = moneyLines(single.blocks).find((l) => l.label.startsWith("VAT"))!.minor;
        const [cgst, sgst] = taxOnly(split);
        expect(cgst!.minor + sgst!.minor).toBe(tax);
        expect(cgst!.minor).toBe(splitGstTax(tax, false).cgstMinor);
        expect(sgst!.minor).toBe(splitGstTax(tax, false).sgstMinor);
        expect(cgst!.minor - sgst!.minor).toBeLessThanOrEqual(1);
        expect(cgst!.label).toBe(`CGST (${taxPercent / 2}%)`);
        expect(sgst!.label).toBe(`SGST (${taxPercent / 2}%)`);
      }
    }
  });

  it("splits the saved tax, never a recomputed one, and leaves the total as saved", () => {
    const out = print(minimal({}, { taxDisplay: "cgst_sgst" }), undefined, { tax_amount_minor: 101, total_minor: 777 });
    expect(taxOnly(out)).toEqual([
      { label: "CGST (2.5%)", minor: 51 },
      { label: "SGST (2.5%)", minor: 50 },
    ]);
    expect(moneyLines(out.blocks).find((l) => l.label === "Total")!.minor).toBe(777);
  });

  it("prints no tax line at all for a document with no tax rate, as before", () => {
    const out = print(minimal({}, { taxDisplay: "cgst_sgst" }), { taxPercent: 0 });
    expect(taxOnly(out)).toEqual([]);
  });
});
