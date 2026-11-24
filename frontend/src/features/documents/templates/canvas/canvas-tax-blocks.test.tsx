import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Organization } from "../../../../api/contracts";
import { splitGstTax } from "../../../../domain/discount-math";
import { exponentForCurrency, formatMoney, toMinor } from "../../../../domain/money";
import { amountInWords } from "../amount-in-words";
import { calculateWaterfallTotals } from "../formula-engine";
import { newBlock } from "../layout-ops";
import {
  createDefaultTemplateSchema,
  type PartyCardBlock,
  type TemplateBlock,
  type WaterfallTotalsBlock,
} from "../types/template-schema";
import { AtomicBlockRenderer, type BlockRenderContext } from "./atomic-blocks";

const brand = createDefaultTemplateSchema("quote").brandConfig;
const ctx = (
  overrides: Partial<BlockRenderContext> = {},
  organization?: Partial<Organization>,
): BlockRenderContext => ({
  brand,
  organization: organization as Organization | undefined,
  ...overrides,
});
const show = (block: TemplateBlock, context: BlockRenderContext = ctx()) =>
  render(<AtomicBlockRenderer block={block} context={context} />);
const text = (container: HTMLElement) => container.textContent ?? "";

describe("party card tax number", () => {
  const party = (extra: Partial<PartyCardBlock>): PartyCardBlock => ({
    ...(newBlock("party_card") as PartyCardBlock),
    id: "p",
    ...extra,
  });

  it("a client card shows the client's tax number with the design's tax label, and no invented TRN", () => {
    const { container } = show(party({ partyType: "client" }));
    const badge = container.querySelector(".doc-trn-badge");
    expect(badge?.textContent).toBe("Tax no.: 100000000000003");
    expect(text(container)).not.toContain("100482910300003");
  });

  it("uses the design's own tax label, with or without its colon", () => {
    expect(
      show(party({ partyType: "client" }), ctx({ brand: { ...brand, trnLabel: "GSTIN:" } })).container.querySelector(
        ".doc-trn-badge",
      )?.textContent,
    ).toBe("GSTIN: 100000000000003");
    expect(
      show(party({ partyType: "client" }), ctx({ brand: { ...brand, trnLabel: "VAT No" } })).container.querySelector(
        ".doc-trn-badge",
      )?.textContent,
    ).toBe("VAT No: 100000000000003");
    expect(
      show(party({ partyType: "client" }), ctx({ brand: { ...brand, trnLabel: "" } })).container.querySelector(
        ".doc-trn-badge",
      )?.textContent,
    ).toBe("Tax number: 100000000000003");
  });

  it("is off when showTaxId is false, whatever showTrn says", () => {
    const { container } = show(party({ partyType: "client", showTaxId: false, showTrn: true }));
    expect(container.querySelector(".doc-trn-badge")).toBeNull();
  });

  it("is on when showTaxId is left unset, and showTrn does not turn a client number off", () => {
    expect(show(party({ partyType: "client", showTrn: false })).container.querySelector(".doc-trn-badge")).not.toBeNull();
  });

  const org = { name: "Acme Trading LLC", tax_id: "100482910300003", address: "Dubai", email: "a@acme.test" };

  it("other party types are the organization's own card: its name and tax number, never a sample client", () => {
    for (const partyType of ["contractor", "vendor", "custom"] as const) {
      const { container, unmount } = show(party({ partyType, showTrn: true }), ctx({}, org));
      expect(container.querySelector(".party-card-name")?.textContent).toBe("Acme Trading LLC");
      expect(container.querySelector(".doc-trn-badge")?.textContent).toBe("Tax no.: 100482910300003");
      expect(text(container)).not.toContain("Sample Client");
      expect(text(container)).not.toContain("100000000000003");
      unmount();
    }
  });

  it("an organization card uses the design's tax label and honours showTrn and a missing number", () => {
    const labelled = ctx({ brand: { ...brand, trnLabel: "TRN:" } }, org);
    expect(show(party({ partyType: "vendor" }), labelled).container.querySelector(".doc-trn-badge")?.textContent).toBe(
      "TRN: 100482910300003",
    );
    expect(show(party({ partyType: "vendor", showTrn: false }), labelled).container.querySelector(".doc-trn-badge")).toBeNull();
    expect(
      show(party({ partyType: "vendor" }), ctx({}, { name: "No Tax Co" })).container.querySelector(".doc-trn-badge"),
    ).toBeNull();
  });

  it("a custom name prints alone, as in the PDF, and the client card is unchanged", () => {
    const { container } = show(party({ partyType: "custom", customPartyName: "Head Office" }), ctx({}, org));
    expect(container.querySelector(".party-card-name")?.textContent).toBe("Head Office");
    expect(container.querySelector(".doc-trn-badge")).toBeNull();
    expect(text(container)).not.toContain("Dubai");
    expect(show(party({ partyType: "client" }), ctx({}, org)).container.querySelector(".party-card-name")?.textContent).toBe(
      "Sample Client",
    );
  });
});

