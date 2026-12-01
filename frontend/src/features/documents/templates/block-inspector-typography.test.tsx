/* eslint-disable local/feature-policy -- a document design carries user-chosen text colours (#RRGGBB) as data */
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { chooseOption } from "../../../test/select";
import { BlockInspector, findBlock } from "./block-inspector";
import { newBlock } from "./layout-ops";
import {
  TEXT_STYLE_PALETTE,
  createDefaultTemplateSchema,
  type TemplateBlock,
  type TemplateLayoutSchema,
  type TextStyle,
} from "./types/template-schema";

beforeAll(stubProseMirrorDom);

const ACCENT = "#0F172A";

function schemaWith(block: TemplateBlock): TemplateLayoutSchema {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    brandConfig: { ...base.brandConfig, accentColor: ACCENT },
    rows: [{ id: "r", visible: true, columns: [{ id: "c", widthPct: 100, block }] }],
  };
}
function Harness({ block }: { block: TemplateBlock }) {
  const [schema, setSchema] = useState(schemaWith(block));
  return (
    <div>
      <BlockInspector schema={schema} selectedBlockId={block.id} onChange={setSchema} />
      <output data-testid="json">{JSON.stringify(schema)}</output>
    </div>
  );
}
const current = (id: string) =>
  findBlock(JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema, id) as
    | Record<string, unknown>
    | undefined;
const styleOf = (id: string, key = "textStyle") => current(id)?.[key] as TextStyle | undefined;

const textBlock = (): TemplateBlock => ({ ...newBlock("text"), id: "t" });

