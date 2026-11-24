import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  AtomicBlockRenderer,
  type BlockRenderContext,
} from "./atomic-blocks";
import { bankBoxRows } from "./labelled-blocks";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createDefaultTemplateSchema,
  type BankDetailsBlock,
  type PaymentTermsBlock,
  type RichTextSectionBlock,
  type TemplateBlock,
} from "../types/template-schema";

/** The canvas shows the bank box and the bulleted notes / terms when the design asks for them, and is unchanged otherwise. */
const brand = createDefaultTemplateSchema("quote").brandConfig;
const context: BlockRenderContext = { brand };
const show = (block: TemplateBlock) =>
  render(<AtomicBlockRenderer block={block} context={context} />);

const bank = (extra: Partial<BankDetailsBlock> = {}): BankDetailsBlock => ({
  type: "bank_details",
  id: "bank",
  accountName: "Alpha Contracting LLC",
  accountNumber: "0123456789",
  iban: "AE070331234567890123456",
  bankName: "Emirates NBD",
  ...extra,
});
const terms = (extra: Partial<PaymentTermsBlock> = {}): PaymentTermsBlock => ({
  type: "payment_terms",
  id: "terms",
  title: "Payment Terms:",
  terms: ["Net 30", "Late fee 2%"],
  ...extra,
});
const notes = (extra: Partial<RichTextSectionBlock> = {}): RichTextSectionBlock => ({
  type: "rich_text_section",
  id: "notes_1",
  title: "Notes:",
  contentHtml: "",
  ...extra,
});

describe("bank details on the canvas", () => {
  it("without a style keeps the card it always showed", () => {
    const { container } = show(bank());
    expect(container.querySelector(".doc-bank-card")).not.toBeNull();
    expect(container.querySelector(".doc-bank-box")).toBeNull();
    const plain = show(bank({ style: "plain" })).container;
    expect(plain.querySelector(".doc-bank-card")).not.toBeNull();
    expect(plain.querySelector(".doc-bank-box")).toBeNull();
  });

  it("`box` shows the intro sentence and a label : value row per field", () => {
    const { container } = show(bank({ style: "box" }));
    const box = container.querySelector(".doc-bank-box") as HTMLElement;
    expect(box).not.toBeNull();
    expect(box.dataset.bankStyle).toBe("box");
    expect(container.querySelector(".doc-bank-card")).toBeNull();
    expect(container.querySelector(".doc-bank-box-intro")!.textContent).toBe(
      "Kindly transfer the payment to the following bank account:",
    );
    const rows = [...container.querySelectorAll(".doc-bank-box-row")].map((row) => [
      row.querySelector(".doc-bank-box-label")!.textContent,
      row.querySelector(".doc-bank-box-colon")!.textContent,
      row.querySelector(".doc-bank-box-value")!.textContent,
    ]);
    expect(rows).toEqual([
      ["Account name", ":", "Alpha Contracting LLC"],
      ["Account number", ":", "0123456789"],
      ["IBAN", ":", "AE070331234567890123456"],
      ["Bank", ":", "Emirates NBD"],
    ]);
  });

  it("shows an edited intro, none for an empty one, an explicit title above the box, and skips empty fields", () => {
    show(bank({ style: "box", intro: "Pay by transfer:", title: "Our bank", branch: "Main", swiftCode: "" }));
    expect(screen.getByText("Pay by transfer:")).toBeInTheDocument();
    expect(screen.getByText("Our bank")).toBeInTheDocument();
    expect(screen.getByText("Branch")).toBeInTheDocument();
    expect(screen.queryByText("SWIFT")).toBeNull();
    const none = show(bank({ style: "box", intro: "" })).container;
    expect(none.querySelector(".doc-bank-box-intro")).toBeNull();
    expect(none.querySelector(".doc-bank-box-row")).not.toBeNull();
  });

  it("falls back to the document's bank text (split at the first colon) when the block holds no fields", () => {
    expect(
      bankBoxRows(
        bank({ accountName: "", accountNumber: "", iban: "", bankName: "" }),
        "Account name: Alpha\nIBAN: AE07: x\nPay Friday",
      ),
    ).toEqual([
      { label: "Account name", value: "Alpha" },
      { label: "IBAN", value: "AE07: x" },
      { value: "Pay Friday" },
    ]);
  });
});

