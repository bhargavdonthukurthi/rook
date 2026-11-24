import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { chooseOption } from "../../../test/select";
import { BlockInspector, findBlock } from "./block-inspector";
import {
  createDefaultTemplateSchema,
  DEFAULT_BANK_INTRO,
  type DynamicTableBlock,
  type PageChrome,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

/** The controls that write the classic (Flutter look) options: when they show, and the one key each writes. */

beforeAll(stubProseMirrorDom);

function schemaWith(chrome: PageChrome | undefined, ...blocks: TemplateBlock[]): TemplateLayoutSchema {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    pageConfig: { ...base.pageConfig, ...(chrome ? { chrome } : {}) },
    rows: blocks.map((block, i) => ({
      id: `r${i}`,
      visible: true,
      columns: [{ id: `c${i}`, widthPct: 100, block }],
    })),
  };
}

function Harness({ initial, selected }: { initial: TemplateLayoutSchema; selected: string }) {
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

const title: TemplateBlock = { type: "document_title", id: "t", title: "QUOTATION" };
const header: TemplateBlock = { type: "company_header", id: "h" };
const table: DynamicTableBlock = {
  type: "dynamic_table",
  id: "tb",
  density: "standard",
  gridStyle: "bordered",
  headerStyle: "solid",
  columns: [{ id: "c", label: "Item", key: "description", widthPct: 100, align: "left", visible: true }],
};
const totals: TemplateBlock = {
  type: "waterfall_totals",
  id: "w",
  items: [{ id: "i", label: "Total", kind: "grand_total", visible: true }],
};

describe("title controls", () => {
  it("offers the date format on every page and writes dateFormat only", async () => {
    const user = userEvent.setup();
    render(<Harness selected="t" initial={schemaWith(undefined, title)} />);
    const format = screen.getByRole("combobox", { name: "Date format" });
    await chooseOption(user, format, "November 24, 2026");
    expect(findBlock(current(), "t")).toEqual({ ...title, dateFormat: "long" });
    await chooseOption(user, screen.getByRole("combobox", { name: "Date format" }), "2026-11-24");
    expect(findBlock(current(), "t")).toMatchObject({ dateFormat: "iso" });
  });

  it("hides the title layout and underline on the standard page, and shows them on the classic page", () => {
    const standard = render(<Harness selected="t" initial={schemaWith(undefined, title)} />);
    expect(screen.queryByRole("combobox", { name: "Title layout" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Underline" })).toBeNull();
    standard.unmount();
    const explicit = render(<Harness selected="t" initial={schemaWith("standard", title)} />);
    expect(screen.queryByRole("combobox", { name: "Title layout" })).toBeNull();
    explicit.unmount();
    render(<Harness selected="t" initial={schemaWith("classic", title)} />);
    expect(screen.getByRole("combobox", { name: "Title layout" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Underline" })).toBeInTheDocument();
  });

  it("writes layoutStyle and underline on the classic page, with the three-part layout underlined by default", async () => {
    const user = userEvent.setup();
    render(<Harness selected="t" initial={schemaWith("classic", title)} />);
    expect(screen.getByRole("checkbox", { name: "Underline" })).not.toBeChecked();
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Title layout" }),
      "Reference left, title centred, date right",
    );
    expect(findBlock(current(), "t")).toEqual({ ...title, layoutStyle: "center_title_ref_left_date_right" });
    expect(screen.getByRole("checkbox", { name: "Underline" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Underline" }));
    expect(findBlock(current(), "t")).toMatchObject({
      layoutStyle: "center_title_ref_left_date_right",
      underline: false,
    });
    expect(screen.getByRole("checkbox", { name: "Underline" })).not.toBeChecked();
  });

  it("names every new control and hints what it does", () => {
    render(<Harness selected="t" initial={schemaWith("classic", title)} />);
    for (const name of ["Date format", "Title layout"]) {
      const control = screen.getByRole("combobox", { name });
      expect(control).toHaveAccessibleName(name);
    }
    expect(screen.getByText(/Where the title, reference and date sit/)).toBeInTheDocument();
  });
});

describe("company header control", () => {
  it("offers the header look on the classic page only and writes settings.headerStyle", async () => {
    const user = userEvent.setup();
    const standard = render(<Harness selected="h" initial={schemaWith(undefined, header)} />);
    expect(screen.queryByRole("combobox", { name: "Header look" })).toBeNull();
    standard.unmount();
    render(<Harness selected="h" initial={schemaWith("classic", header)} />);
    const look = screen.getByRole("combobox", { name: "Header look" });
    expect(look).toHaveValue("Classic (logo and name with a rule)");
    await chooseOption(user, look, "Standard (stacked)");
    expect(findBlock(current(), "h")).toEqual({ ...header, settings: { headerStyle: "standard" } });
  });
});

describe("table controls", () => {
  it("offers the Black and Plain headings and the Classic grid", async () => {
    const user = userEvent.setup();
    render(<Harness selected="tb" initial={schemaWith(undefined, table)} />);
    await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "Black");
    expect(findBlock(current(), "tb")).toMatchObject({ headerStyle: "black" });
    expect(screen.getByText("Filled with black, white bold headings.")).toBeInTheDocument();
    await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "Plain");
    expect(findBlock(current(), "tb")).toMatchObject({ headerStyle: "plain" });
    await chooseOption(user, screen.getByRole("combobox", { name: "Grid style" }), "Classic (black grid)");
    expect(findBlock(current(), "tb")).toMatchObject({ gridStyle: "classic" });
  });

  it("writes bannerRows, shows the banner shade only while they are on, and writes bannerFill and showSubtotals", async () => {
    const user = userEvent.setup();
    render(<Harness selected="tb" initial={schemaWith(undefined, table)} />);
    expect(screen.queryByRole("combobox", { name: "Banner shade" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Bold banner rows" }));
    expect(findBlock(current(), "tb")).toMatchObject({ bannerRows: true });
    const shade = screen.getByRole("combobox", { name: "Banner shade" });
    expect(shade).toHaveValue("Light");
    await chooseOption(user, shade, "Medium");
    expect(findBlock(current(), "tb")).toMatchObject({ bannerRows: true, bannerFill: "grey200" });
    await user.click(screen.getByRole("checkbox", { name: "Subtotal after each table" }));
    expect(findBlock(current(), "tb")).toMatchObject({ showSubtotals: true });
    await user.click(screen.getByRole("checkbox", { name: "Bold banner rows" }));
    expect(findBlock(current(), "tb")).toMatchObject({ bannerRows: false });
    expect(screen.queryByRole("combobox", { name: "Banner shade" })).toBeNull();
  });
});

describe("totals control", () => {
  it("offers Ruled (classic), writing totalsStyle, and leaving it clears totalsStyle", async () => {
    const user = userEvent.setup();
    render(<Harness selected="w" initial={schemaWith(undefined, totals)} />);
    expect(screen.getByRole("combobox", { name: "Totals style" })).toHaveValue("Boxed");
    await chooseOption(user, screen.getByRole("combobox", { name: "Totals style" }), "Ruled (classic)");
    expect(findBlock(current(), "w")).toMatchObject({ totalsStyle: "ruled" });
    expect(screen.getByRole("combobox", { name: "Totals style" })).toHaveValue("Ruled (classic)");
    await chooseOption(user, screen.getByRole("combobox", { name: "Totals style" }), "Clean ruled");
    const block = findBlock(current(), "w") as { layoutStyle?: string; totalsStyle?: string };
    expect(block.layoutStyle).toBe("clean_ruled");
    expect(block.totalsStyle).toBeUndefined();
  });
});

describe("bank, notes and terms controls", () => {
  const bank: TemplateBlock = {
    type: "bank_details",
    id: "b",
    accountName: "",
    accountNumber: "",
    iban: "",
    bankName: "",
  };

  it("writes the bank style, and shows the sentence field only for the framed box", async () => {
    const user = userEvent.setup();
    render(<Harness selected="b" initial={schemaWith(undefined, bank)} />);
    expect(screen.queryByRole("textbox", { name: "Sentence above the details" })).toBeNull();
    await chooseOption(user, screen.getByRole("combobox", { name: "Bank details style" }), "Framed box");
    expect(findBlock(current(), "b")).toEqual({ ...bank, style: "box" });
    const intro = screen.getByRole("textbox", { name: "Sentence above the details" });
    expect(intro).toHaveValue(DEFAULT_BANK_INTRO);
    await user.clear(intro);
    await user.type(intro, "Pay to:");
    expect(findBlock(current(), "b")).toMatchObject({ style: "box", intro: "Pay to:" });
  });

  it("writes listStyle on payment terms and on a notes or terms text section only", async () => {
    const user = userEvent.setup();
    const terms = render(
      <Harness
        selected="pt"
        initial={schemaWith(undefined, { type: "payment_terms", id: "pt", terms: ["Net 30"] })}
      />,
    );
    await chooseOption(user, screen.getByRole("combobox", { name: "List style" }), "Bullets");
    expect(findBlock(current(), "pt")).toMatchObject({ listStyle: "bullets" });
    terms.unmount();
    const notes = render(
      <Harness
        selected="rich_text_notes"
        initial={schemaWith(undefined, {
          type: "rich_text_section",
          id: "rich_text_notes",
          title: "Notes:",
          contentHtml: "",
        })}
      />,
    );
    await chooseOption(user, screen.getByRole("combobox", { name: "List style" }), "Bullets");
    expect(findBlock(current(), "rich_text_notes")).toMatchObject({ listStyle: "bullets" });
    notes.unmount();
    render(
      <Harness
        selected="rich_text_scope"
        initial={schemaWith(undefined, {
          type: "rich_text_section",
          id: "rich_text_scope",
          title: "Overview",
          contentHtml: "<p>x</p>",
        })}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "List style" })).toBeNull();
  });
});