describe("text style controls", () => {
  it.each([
    ["text", () => textBlock()],
    ["party_card", () => ({ type: "party_card", id: "t", partyType: "client" }) as TemplateBlock],
    ["key_value_grid", () => ({ ...newBlock("key_value_grid"), id: "t" })],
    ["waterfall_totals", () => ({ ...newBlock("waterfall_totals"), id: "t" })],
    ["signature_matrix", () => ({ ...newBlock("signature_matrix"), id: "t" })],
    ["bank_details", () => ({ ...newBlock("bank_details"), id: "t" })],
    ["payment_terms", () => ({ ...newBlock("payment_terms"), id: "t" })],
    ["document_title", () => ({ ...newBlock("document_title"), id: "t" })],
  ] as [string, () => TemplateBlock][])("%s offers every control, in one group", (_kind, make) => {
    render(<Harness block={make()} />);
    expect(screen.getByRole("group", { name: "Text style" })).toBeInTheDocument();
    for (const name of [
      "Font",
      "Size (pt)",
      "Text colour",
      "Hex colour",
      "Line height",
      "Space before (pt)",
      "Space after (pt)",
      "Letter spacing (pt)",
      "Uppercase",
    ])
      expect(screen.getByLabelText(name)).toBeInTheDocument();
    for (const name of [
      "Bold text",
      "Italic text",
      "Underline text",
      "Align left",
      "Align centre",
      "Align right",
      "Justify",
      "Reset to default",
    ])
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Text emphasis" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Text alignment" })).toBeInTheDocument();
  });

  it("a rich text section has a heading style and a body style with their own names", () => {
    render(<Harness block={{ ...newBlock("rich_text_section"), id: "t" }} />);
    expect(screen.getByRole("group", { name: "Text style (heading)" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Text style (body)" })).toBeInTheDocument();
    expect(screen.getByLabelText("Font (heading)")).toBeInTheDocument();
    expect(screen.getByLabelText("Font (body)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bold text (heading)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Bold text (body)" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("a table has a header style and a cells style", () => {
    render(<Harness block={{ ...newBlock("dynamic_table"), id: "t" }} />);
    expect(screen.getByRole("group", { name: "Text style (header)" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Text style (cells)" })).toBeInTheDocument();
  });

  it("a picture, a divider, a spacer and the company header have no text style", () => {
    for (const type of ["image", "divider", "spacer", "page_break", "company_header"] as const) {
      const { unmount } = render(<Harness block={{ ...newBlock(type), id: "t" }} />);
      expect(screen.queryByText("Text style")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reset to default" })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("each control writes only its own key", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    expect(styleOf("t")).toBeUndefined();

    await chooseOption(user, screen.getByLabelText("Font"), "Times (serif)");
    expect(styleOf("t")).toEqual({ fontFamily: "times" });

    fireEvent.change(screen.getByLabelText("Size (pt)"), { target: { value: "14" } });
    expect(styleOf("t")).toEqual({ fontFamily: "times", fontSize: 14 });

    await user.click(screen.getByRole("button", { name: "Italic text" }));
    await user.click(screen.getByRole("button", { name: "Underline text" }));
    expect(styleOf("t")).toEqual({ fontFamily: "times", fontSize: 14, italic: true, underline: true });
    expect(screen.getByRole("button", { name: "Italic text" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Align right" }));
    expect(styleOf("t")?.align).toBe("right");
    expect(screen.getByRole("button", { name: "Align right" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Align left" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Justify" }));
    expect(styleOf("t")?.align).toBe("justify");

    await chooseOption(user, screen.getByLabelText("Line height"), "1.5");
    expect(styleOf("t")?.lineHeight).toBe(1.5);

    fireEvent.change(screen.getByLabelText("Space before (pt)"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText("Space after (pt)"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Letter spacing (pt)"), { target: { value: "0.5" } });
    await user.click(screen.getByLabelText("Uppercase"));
    expect(styleOf("t")).toEqual({
      fontFamily: "times",
      fontSize: 14,
      italic: true,
      underline: true,
      align: "justify",
      lineHeight: 1.5,
      spaceBeforePt: 6,
      spaceAfterPt: 20,
      letterSpacingPt: 0.5,
      uppercase: true,
    });
    // The block's own fields are untouched.
    expect(current("t")).not.toHaveProperty("bold", true);
    expect(current("t")).toMatchObject({ type: "text" });
  });

  it("bold works against the block's default: a heading is bold until told otherwise", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("rich_text_section"), id: "t" }} />);
    const heading = screen.getByRole("button", { name: "Bold text (heading)" });
    expect(heading).toHaveAttribute("aria-pressed", "true");
    await user.click(heading);
    expect(styleOf("t", "headingStyle")).toEqual({ bold: false });
    expect(heading).toHaveAttribute("aria-pressed", "false");
    await user.click(heading);
    expect(styleOf("t", "headingStyle")).toBeUndefined();
    const body = screen.getByRole("button", { name: "Bold text (body)" });
    await user.click(body);
    expect(styleOf("t", "bodyStyle")).toEqual({ bold: true });
    expect(styleOf("t", "headingStyle")).toBeUndefined();
  });

  it("clearing a number removes its key, and pressing a pressed button again clears it", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    fireEvent.change(screen.getByLabelText("Size (pt)"), { target: { value: "14" } });
    await user.click(screen.getByRole("button", { name: "Align centre" }));
    fireEvent.change(screen.getByLabelText("Size (pt)"), { target: { value: "" } });
    expect(styleOf("t")).toEqual({ align: "center" });
    await user.click(screen.getByRole("button", { name: "Align centre" }));
    expect(styleOf("t")).toBeUndefined();
    expect(current("t")).not.toHaveProperty("textStyle");
  });

  it("holds a number outside the range back and snaps it into range when the box is left", () => {
    render(<Harness block={textBlock()} />);
    const size = screen.getByLabelText("Size (pt)");
    fireEvent.change(size, { target: { value: "4" } });
    expect(styleOf("t")).toBeUndefined();
    fireEvent.blur(size);
    expect(styleOf("t")).toEqual({ fontSize: 6 });
    fireEvent.change(size, { target: { value: "99" } });
    fireEvent.blur(size);
    expect(styleOf("t")).toEqual({ fontSize: 48 });
    expect(screen.getByText(/Allowed: 6 to 48 pt/)).toBeInTheDocument();
  });

  it("the colour palette writes a hex, the brand accent writes the design's accent, and Default clears it", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    await chooseOption(user, screen.getByLabelText("Text colour"), "Red");
    expect(styleOf("t")).toEqual({ color: TEXT_STYLE_PALETTE.danger });
    expect(screen.getByLabelText("Hex colour")).toHaveValue(TEXT_STYLE_PALETTE.danger);
    await chooseOption(user, screen.getByLabelText("Text colour"), "Brand accent");
    expect(styleOf("t")).toEqual({ color: ACCENT });
    await chooseOption(user, screen.getByLabelText("Text colour"), "Default");
    expect(styleOf("t")).toBeUndefined();
  });

  it("the hex field accepts only a complete #RRGGBB, says why when it is not one, and shows Custom", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    const hex = screen.getByLabelText("Hex colour");
    fireEvent.change(hex, { target: { value: "#12" } });
    expect(styleOf("t")).toBeUndefined();
    expect(screen.getByText(/Enter a colour like/)).toBeInTheDocument();
    expect(hex).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(hex, { target: { value: "#336699" } });
    expect(styleOf("t")).toEqual({ color: "#336699" });
    expect(screen.queryByText(/Enter a colour like/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Text colour")).toHaveValue("Custom (hex code below)");
    fireEvent.change(hex, { target: { value: "" } });
    expect(styleOf("t")).toBeUndefined();
    expect(user).toBeDefined();
  });

  it("Reset to default removes the whole style", async () => {
    const user = userEvent.setup();
    const block = { ...textBlock(), textStyle: { fontSize: 12, bold: true, color: "#336699" } } as TemplateBlock;
    render(<Harness block={block} />);
    expect(screen.getByLabelText("Size (pt)")).toHaveValue("12");
    expect(screen.getByRole("button", { name: "Bold text" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(current("t")).not.toHaveProperty("textStyle");
    expect(screen.getByLabelText("Size (pt)")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Reset to default" })).toBeDisabled();
  });

  it("table styles are written to their own keys", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("dynamic_table"), id: "t" }} />);
    fireEvent.change(screen.getByLabelText("Size (pt) (header)"), { target: { value: "11" } });
    await user.click(screen.getByRole("button", { name: "Italic text (cells)" }));
    expect(styleOf("t", "headerTextStyle")).toEqual({ fontSize: 11 });
    expect(styleOf("t", "bodyTextStyle")).toEqual({ italic: true });
    expect(current("t")).not.toHaveProperty("textStyle");
  });

  it("a custom table gets the same header and cells styles, written to their own keys", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("custom_table"), id: "t" }} />);
    expect(screen.getByRole("group", { name: "Text style (header)" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Text style (cells)" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Size (pt) (header)"), { target: { value: "11" } });
    await user.click(screen.getByRole("button", { name: "Italic text (cells)" }));
    expect(styleOf("t", "headerTextStyle")).toEqual({ fontSize: 11 });
    expect(styleOf("t", "bodyTextStyle")).toEqual({ italic: true });
    expect(current("t")).not.toHaveProperty("textStyle");
  });

  it("a custom text item of a 3-slot header has its own text style; the other items have none", async () => {
    const user = userEvent.setup();
    const header = {
      ...newBlock("company_header"),
      id: "t",
      settings: {
        layoutMode: "slots",
        slots: { start: [{ kind: "name" }], middle: [{ kind: "text", text: "Licence 42" }], end: [] },
      },
    } as TemplateBlock;
    render(<Harness block={header} />);
    // one text item: exactly one style group, named for its slot and position
    const groups = screen.getAllByRole("group", { name: /^Text style/ });
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveAccessibleName("Text style (middle (center) item 1)");
    await user.click(screen.getByRole("button", { name: "Italic text (middle (center) item 1)" }));
    const slots = (current("t") as { settings?: { slots?: { middle: { textStyle?: TextStyle }[]; start: { textStyle?: TextStyle }[] } } })
      .settings?.slots;
    expect(slots?.middle[0]?.textStyle).toEqual({ italic: true });
    expect(slots?.start[0]).not.toHaveProperty("textStyle");
  });

  it("the existing text block controls still work next to the style", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    await chooseOption(user, screen.getByLabelText("Alignment"), "Center");
    await user.click(screen.getByLabelText("Italic"));
    expect(current("t")).toMatchObject({ align: "center", italic: true });
    expect(styleOf("t")).toBeUndefined();
  });
});
