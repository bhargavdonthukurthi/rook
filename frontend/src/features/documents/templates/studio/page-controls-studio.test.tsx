import { useState } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BlockInspector, findBlock } from "../block-inspector";
import { BLOCK_CATALOG, newBlock, setKeepTogether } from "../layout-ops";
import {
  createDefaultTemplateSchema,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { paletteGroups } from "./block-catalog";
import { RowInspector, type EditSchema } from "./row-inspector";
import { pageCountOf, pageOfRow } from "./studio-actions";

// The studio side of the page break block and the keep-together row: the palette entry, the block inspector with its one
// setting, the row switch, and the page counts the editor shows.

const quote = () => createDefaultTemplateSchema("quote");
const breakRow = (id: string, minRemainingMm?: number) => ({
  id,
  visible: true,
  columns: [
    {
      id: `${id}-c`,
      widthPct: 100,
      block: {
        ...(newBlock("page_break") as TemplateBlock & { type: "page_break" }),
        id: `${id}-b`,
        ...(minRemainingMm ? { minRemainingMm } : {}),
      },
    },
  ],
});

describe("palette", () => {
  it("lists the page break block under Layout, with a name, a description and an icon", () => {
    expect(BLOCK_CATALOG.find((entry) => entry.type === "page_break")).toMatchObject({
      label: "Break to a new page",
      group: "Layout",
    });
    const layout = paletteGroups().find((group) => group.group === "Layout")!;
    const entry = layout.entries.find((candidate) => candidate.type === "page_break")!;
    expect(entry.label).toBe("Break to a new page");
    expect(entry.description).not.toBe("");
    expect(entry.icon).toBeDefined();
  });
});

describe("block inspector", () => {
  function Harness({ block }: { block: TemplateBlock }) {
    const [schema, setSchema] = useState<TemplateLayoutSchema>({
      ...quote(),
      rows: [{ id: "r", visible: true, columns: [{ id: "c", widthPct: 100, block }] }],
    });
    return (
      <div>
        <BlockInspector schema={schema} selectedBlockId={block.id} onChange={setSchema} />
        <output data-testid="json">{JSON.stringify(schema)}</output>
      </div>
    );
  }
  const current = (id: string) =>
    findBlock(JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema, id);

  it("has one setting, the room below which the page breaks", () => {
    render(<Harness block={{ ...newBlock("page_break"), id: "pb" }} />);
    expect(screen.getByText("Page break")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Only if less than (mm)" })).toHaveValue("0");
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });

  it("writes minRemainingMm, and removes it again at 0", async () => {
    const user = userEvent.setup();
    render(<Harness block={{ ...newBlock("page_break"), id: "pb" }} />);
    const room = screen.getByRole("textbox", { name: "Only if less than (mm)" });
    await user.clear(room);
    await user.type(room, "40");
    expect(current("pb")).toMatchObject({ type: "page_break", minRemainingMm: 40 });
    await user.clear(room);
    await user.type(room, "0");
    fireEvent.blur(room);
    expect((current("pb") as { minRemainingMm?: number }).minRemainingMm).toBeUndefined();
  });
});

describe("row inspector", () => {
  function Harness({ onState }: { onState: (schema: TemplateLayoutSchema) => void }) {
    const [schema, setSchema] = useState(quote());
    const onEdit: EditSchema = (change) => {
      const next = change(schema);
      setSchema(next);
      onState(next);
    };
    return (
      <RowInspector
        schema={schema}
        row={schema.rows[1]!}
        rowNumber={2}
        readOnly={false}
        onEdit={onEdit}
        onSelectBlock={() => {}}
      />
    );
  }

  it("the keep-together switch writes keepTogether on that row only, and off removes it", async () => {
    let latest = quote();
    render(<Harness onState={(next) => (latest = next)} />);
    const toggle = screen.getByRole("checkbox", { name: "Keep this row on one page" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(latest.rows[1]!.keepTogether).toBe(true);
    expect(latest.rows.filter((row) => row.keepTogether)).toHaveLength(1);
    await userEvent.click(toggle);
    expect("keepTogether" in latest.rows[1]!).toBe(false);
  });

  it("setKeepTogether returns the same schema when nothing changes", () => {
    const schema = quote();
    expect(setKeepTogether(schema, schema.rows[0]!.id, false)).toBe(schema);
    const on = setKeepTogether(schema, schema.rows[0]!.id, true);
    expect(setKeepTogether(on, schema.rows[0]!.id, true)).toBe(on);
  });
});

describe("page counts", () => {
  it("count a page break block, but not a conditional one", () => {
    const schema = quote();
    const base = pageCountOf(schema);
    schema.rows.splice(2, 0, breakRow("brk"));
    expect(pageCountOf(schema)).toBe(base + 1);
    schema.rows.splice(2, 0, breakRow("cond", 40));
    expect(pageCountOf(schema)).toBe(base + 1);
  });

  it("put the rows after a page break block on the next page", () => {
    const schema = quote();
    schema.rows.splice(2, 0, breakRow("brk"));
    expect(pageOfRow(schema, schema.rows[1]!.id)).toBe(1);
    expect(pageOfRow(schema, "brk")).toBe(1);
    expect(pageOfRow(schema, schema.rows[3]!.id)).toBe(2);
  });
});