describe("terms and notes on the canvas", () => {
  it("payment terms without a list style keep today's list", () => {
    const { container } = show(terms());
    expect(container.querySelector(".payment-terms-list")).not.toBeNull();
    expect(container.querySelector(".doc-bullet-list")).toBeNull();
  });

  it("`bullets` shows the heading and one bullet item per line", () => {
    const { container } = show(terms({ listStyle: "bullets", terms: ["Net 30", "Late fee\n2% a month", ""] }));
    expect(screen.getByText("Payment Terms:")).toBeInTheDocument();
    const list = container.querySelector(".doc-bullet-list") as HTMLElement;
    expect(list.dataset.listStyle).toBe("bullets");
    expect(container.querySelector(".payment-terms-list")).toBeNull();
    expect([...list.querySelectorAll("li.doc-bullet-item")].map((li) => li.textContent)).toEqual([
      "Net 30",
      "Late fee",
      "2% a month",
    ]);
  });

  it("an empty notes section shows the (sample) notes as bullets when it asks for them", () => {
    const { container } = show(notes({ listStyle: "bullets" }));
    expect(screen.getByText("Notes:")).toBeInTheDocument();
    expect(
      [...container.querySelectorAll(".doc-bullet-item")].map((li) => li.textContent),
    ).toEqual(["Sample note for the customer."]);
    expect(screen.queryByText("No content specified.")).toBeNull();
  });

  it("without the style, or with written content, the section shows as it always did", () => {
    expect(show(notes()).container.querySelector(".doc-bullet-list")).toBeNull();
    expect(screen.getAllByText("No content specified.").length).toBeGreaterThan(0);
    const written = show(notes({ listStyle: "bullets", contentHtml: "<p>Written by hand</p>" })).container;
    expect(written.querySelector(".doc-bullet-list")).toBeNull();
    expect(screen.getByText("Written by hand")).toBeInTheDocument();
  });

  it("a section that is neither notes nor terms ignores the list style", () => {
    const { container } = show(notes({ id: "intro", title: "Introduction", listStyle: "bullets" }));
    expect(container.querySelector(".doc-bullet-list")).toBeNull();
  });
});

describe("bullets are single, also inside a notes or terms section", () => {
  it("one marker per line: the list is the bullet list itself, with no second marker typed into the text", () => {
    const { container } = show(notes({ listStyle: "bullets", contentHtml: "" }));
    const list = container.querySelector("ul.doc-bullet-list") as HTMLElement;
    expect(list).not.toBeNull();
    // The sample note is one line: one item, and the marker comes from the item's own ::before, not from its text.
    const items = [...list.querySelectorAll("li")];
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).not.toMatch(/^\s*[•·*-]/);
  });

  it("a marker typed in front of a line is not shown twice", () => {
    const { container } = render(
      <AtomicBlockRenderer
        block={terms({ listStyle: "bullets", terms: ["• Net 30", "- Late fee 2%"] })}
        context={context}
      />,
    );
    expect([...container.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Net 30",
      "Late fee 2%",
    ]);
  });

  it("the style sheet beats the rich-text list style (a disc and an 18px indent) that lives in the same section", () => {
    // jsdom applies no style sheets, so the rule is read from the file: the bullet list must be reset by a selector that
    // is at least as specific as `.rich-text-container ul`, or the section's disc shows beside the item's own bullet.
    const labelledCss = readFileSync(
      join(process.cwd(), "src/features/documents/templates/canvas/labelled-blocks.css"),
      "utf8",
    );
    expect(labelledCss).toContain(".rich-text-container ul.doc-bullet-list");
    expect(labelledCss).toContain(".payment-terms-container ul.doc-bullet-list");
    expect(labelledCss).toContain("list-style: none");
  });
});
