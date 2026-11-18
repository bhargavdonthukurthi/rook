import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { chooseOption } from "../../../test/select";
import { BlockInspector, findBlock } from "./block-inspector";
import { newBlock } from "./layout-ops";
import {
  createDefaultTemplateSchema,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

function schemaWith(block: TemplateBlock): TemplateLayoutSchema {
  return {
    ...createDefaultTemplateSchema("quote"),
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
  findBlock(JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema, id);

describe("BlockInspector, free-form blocks", () => {
  it("edits a text block, with the Insert variable picker", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("text"), id: "t" }} />);
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Hello " } });
    await chooseOption(user, screen.getByLabelText("Insert variable into Text"), "Client name");
    await chooseOption(user, screen.getByLabelText("Style"), "Heading 2");
    await chooseOption(user, screen.getByLabelText("Alignment"), "Center");
    await chooseOption(user, screen.getByLabelText("Colour"), "Brand accent");
    await user.click(screen.getByLabelText("Italic"));
    expect(current("t")).toMatchObject({
      type: "text",
      level: "h2",
      align: "center",
      color: "accent",
      italic: true,
    });
    expect((current("t") as { text: string }).text).toMatch(/^Hello \{\{.+\}\}$/);
    // headings print bold unless switched off
    expect(screen.getByLabelText("Bold")).toBeChecked();
    await user.click(screen.getByLabelText("Bold"));
    expect(current("t")).toMatchObject({ bold: false });
  });

  it("edits an image block", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("image"), id: "i" }} />);
    await chooseOption(user, screen.getByLabelText("Picture"), "Company stamp");
    await chooseOption(user, screen.getByLabelText("Size"), "Large");
    await chooseOption(user, screen.getByLabelText("Alignment"), "Right");
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Our stamp" } });
    expect(current("i")).toMatchObject({
      source: "stamp",
      size: "large",
      align: "right",
      alt: "Our stamp",
    });
  });

  it("edits a divider and ignores out-of-range numbers", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("divider"), id: "d" }} />);
    fireEvent.change(screen.getByLabelText("Thickness (pt)"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Space above and below (mm)"), { target: { value: "99" } });
    await chooseOption(user, screen.getByLabelText("Colour"), "Red");
    expect(current("d")).toMatchObject({ thickness: 2, spacingMm: 3, color: "danger" });
    fireEvent.change(screen.getByLabelText("Space above and below (mm)"), { target: { value: "12" } });
    expect(current("d")).toMatchObject({ spacingMm: 12 });
  });

  it("edits a spacer height within 1 to 100 mm", () => {
    render(<Harness block={{ ...newBlock("spacer"), id: "s" }} />);
    fireEvent.change(screen.getByLabelText("Height (mm)"), { target: { value: "25" } });
    expect(current("s")).toMatchObject({ heightMm: 25 });
    fireEvent.change(screen.getByLabelText("Height (mm)"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Height (mm)"), { target: { value: "101" } });
    expect(current("s")).toMatchObject({ heightMm: 25 });
  });
});
