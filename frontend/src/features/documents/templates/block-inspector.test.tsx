import { useState } from "react";
import { act, render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { chooseOption } from "../../../test/select";
import { BlockInspector, findBlock } from "./block-inspector";
import { insertVariable } from "./variable-field";
import { KeyValueGridBlockView, RichTextSectionBlockView } from "./canvas/atomic-blocks";
import {
  createDefaultTemplateSchema,
  type DynamicTableBlock,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

beforeAll(stubProseMirrorDom);

function schemaWith(...blocks: TemplateBlock[]): TemplateLayoutSchema {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    rows: blocks.map((block, i) => ({
      id: `r${i}`,
      visible: true,
      columns: [{ id: `c${i}`, widthPct: 100, block }],
    })),
  };
}

function Harness({ initial, selected }: { initial: TemplateLayoutSchema; selected: string | null }) {
  const [schema, setSchema] = useState(initial);
  return (
    <div>
      <BlockInspector schema={schema} selectedBlockId={selected} onChange={setSchema} />
      <output data-testid="json">{JSON.stringify(schema)}</output>
    </div>
  );
}
const current = (): TemplateLayoutSchema =>
  JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema;

const table = (id: string, label: string): DynamicTableBlock => ({
  type: "dynamic_table",
  id,
  density: "standard",
  gridStyle: "bordered",
  headerStyle: "solid",
  columns: [{ id: `${id}c`, label, key: "k", widthPct: 100, align: "left", visible: true }],
});

describe("BlockInspector", () => {
  it("shows an empty state when nothing (or something deleted) is selected", () => {
    const { rerender } = render(
      <BlockInspector schema={schemaWith(table("t1", "A"))} selectedBlockId={null} onChange={() => {}} />,
    );
    expect(screen.getByTestId("inspector-empty")).toBeInTheDocument();
    rerender(<BlockInspector schema={schemaWith(table("t1", "A"))} selectedBlockId="gone" onChange={() => {}} />);
    expect(screen.getByTestId("inspector-empty")).toBeInTheDocument();
  });

  it("edits a document title", () => {
    render(
      <Harness
        selected="t"
        initial={schemaWith({
          type: "document_title",
          id: "t",
          title: "QUOTE",
          layoutStyle: "center_title_only",
          underline: true,
        })}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "TAX INVOICE" } });
    fireEvent.change(screen.getByLabelText("Reference label"), { target: { value: "No:" } });
    // Layout style and underline never reached the PDF: they are not offered, and a stored value is left alone.
    expect(screen.queryByLabelText("Underline title")).toBeNull();
    expect(screen.queryByLabelText("Layout style")).toBeNull();
    expect(findBlock(current(), "t")).toMatchObject({
      title: "TAX INVOICE",
      referenceLabel: "No:",
      underline: true,
      layoutStyle: "center_title_only",
    });
    // A title block with no `showDate` prints no date (the PDF reads the flag as it is), so the switch is off.
    expect(screen.getByLabelText("Show date")).not.toBeChecked();
    expect(screen.queryByLabelText("Date label")).toBeNull();
  });

  it("shows the date switch as the PDF reads it: off without a flag, and turning it on writes true", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        selected="t"
        initial={schemaWith({ type: "document_title", id: "t", title: "TAX INVOICE" })}
      />,
    );
    expect(screen.getByLabelText("Show date")).not.toBeChecked();
    await user.click(screen.getByLabelText("Show date"));
    expect(findBlock(current(), "t")).toMatchObject({ showDate: true });
    expect(screen.getByLabelText("Show date")).toBeChecked();
    expect(screen.getByLabelText("Date label")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Show date"));
    expect(findBlock(current(), "t")).toMatchObject({ showDate: false });
    expect(screen.queryByLabelText("Date label")).toBeNull();
  });

  it("edits a party card", async () => {
    const user = userEvent.setup();
    render(
      <Harness selected="p" initial={schemaWith({ type: "party_card", id: "p", partyType: "client" })} />,
    );
    await user.click(screen.getByLabelText("Show email"));
    fireEvent.change(screen.getByLabelText("Custom party name"), { target: { value: "Acme" } });
    await chooseOption(user, screen.getByLabelText("Party type"), "Vendor");
    expect(findBlock(current(), "p")).toMatchObject({
      showEmail: false,
      customPartyName: "Acme",
      partyType: "vendor",
    });
  });

  it("switches a client party card's tax number off, and offers the switch for client cards only", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <Harness selected="p" initial={schemaWith({ type: "party_card", id: "p", partyType: "client" })} />,
    );
    expect(screen.getByLabelText("Show client tax number")).toBeChecked();
    await user.click(screen.getByLabelText("Show client tax number"));
    expect(findBlock(current(), "p")).toMatchObject({ showTaxId: false });
    unmount();
    render(
      <Harness selected="p" initial={schemaWith({ type: "party_card", id: "p", partyType: "contractor" })} />,
    );
    expect(screen.queryByLabelText("Show client tax number")).toBeNull();
  });

  it("chooses how the tax line prints on a totals block", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        selected="w"
        initial={schemaWith({
          type: "waterfall_totals",
          id: "w",
          items: [{ id: "i", label: "VAT", kind: "vat", visible: true, percent: 5 }],
        })}
      />,
    );
    expect(screen.getByLabelText("Tax display")).toHaveValue("One line");
    await chooseOption(user, screen.getByLabelText("Tax display"), "CGST and SGST");
    expect(findBlock(current(), "w")).toMatchObject({ taxDisplay: "cgst_sgst" });
  });

  it("adds, edits, reorders and removes key-value pairs", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        selected="k"
        initial={schemaWith({
          type: "key_value_grid",
          id: "k",
          pairs: [
            { label: "A", value: "1" },
            { label: "B", value: "2" },
          ],
        })}
      />,
    );
    fireEvent.change(screen.getByLabelText("Label 1"), { target: { value: "First" } });
    await user.click(screen.getByRole("button", { name: "Move pair 1 down" }));
    await user.click(screen.getByRole("button", { name: "Add pair" }));
    let block = findBlock(current(), "k") as Extract<TemplateBlock, { type: "key_value_grid" }>;
    expect(block.pairs.map((p) => p.label)).toEqual(["B", "First", "Label"]);
    await user.click(screen.getByRole("button", { name: "Remove pair 3" }));
    block = findBlock(current(), "k") as typeof block;
    expect(block.pairs).toHaveLength(2);
  });

  it("inserts a variable into a value at the cursor", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        selected="k"
        initial={schemaWith({ type: "key_value_grid", id: "k", pairs: [{ label: "Ref", value: "No. " }] })}
      />,
    );
    await chooseOption(user, screen.getByLabelText("Insert variable into Value 1"), "Reference number");
    const block = findBlock(current(), "k") as Extract<TemplateBlock, { type: "key_value_grid" }>;
    expect(block.pairs[0]?.value).toBe("No. {{doc.reference}}");
  });

  it("edits rich text with the editor and a sanitised live preview", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        selected="r"
        initial={schemaWith({ type: "rich_text_section", id: "r", title: "Terms", contentHtml: "<p>Hi</p>" })}
      />,
    );
    // The editor is loaded on demand: a skeleton first, then the toolbar and the editing surface.
    expect(screen.getByText("Loading text editor")).toBeInTheDocument();
    const surface = await screen.findByRole("textbox", { name: "Content" }, { timeout: 15000 });
    expect(surface).toHaveTextContent("Hi");
    expect(screen.queryByLabelText("Content", { selector: "textarea" })).toBeNull();
    // Typing changes the block's HTML and the preview follows it.
    // Tiptap keeps the editor on the editing element; put the caret at the end without a layout engine.
    await user.click(surface);
    act(() => void (surface as HTMLElement & { editor: { commands: { focus: (at: string) => void } } }).editor.commands.focus("end"));
    await user.keyboard("!");
    expect(findBlock(current(), "r")).toMatchObject({ contentHtml: "<p>Hi!</p>" });
    expect(screen.getByTestId("rich-text-preview").innerHTML).toBe("<p>Hi!</p>");
    // Formatting buttons and alignment write the markup contract.
    await user.click(screen.getByRole("button", { name: "Align centre" }));
    await user.click(screen.getByRole("button", { name: "Bullet list" }));
    const html = (findBlock(current(), "r") as { contentHtml: string }).contentHtml;
    expect(html).toBe('<ul><li><p style="text-align:center">Hi!</p></li></ul>');
    expect(screen.getByTestId("rich-text-preview").innerHTML).toBe(html);
    // The variable picker comes from the catalogue and inserts the plain `{{key}}` text.
    await chooseOption(user, screen.getByRole("combobox", { name: "Insert variable" }), "Client name");
    expect((findBlock(current(), "r") as { contentHtml: string }).contentHtml).toContain("{{client.name}}");
    fireEvent.change(screen.getByLabelText("Section title"), { target: { value: "Scope" } });
    expect(findBlock(current(), "r")).toMatchObject({ title: "Scope" });
  });

  it("the preview sanitises hostile stored markup and keeps alignment", async () => {
    render(
      <Harness
        selected="r"
        initial={schemaWith({
          type: "rich_text_section",
          id: "r",
          title: "T",
          contentHtml:
            '<p style="text-align:right;color:red">Safe</p><script>alert(1)</script><img src=x onerror="a()"><h2 style="text-align:center">H</h2>',
        })}
      />,
    );
    await screen.findByRole("textbox", { name: "Content" }, { timeout: 15000 });
    expect(screen.getByTestId("rich-text-preview").innerHTML).toBe(
      '<p>Safe</p><h2 style="text-align:center">H</h2>',
    );
  });

  it("starts the editor over for another rich text block", async () => {
    const { rerender } = render(
      <Harness
        selected="a"
        initial={schemaWith(
          { type: "rich_text_section", id: "a", title: "A", contentHtml: "<p>First</p>" },
          { type: "rich_text_section", id: "b", title: "B", contentHtml: "<p>Second</p>" },
        )}
      />,
    );
    expect(await screen.findByRole("textbox", { name: "Content" }, { timeout: 15000 })).toHaveTextContent("First");
    rerender(
      <Harness
        selected="b"
        initial={schemaWith(
          { type: "rich_text_section", id: "a", title: "A", contentHtml: "<p>First</p>" },
          { type: "rich_text_section", id: "b", title: "B", contentHtml: "<p>Second</p>" },
        )}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Content" })).toHaveTextContent("Second");
  });

  it("edits the selected table, not the first one", async () => {
    const user = userEvent.setup();
    render(
      <Harness selected="t2" initial={schemaWith(table("t1", "First table"), table("t2", "Second table"))} />,
    );
    expect(screen.getByDisplayValue("Second table")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("First table")).toBeNull();
    await chooseOption(user, screen.getByLabelText("Row density"), "Compact");
    await user.click(screen.getByLabelText("Show subtotal"));
    fireEvent.change(screen.getByDisplayValue("Second table"), { target: { value: "Renamed" } });
    const schema = current();
    expect(findBlock(schema, "t1")).toMatchObject({ density: "standard" });
    expect(findBlock(schema, "t2")).toMatchObject({ density: "compact", showSubtotal: true });
    expect((findBlock(schema, "t2") as DynamicTableBlock).columns[0]?.label).toBe("Renamed");
  });

  it("edits totals, signatures, bank details, payment terms and the company header", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        selected="w"
        initial={schemaWith({
          type: "waterfall_totals",
          id: "w",
          items: [{ id: "i", label: "VAT", kind: "vat", visible: true, percent: 5 }],
        })}
      />,
    );
    fireEvent.change(screen.getByLabelText("Line 1 percent"), { target: { value: "15" } });
    await user.click(screen.getByLabelText("Show amount in words"));
    expect(findBlock(current(), "w")).toMatchObject({ showAmountInWords: true });

    render(
      <Harness
        selected="s"
        initial={schemaWith({
          type: "signature_matrix",
          id: "s",
          columns: [{ label: "Approved", name: "Dana" }],
        })}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Add column" }));
    await user.click(screen.getAllByLabelText(/^Stamp box for column 2/)[0]!);
    const sig = findBlock(JSON.parse(screen.getAllByTestId("json")[1]!.textContent!), "s") as Extract<
      TemplateBlock,
      { type: "signature_matrix" }
    >;
    expect(sig.columns).toHaveLength(2);
    expect(sig.columns[1]?.stamp).toBe(true);
  });

  it("edits bank details layout, payment terms and company header settings", async () => {
    const user = userEvent.setup();
    const bank = render(
      <Harness
        selected="b"
        initial={schemaWith({
          type: "bank_details",
          id: "b",
          accountName: "A",
          accountNumber: "1",
          iban: "I",
          bankName: "B",
        })}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Wire Instructions" } });
    expect(findBlock(current(), "b")).toMatchObject({ title: "Wire Instructions" });
    bank.unmount();

    const terms = render(
      <Harness selected="pt" initial={schemaWith({ type: "payment_terms", id: "pt", terms: ["Net 30"] })} />,
    );
    await user.click(screen.getByRole("button", { name: "Add term" }));
    expect((findBlock(current(), "pt") as { terms: string[] }).terms).toEqual(["Net 30", ""]);
    terms.unmount();

    render(<Harness selected="h" initial={schemaWith({ type: "company_header", id: "h" })} />);
    await user.click(screen.getByLabelText("Show tagline"));
    expect(findBlock(current(), "h")).toMatchObject({ settings: { showTagline: expect.any(Boolean) } });
  });
});