describe("waterfall totals", () => {
  const waterfall = (extra: Partial<WaterfallTotalsBlock> = {}): WaterfallTotalsBlock => ({
    ...(newBlock("waterfall_totals") as WaterfallTotalsBlock),
    id: "w",
    items: [
      { id: "w1", kind: "subtotal", label: "Subtotal", visible: true },
      { id: "w2", kind: "tax", label: "VAT (5%)", visible: true },
      { id: "w3", kind: "grand_total", label: "Total", visible: true },
    ],
    ...extra,
  });
  // Tax, discount and balance lines make the canvas show its invoice sample.
  const quoteSample = calculateWaterfallTotals({
    subtotal: 713,
    discountPercent: 5,
    taxPercent: 5,
    shippingCharges: 78,
    adjustment: 78,
    roundOff: 78,
    retentionPercent: 5,
  });

  it("shows no amount in words unless it is exactly true", () => {
    for (const showAmountInWords of [undefined, false])
      expect(show(waterfall({ showAmountInWords })).container.querySelector(".waterfall-amount-words")).toBeNull();
    const { container } = show(waterfall({ showAmountInWords: true }));
    expect(container.querySelector(".waterfall-amount-words")).not.toBeNull();
  });

  it("spells the sample total with the PDF's own words module", () => {
    const { container } = show(waterfall({ showAmountInWords: true, currency: "AED" }));
    const words = amountInWords(Math.round(quoteSample.grandTotal * 100), "AED");
    expect(words).toBe("UAE Dirhams Eight Hundred and Ninety Seven and Ninety Six Fils Only");
    expect(container.querySelector(".waterfall-amount-words")?.textContent).toBe(`Amount in words: ${words}`);
  });

  it("uses the currency's own decimal places", () => {
    const { container } = show(waterfall({ showAmountInWords: true, currency: "KWD" }));
    expect(container.querySelector(".waterfall-amount-words")?.textContent).toBe(
      `Amount in words: ${amountInWords(897_960, "KWD")}`,
    );
  });

  it("prints the tax as one line by default", () => {
    const { container } = show(waterfall());
    expect(text(container)).not.toContain("CGST");
    expect(text(container)).not.toContain("SGST");
  });

  it("cgst_sgst shows two lines at half the rate, split like the PDF, and no single tax line", () => {
    const base = waterfall();
    const block = waterfall({ taxDisplay: "cgst_sgst" });
    const single = show(base).container;
    const taxLabel = base.items.find((item) => item.kind === "tax" || item.kind === "vat")!.label;
    expect(text(single)).toContain(taxLabel);
    const { container } = show(block);
    const rows = [...container.querySelectorAll(".waterfall-item-row")].map((row) => [
      row.querySelector(".waterfall-item-label")?.textContent,
      row.querySelector(".waterfall-item-value")?.textContent,
    ]);
    const split = splitGstTax(Math.round(quoteSample.taxAmount * 100), false);
    // The sample tax is 33.87: CGST takes the larger half.
    expect(split).toMatchObject({ cgstMinor: 1694, sgstMinor: 1693 });
    expect(rows).toContainEqual(["CGST (2.5%)", "AED 16.94"]);
    expect(rows).toContainEqual(["SGST (2.5%)", "AED 16.93"]);
    expect(text(container)).not.toContain(taxLabel);
    // The two halves add up to the tax line.
    expect(split.cgstMinor + split.sgstMinor).toBe(Math.round(quoteSample.taxAmount * 100));
  });

  it("an odd amount of tax gives CGST the larger half, as the PDF does", () => {
    // AED 0.25 of tax splits 13 / 12 minor units.
    const split = splitGstTax(25, false);
    expect(split).toMatchObject({ cgstMinor: 13, sgstMinor: 12 });
    const block = waterfall({
      taxDisplay: "cgst_sgst",
      items: waterfall().items.map((item) =>
        item.kind === "tax" || item.kind === "vat" ? { ...item, customValue: 0.25 } : item,
      ),
    });
    const values = [...show(block).container.querySelectorAll(".waterfall-item-row")]
      .filter((row) => /^[CS]GST/.test(row.querySelector(".waterfall-item-label")?.textContent ?? ""))
      .map((row) => row.querySelector(".waterfall-item-value")?.textContent);
    expect(values).toEqual(["AED 0.13", "AED 0.12"]);
  });
});

describe("waterfall totals number format", () => {
  const waterfall = (currency: string, items: WaterfallTotalsBlock["items"]): WaterfallTotalsBlock => ({
    ...(newBlock("waterfall_totals") as WaterfallTotalsBlock),
    id: "w",
    currency,
    items,
  });
  const lines = (block: WaterfallTotalsBlock) =>
    [...show(block).container.querySelectorAll(".waterfall-item-row")].map(
      (row) => row.querySelector(".waterfall-item-value")?.textContent,
    );
  const custom = (kind: "subtotal" | "discount", customValue: number) => ({
    id: kind,
    kind,
    label: kind,
    visible: true,
    customValue,
  });

  it.each(["AED", "KWD", "JPY", "USD"])("%s: a total is spelled exactly as the PDF spells a money line", (currency) => {
    const exponent = exponentForCurrency(currency);
    const minor = toMinor(1234567.891, exponent);
    const pdf = formatMoney(minor, currency, "en-US").replaceAll(" ", " ");
    expect(lines(waterfall(currency, [custom("subtotal", 1234567.891)]))).toEqual([pdf]);
    const negative = formatMoney(-minor, currency, "en-US").replaceAll(" ", " ");
    expect(lines(waterfall(currency, [custom("discount", 1234567.891)]))).toEqual([negative]);
  });

  it("uses the currency's own decimals: KWD three, JPY none", () => {
    expect(lines(waterfall("KWD", [custom("subtotal", 12.5)]))).toEqual(["KWD 12.500"]);
    expect(lines(waterfall("JPY", [custom("subtotal", 1500)]))).toEqual(["¥1,500"]);
  });

  it("text that is not a currency keeps two decimals", () => {
    expect(lines(waterfall("not-a-currency", [custom("subtotal", 12.5)]))).toEqual(["not-a-currency 12.50"]);
  });
});
