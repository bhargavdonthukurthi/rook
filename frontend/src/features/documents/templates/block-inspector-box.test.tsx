/* eslint-disable local/feature-policy -- a document design carries user-chosen box colours (#RRGGBB) as data */
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { chooseOption } from "../../../test/select";
import { BlockInspector, findBlock } from "./block-inspector";
import { newBlock } from "./layout-ops";
import {
  BOX_STYLE_BORDER_PALETTE,
  BOX_STYLE_FILL_PALETTE,
  createDefaultTemplateSchema,
  type BoxStyle,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

beforeAll(stubProseMirrorDom);

function schemaWith(block: TemplateBlock): TemplateLayoutSchema {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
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
const boxOf = (id: string) => current(id)?.boxStyle as BoxStyle | undefined;
const textBlock = (): TemplateBlock => ({ ...newBlock("text"), id: "t" });
const group = () => screen.getByRole("group", { name: "Box" });

const BOXED_KINDS = [
  "document_title",
  "party_card",
  "key_value_grid",
  "rich_text_section",
  "dynamic_table",
  "custom_table",
  "waterfall_totals",
  "signature_matrix",
  "bank_details",
  "payment_terms",
  "text",
  "image",
] as const;

describe("box controls", () => {
  it.each(BOXED_KINDS)("%s offers the Box group with every control", (type) => {
    render(<Harness block={{ ...newBlock(type), id: "t" } as TemplateBlock} />);
    const box = within(group());
    for (const name of [
      "Padding, all sides (mm)",
      "Border",
      "Border custom width (pt)",
      "Border colour",
      "Border hex colour",
      "Border style",
      "Background",
      "Background hex colour",
      "Space above box (mm)",
      "Space below box (mm)",
    ])
      expect(box.getByLabelText(name)).toBeInTheDocument();
    expect(box.getByRole("group", { name: "Border sides" })).toBeInTheDocument();
    for (const side of ["top", "right", "bottom", "left"])
      expect(box.getByRole("checkbox", { name: `Border ${side}` })).toBeChecked();
    expect(box.getByRole("checkbox", { name: "Different padding per side" })).not.toBeChecked();
    expect(box.getByRole("button", { name: "Reset box" })).toBeDisabled();
  });

  it("a divider, a spacer, a page break and the company header have no box (the PDF draws none)", () => {
    for (const type of ["divider", "spacer", "page_break", "company_header"] as const) {
      const { unmount } = render(<Harness block={{ ...newBlock(type), id: "t" } as TemplateBlock} />);
      expect(screen.queryByRole("group", { name: "Box" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reset box" })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("every control of the Box group has its own name, used nowhere else in the inspector", () => {
    for (const type of BOXED_KINDS) {
      const { unmount } = render(<Harness block={{ ...newBlock(type), id: "t" } as TemplateBlock} />);
      const root = group();
      const controls = (within_: HTMLElement) => [
        ...within(within_).queryAllByRole("textbox"),
        ...within(within_).queryAllByRole("combobox"),
        ...within(within_).queryAllByRole("checkbox"),
        ...within(within_).queryAllByRole("button"),
      ];
      const nameOf = (el: HTMLElement) =>
        el.getAttribute("aria-label") ??
        (el.id ? root.ownerDocument.querySelector(`label[for="${el.id}"]`)?.textContent : null) ??
        "";
      const inside = controls(root).map(nameOf);
      expect(inside.every(Boolean), `${type}: an unnamed control`).toBe(true);
      expect(new Set(inside).size, `${type}: ${inside.join(" | ")}`).toBe(inside.length);
      const outside = controls(screen.getByTestId("json").parentElement as HTMLElement)
        .filter((el) => !root.contains(el))
        .map(nameOf);
      expect(inside.filter((name) => outside.includes(name)), type).toEqual([]);
      expect(screen.getAllByRole("group", { name: "Box" })).toHaveLength(1);
      unmount();
    }
  });

  it("the Box group and the Text style group of a text block name every control differently", () => {
    render(<Harness block={textBlock()} />);
    const accessible = (root: HTMLElement) =>
      [
        ...within(root).queryAllByRole("textbox"),
        ...within(root).queryAllByRole("combobox"),
        ...within(root).queryAllByRole("checkbox"),
        ...within(root).queryAllByRole("button"),
      ].map((el) => {
        const labelled = el.getAttribute("aria-label");
        if (labelled) return labelled;
        const id = el.getAttribute("id");
        return (id && root.ownerDocument.querySelector(`label[for="${id}"]`)?.textContent) || "";
      });
    const box = accessible(group()).filter(Boolean),
      text = accessible(screen.getByRole("group", { name: "Text style" })).filter(Boolean);
    expect(box.length).toBeGreaterThan(8);
    expect(box.filter((name) => text.includes(name))).toEqual([]);
  });

  it("each control writes only its own key", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    expect(boxOf("t")).toBeUndefined();

    fireEvent.change(screen.getByLabelText("Padding, all sides (mm)"), { target: { value: "5" } });
    expect(boxOf("t")).toEqual({ paddingMm: 5 });

    await chooseOption(user, screen.getByLabelText("Border"), "Medium (1 pt)");
    expect(boxOf("t")).toEqual({ paddingMm: 5, borderWidthPt: 1 });

    await chooseOption(user, screen.getByLabelText("Border colour"), "Blue");
    expect(boxOf("t")?.borderColor).toBe(BOX_STYLE_BORDER_PALETTE.blue);
    expect(screen.getByLabelText("Border hex colour")).toHaveValue(BOX_STYLE_BORDER_PALETTE.blue);

    await chooseOption(user, screen.getByLabelText("Border style"), "Dashed");
    expect(boxOf("t")?.borderStyle).toBe("dashed");

    await chooseOption(user, screen.getByLabelText("Background"), "Light yellow");
    expect(boxOf("t")?.backgroundColor).toBe(BOX_STYLE_FILL_PALETTE.light_yellow);

    fireEvent.change(screen.getByLabelText("Space above box (mm)"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Space below box (mm)"), { target: { value: "6" } });
    expect(boxOf("t")).toEqual({
      paddingMm: 5,
      borderWidthPt: 1,
      borderColor: BOX_STYLE_BORDER_PALETTE.blue,
      borderStyle: "dashed",
      backgroundColor: BOX_STYLE_FILL_PALETTE.light_yellow,
      marginBeforeMm: 4,
      marginAfterMm: 6,
    });
    // The block's own fields and its text style are untouched.
    expect(current("t")).toMatchObject({ type: "text" });
    expect(current("t")).not.toHaveProperty("textStyle");
  });

  it("the border thickness choices write 0, 0.5, 1 and 2, and a custom width any number in range", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    const border = () => screen.getByLabelText("Border");
    await chooseOption(user, border(), "Thin (0.5 pt)");
    expect(boxOf("t")).toEqual({ borderWidthPt: 0.5 });
    await chooseOption(user, border(), "Thick (2 pt)");
    expect(boxOf("t")).toEqual({ borderWidthPt: 2 });
    await chooseOption(user, border(), "None");
    expect(boxOf("t")).toEqual({ borderWidthPt: 0 });
    fireEvent.change(screen.getByLabelText("Border custom width (pt)"), { target: { value: "3.5" } });
    expect(boxOf("t")).toEqual({ borderWidthPt: 3.5 });
    expect(border()).toHaveValue("Custom (width below)");
    // Out of range is held back and snapped on leaving the box.
    const width = screen.getByLabelText("Border custom width (pt)");
    fireEvent.change(width, { target: { value: "9" } });
    expect(boxOf("t")).toEqual({ borderWidthPt: 3.5 });
    fireEvent.blur(width);
    expect(boxOf("t")).toEqual({ borderWidthPt: 6 });
    expect(screen.getByText(/Allowed: 0 to 6 pt/)).toBeInTheDocument();
  });

  it("padding holds a number outside 0 to 30 back and clears its key when emptied", () => {
    render(<Harness block={textBlock()} />);
    const padding = screen.getByLabelText("Padding, all sides (mm)");
    fireEvent.change(padding, { target: { value: "45" } });
    expect(boxOf("t")).toBeUndefined();
    fireEvent.blur(padding);
    expect(boxOf("t")).toEqual({ paddingMm: 30 });
    fireEvent.change(padding, { target: { value: "" } });
    expect(boxOf("t")).toBeUndefined();
    expect(current("t")).not.toHaveProperty("boxStyle");
  });

  it("padding can differ per side, and switching back gives every side the top value", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    fireEvent.change(screen.getByLabelText("Padding, all sides (mm)"), { target: { value: "4" } });
    await user.click(screen.getByRole("checkbox", { name: "Different padding per side" }));
    expect(screen.queryByLabelText("Padding, all sides (mm)")).not.toBeInTheDocument();
    for (const side of ["top", "right", "bottom", "left"])
      expect(screen.getByLabelText(`Padding ${side} (mm)`)).toHaveValue("4");
    fireEvent.change(screen.getByLabelText("Padding left (mm)"), { target: { value: "10" } });
    expect(boxOf("t")).toEqual({ paddingMm: { top: 4, right: 4, bottom: 4, left: 10 } });
    fireEvent.change(screen.getByLabelText("Padding top (mm)"), { target: { value: "2" } });
    expect(boxOf("t")?.paddingMm).toEqual({ top: 2, right: 4, bottom: 4, left: 10 });
    await user.click(screen.getByRole("checkbox", { name: "Different padding per side" }));
    expect(boxOf("t")).toEqual({ paddingMm: 2 });
    expect(screen.getByLabelText("Padding, all sides (mm)")).toHaveValue("2");
  });

  it("border sides: all by default, each can be switched off, the last one cannot", async () => {
    const user = userEvent.setup();
    render(<Harness block={textBlock()} />);
    await user.click(screen.getByRole("checkbox", { name: "Border top" }));
    expect(boxOf("t")).toEqual({ borderSides: ["right", "bottom", "left"] });
    expect(screen.getByRole("checkbox", { name: "Border top" })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Border right" }));
    await user.click(screen.getByRole("checkbox", { name: "Border bottom" }));
    expect(boxOf("t")).toEqual({ borderSides: ["left"] });
    expect(screen.getByRole("checkbox", { name: "Border left" })).toBeDisabled();
    // Switching all four back on is the default again: the key goes.
    for (const side of ["top", "right", "bottom"])
      await user.click(screen.getByRole("checkbox", { name: `Border ${side}` }));
    expect(boxOf("t")).toBeUndefined();
  });

  it("the hex fields accept only a complete #RRGGBB, say why when it is not one, and show Custom", () => {
    render(<Harness block={textBlock()} />);
    const hex = screen.getByLabelText("Background hex colour");
    fireEvent.change(hex, { target: { value: "#12" } });
    expect(boxOf("t")).toBeUndefined();
    expect(within(group()).getByText(/Enter a colour like/)).toBeInTheDocument();
    expect(hex).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(hex, { target: { value: "#336699" } });
    expect(boxOf("t")).toEqual({ backgroundColor: "#336699" });
    expect(screen.getByLabelText("Background")).toHaveValue("Custom (hex code below)");
    fireEvent.change(screen.getByLabelText("Border hex colour"), { target: { value: "#AA0000" } });
    expect(boxOf("t")).toEqual({ backgroundColor: "#336699", borderColor: "#AA0000" });
    fireEvent.change(hex, { target: { value: "" } });
    expect(boxOf("t")).toEqual({ borderColor: "#AA0000" });
  });

  it("Reset box removes the whole style and leaves the text style alone", async () => {
    const user = userEvent.setup();
    const block = {
      ...textBlock(),
      textStyle: { fontSize: 12 },
      boxStyle: { paddingMm: 3, borderWidthPt: 1, backgroundColor: "#336699" },
    } as TemplateBlock;
    render(<Harness block={block} />);
    expect(screen.getByLabelText("Padding, all sides (mm)")).toHaveValue("3");
    expect(screen.getByLabelText("Border")).toHaveValue("Medium (1 pt)");
    await user.click(screen.getByRole("button", { name: "Reset box" }));
    expect(current("t")).not.toHaveProperty("boxStyle");
    expect(current("t")).toHaveProperty("textStyle", { fontSize: 12 });
    expect(screen.getByLabelText("Padding, all sides (mm)")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Reset box" })).toBeDisabled();
  });

  it("a design that already has a box shows it", () => {
    const block = {
      ...textBlock(),
      boxStyle: {
        paddingMm: { top: 1, right: 2, bottom: 3, left: 4 },
        borderWidthPt: 0.5,
        borderSides: ["top", "bottom"],
        borderStyle: "dashed",
        marginAfterMm: 7,
      },
    } as TemplateBlock;
    render(<Harness block={block} />);
    expect(screen.getByLabelText("Padding right (mm)")).toHaveValue("2");
    expect(screen.getByLabelText("Border")).toHaveValue("Thin (0.5 pt)");
    expect(screen.getByLabelText("Border style")).toHaveValue("Dashed");
    expect(screen.getByRole("checkbox", { name: "Border left" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Border top" })).toBeChecked();
    expect(screen.getByLabelText("Space below box (mm)")).toHaveValue("7");
  });
});