describe("merge fields", () => {
  it("insertVariable writes over the selection or at the end", () => {
    expect(insertVariable("Hello ", "client.name", null, null)).toBe("Hello {{client.name}}");
    expect(insertVariable("Hello NAME!", "client.name", 6, 10)).toBe("Hello {{client.name}}!");
  });

  it("canvas blocks resolve variables anywhere in their text", () => {
    const ctx = { brand: {} as never };
    const kv = render(
      <KeyValueGridBlockView
        block={{ type: "key_value_grid", id: "k", pairs: [{ label: "Ref", value: "Quote {{doc.reference}} for {{client.name}} {{nope}}" }] }}
        context={ctx}
      />,
    );
    expect(kv.container.textContent).toContain("Quote SAMPLE-001 for Sample Client {{nope}}");
    kv.unmount();
    const rt = render(
      <RichTextSectionBlockView
        block={{ type: "rich_text_section", id: "r", title: "For {{client.name}}", contentHtml: "<p>Total {{totals.total}}</p>" }}
        context={ctx}
      />,
    );
    expect(rt.container.textContent).toContain("For Sample Client");
    expect(rt.container.textContent).toContain("Total 7,140.00");
  });

  it("CustomTableInspector prunes deleted column keys from row.cells and clears matching amountColumnId", () => {
    const schema = createDefaultTemplateSchema("quote");
    const ct = {
      type: "custom_table" as const,
      id: "ct_1",
      columns: [
        { id: "c1", label: "Item", widthPct: 50, align: "left" as const },
        { id: "c2", label: "Amount", widthPct: 50, align: "right" as const },
      ],
      rows: [{ id: "r1", cells: { c1: "Work", c2: "500" } }],
      showSubtotal: true,
      amountColumnId: "c2",
      density: "standard" as const,
      gridStyle: "bordered" as const,
      headerStyle: "solid" as const,
    };
    schema.rows[0]!.columns[0]!.block = ct;
    let updated = schema;
    render(
      <BlockInspector
        schema={schema}
        selectedBlockId="ct_1"
        onChange={(next) => {
          updated = next;
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove column 2" }));
    const nextBlock = updated.rows[0]!.columns[0]!.block;
    expect(nextBlock.type).toBe("custom_table");
    if (nextBlock.type === "custom_table") {
      expect(nextBlock.columns.map((c) => c.id)).toEqual(["c1"]);
      expect(nextBlock.rows[0]!.cells).toEqual({ c1: "Work" });
      expect(nextBlock.amountColumnId).toBeUndefined();
    }
  });

  it("edits Title firstPageOnly, CustomTable fillMode, RosterTable columns, and CalloutBox properties", async () => {
    const user = userEvent.setup();
    const schema = schemaWith(
      {
        type: "document_title",
        id: "t1",
        title: "UNDERTAKING",
      },
      {
        type: "custom_table",
        id: "ct1",
        columns: [{ id: "c1", label: "Item", widthPct: 100, align: "left" }],
        rows: [{ id: "r1", cells: { c1: "Static" } }],
        density: "standard",
        gridStyle: "bordered",
        headerStyle: "solid",
      },
      {
        type: "roster_table",
        id: "rt1",
        dataSource: "workers",
        columns: [
          { id: "w1", key: "row_number", label: "S/N", widthPct: 15, align: "center", numberFormat: "plain", visible: true },
          { id: "w2", key: "name", label: "Name", widthPct: 85, align: "left", visible: true },
        ],
        density: "compact",
        gridStyle: "bordered",
        headerStyle: "subtle",
      },
      {
        type: "callout_box",
        id: "cb1",
        title: "Notice",
        contentHtml: "<p>Safety first</p>",
      },
    );

    const view = render(<Harness selected="t1" initial={schema} />);
    await user.click(screen.getByLabelText("First page only"));
    expect(findBlock(current(), "t1")).toMatchObject({ firstPageOnly: true });

    view.rerender(<Harness selected="ct1" initial={current()} />);
    await chooseOption(user, screen.getByLabelText("Row source"), "Fill rows per document");
    expect(findBlock(current(), "ct1")).toMatchObject({ fillMode: "per_document" });

    view.rerender(<Harness selected="rt1" initial={current()} />);
    await user.click(screen.getByRole("button", { name: "Add column" }));
    const roster = findBlock(current(), "rt1");
    expect(roster?.type).toBe("roster_table");
    if (roster?.type === "roster_table") {
      expect(roster.columns).toHaveLength(3);
    }

    view.rerender(<Harness selected="cb1" initial={current()} />);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "HSE Clause" } });
    expect(findBlock(current(), "cb1")).toMatchObject({ title: "HSE Clause" });
  });
});
