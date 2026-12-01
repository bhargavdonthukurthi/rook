import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { modelOf } from "../../../../test/page-view-fixtures";
import { Button } from "../../../../design-system";
import { newBlock } from "../layout-ops";
import { NO_SELECTION, type StudioSelection } from "../studio/studio-actions";
import { useEditHistory } from "../use-edit-history";
import {
  createDefaultTemplateSchema,
  type CustomTableBlock,
  type DynamicTableBlock,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import { ColumnResizeHandles } from "./column-resize-handles";
import type { ResizableTable } from "./column-resize-geometry";
import { PageView } from "./page-view";

const originalMatchMedia = window.matchMedia;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
});
function pointer(coarse: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: coarse && query.includes("pointer: coarse"),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  })) as typeof window.matchMedia;
}

const customTable = (): CustomTableBlock => ({ ...(newBlock("custom_table") as CustomTableBlock), id: "ct" });
const SPAN = { x: 40, y: 100, w: 500, h: 200 };
const ZOOM = 1.5;
/** 10% of the table, in CSS pixels. */
const TEN_PCT = SPAN.w * ZOOM * 0.1;
const widthsOf = (calls: unknown[][], at = -1) =>
  (calls.at(at)![0] as { widthPct: number }[]).map((c) => c.widthPct);
const handle = (index: number) =>
  document.querySelector<HTMLElement>(`[data-testid="column-resize-handle"][data-column-index="${index}"]`)!;
const move = (clientX: number) =>
  act(async () => {
    fireEvent.pointerMove(window, { clientX, clientY: 5, pointerId: 1, isPrimary: true });
  });
const up = () =>
  act(async () => {
    fireEvent.pointerUp(window, { pointerId: 1, isPrimary: true });
  });
const press = (element: HTMLElement, clientX = 100) =>
  fireEvent.pointerDown(element, { clientX, clientY: 5, button: 0, isPrimary: true, pointerId: 1 });

function Handles({
  block = customTable() as ResizableTable,
  onResize,
  announce,
}: {
  block?: ResizableTable;
  onResize: (widths: { id: string; widthPct: number }[], source: string) => void;
  announce?: (text: string) => void;
}) {
  return (
    <div>
      <ColumnResizeHandles block={block} span={SPAN} zoom={ZOOM} onResize={onResize} announce={announce} />
    </div>
  );
}

/** Handles over a table that takes the widths they report, as the editor's design does. */
function Live({ onResize }: { onResize: (widths: { id: string; widthPct: number }[], source: string) => void }) {
  const [block, setBlock] = useState<CustomTableBlock>(customTable);
  return (
    <Handles
      block={block}
      onResize={(widths, source) => {
        onResize(widths, source);
        setBlock((current) => ({
          ...current,
          columns: current.columns.map((c) => ({ ...c, widthPct: widths.find((w) => w.id === c.id)?.widthPct ?? c.widthPct })),
        }));
      }}
    />
  );
}

describe("the handles", () => {
  it("one separator per boundary, each named, vertical and focusable, with the left column's width as its value", () => {
    render(<Handles onResize={() => undefined} />);
    const separators = screen.getAllByRole("separator");
    expect(separators).toHaveLength(2);
    separators.forEach((separator) => {
      expect(separator).toHaveAttribute("aria-orientation", "vertical");
      expect(separator).toHaveAttribute("tabindex", "0");
    });
    // Default custom table: Item 45, Details 30, Amount 25.
    expect(separators[0]).toHaveAttribute("aria-valuenow", "45");
    expect(separators[0]).toHaveAttribute("aria-valuemin", "5");
    expect(separators[0]).toHaveAttribute("aria-valuemax", "70");
    expect(separators[0]).toHaveAccessibleName("Width of Item, between Item and Details");
    expect(separators[1]).toHaveAttribute("aria-valuenow", "30");
    expect(separators[1]).toHaveAttribute("aria-valuemax", "50");
  });

  it("sits on the boundary: the table's left edge plus the share of its width, times the zoom", () => {
    render(<Handles onResize={() => undefined} />);
    expect(handle(0).style.left).toBe(`${(SPAN.x + SPAN.w * 0.45) * ZOOM}px`);
    expect(handle(1).style.left).toBe(`${(SPAN.x + SPAN.w * 0.75) * ZOOM}px`);
    expect(handle(0).style.top).toBe(`${SPAN.y * ZOOM}px`);
    expect(handle(0).style.height).toBe(`${SPAN.h * ZOOM}px`);
  });

  it("an item table has handles for its visible columns only", () => {
    const table = { ...(newBlock("dynamic_table") as DynamicTableBlock), id: "dt" };
    table.columns[1]!.visible = false;
    render(<Handles block={table} onResize={() => undefined} />);
    expect(screen.getAllByRole("separator")).toHaveLength(table.columns.filter((c) => c.visible).length - 1);
  });
});

describe("keyboard", () => {
  it("the arrow keys move the boundary 1%, Shift 5%, and say what it is now", () => {
    const onResize = vi.fn();
    const announce = vi.fn();
    render(<Handles onResize={onResize} announce={announce} />);
    fireEvent.keyDown(handle(0), { key: "ArrowRight" });
    expect(widthsOf(onResize.mock.calls)).toEqual([46, 29, 25]);
    expect(announce).toHaveBeenLastCalledWith("Item is now 46 percent of the table.");
    fireEvent.keyDown(handle(0), { key: "ArrowLeft", shiftKey: true });
    expect(widthsOf(onResize.mock.calls)).toEqual([40, 35, 25]);
    fireEvent.keyDown(handle(1), { key: "ArrowRight" });
    expect(widthsOf(onResize.mock.calls)).toEqual([45, 31, 24]);
  });

  it("keeps the pair's sum and stops at 5%, without reporting a change", () => {
    const onResize = vi.fn();
    render(<Live onResize={onResize} />);
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(handle(1), { key: "ArrowRight", shiftKey: true });
    const last = widthsOf(onResize.mock.calls);
    expect(last).toEqual([45, 50, 5]);
    expect(last[1]! + last[2]!).toBe(55);
    const calls = onResize.mock.calls.length;
    fireEvent.keyDown(handle(1), { key: "ArrowRight" });
    expect(onResize.mock.calls.length).toBe(calls);
  });

  it("ignores other keys, and a key with a modifier", () => {
    const onResize = vi.fn();
    render(<Handles onResize={onResize} />);
    for (const init of [{ key: "ArrowUp" }, { key: "Enter" }, { key: "a" }, { key: "ArrowRight", ctrlKey: true }])
      fireEvent.keyDown(handle(0), init);
    expect(onResize).not.toHaveBeenCalled();
  });

  it("keyboard presses share one source so a burst is one undo step", () => {
    const onResize = vi.fn();
    render(<Handles onResize={onResize} />);
    fireEvent.keyDown(handle(0), { key: "ArrowRight" });
    fireEvent.keyDown(handle(0), { key: "ArrowRight" });
    expect(onResize.mock.calls[0]![1]).toBe(onResize.mock.calls[1]![1]);
    expect(onResize.mock.calls[0]![1]).not.toMatch(/^drag:/);
  });
});

describe("pointer drag", () => {
  it("follows the pointer by percent of the table, keeping the pair's sum", async () => {
    const onResize = vi.fn();
    const announce = vi.fn();
    render(<Handles onResize={onResize} announce={announce} />);
    press(handle(0));
    expect(handle(0)).toHaveAttribute("data-dragging");
    await move(100 + TEN_PCT);
    expect(widthsOf(onResize.mock.calls)).toEqual([55, 20, 25]);
    await move(100 - TEN_PCT * 2);
    await up();
    expect(widthsOf(onResize.mock.calls)).toEqual([25, 50, 25]);
    expect(announce).toHaveBeenCalledWith("Item is now 25 percent of the table.");
    expect(handle(0)).not.toHaveAttribute("data-dragging");
  });

  it("is limited to 5% each and every report has the same sum", async () => {
    const onResize = vi.fn();
    render(<Handles onResize={onResize} />);
    press(handle(1));
    await move(100 + TEN_PCT * 40);
    await up();
    expect(widthsOf(onResize.mock.calls)).toEqual([45, 50, 5]);
    for (const [widths] of onResize.mock.calls) {
      const list = widths as { widthPct: number }[];
      expect(list[1]!.widthPct + list[2]!.widthPct).toBe(55);
    }
  });

  it("every report of one drag has the same drag source; the next drag has its own", async () => {
    const onResize = vi.fn();
    render(<Handles onResize={onResize} />);
    press(handle(0));
    await move(100 + TEN_PCT);
    await move(100 + TEN_PCT * 2);
    await up();
    press(handle(0));
    await move(100 - TEN_PCT);
    await up();
    const sources = onResize.mock.calls.map((call) => call[1] as string);
    expect(sources.every((source) => source.startsWith("drag:col-resize:ct:"))).toBe(true);
    expect(new Set(sources.slice(0, -1)).size).toBe(1);
    expect(sources.at(-1)).not.toBe(sources[0]);
  });

  it("a press that never moves reports nothing, and Escape puts the widths back", async () => {
    const onResize = vi.fn();
    render(<Handles onResize={onResize} />);
    press(handle(0));
    await up();
    expect(onResize).not.toHaveBeenCalled();
    press(handle(0));
    await move(100 + TEN_PCT);
    expect(widthsOf(onResize.mock.calls)).toEqual([55, 20, 25]);
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(widthsOf(onResize.mock.calls)).toEqual([45, 30, 25]);
    // The drag is over: further movement changes nothing.
    const calls = onResize.mock.calls.length;
    await move(100 + TEN_PCT * 3);
    expect(onResize.mock.calls.length).toBe(calls);
  });

  it("only the primary button starts a drag, and a click on a handle does not reach the table below", async () => {
    const onResize = vi.fn();
    const onClick = vi.fn();
    render(
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events
      <div onClick={onClick}>
        <Handles onResize={onResize} />
      </div>,
    );
    fireEvent.pointerDown(handle(0), { clientX: 100, button: 2, isPrimary: true, pointerId: 1 });
    await move(100 + TEN_PCT);
    expect(onResize).not.toHaveBeenCalled();
    fireEvent.click(handle(0));
    expect(onClick).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------- inside the page view, with the real edit history */

const schema0 = createDefaultTemplateSchema("quote");
const ITEMS = "items_table_1";
const itemsWidths = (schema: TemplateLayoutSchema) => {
  const block = schema.rows.flatMap((r) => r.columns).find((c) => c.block.id === ITEMS)!.block as DynamicTableBlock;
  return block.columns.filter((c) => c.visible).map((c) => c.widthPct);
};

function Editor({
  selection = { rowId: "row_items", blockId: ITEMS } as StudioSelection,
  readOnly = false,
  withEdit = true,
}: {
  selection?: StudioSelection;
  readOnly?: boolean;
  withEdit?: boolean;
}) {
  const history = useEditHistory(schema0);
  const [model] = useState(() => modelOf(schema0));
  return (
    <div>
      <PageView
        schema={history.state}
        model={model}
        selection={selection}
        onSelect={() => undefined}
        zoom={1}
        readOnly={readOnly}
        onEditSchema={withEdit ? (change, options) => history.set(change, options?.source) : undefined}
      />
      <Button onClick={history.undo} disabled={!history.canUndo}>
        undo
      </Button>
      <output data-testid="widths">{JSON.stringify(itemsWidths(history.state))}</output>
    </div>
  );
}
const shownWidths = () => JSON.parse(screen.getByTestId("widths").textContent ?? "[]") as number[];

describe("in the page view", () => {
  it("a selected table has handles over its printed rows; nothing else does", () => {
    render(<Editor />);
    const handles = screen.getAllByRole("separator");
    expect(handles.length).toBeGreaterThan(0);
    expect(handles).toHaveLength(itemsWidths(schema0).length - 1);
    cleanup();
    render(<Editor selection={NO_SELECTION} />);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    cleanup();
    render(<Editor selection={{ rowId: "row_notes", blockId: "rich_text_notes" }} />);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
  });

  it("a read-only template, a phone (coarse pointer) and a view without the edit have no handles", () => {
    render(<Editor readOnly />);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    cleanup();
    render(<Editor withEdit={false} />);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    cleanup();
    pointer(true);
    render(<Editor />);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
  });

  it("dragging edits the design live and the whole drag is one undo step, even with a long pause", async () => {
    render(<Editor />);
    const before = shownWidths();
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000);
    press(screen.getAllByRole("separator")[0]!, 200);
    await move(260);
    const first = shownWidths();
    expect(first[0]).toBeGreaterThan(before[0]!);
    expect(first[0]! + first[1]!).toBeCloseTo(before[0]! + before[1]!, 6);
    expect(first.slice(2)).toEqual(before.slice(2));
    // The pointer rests for longer than the usual merge window, then moves on.
    now.mockReturnValue(10_000);
    await move(320);
    await up();
    const after = shownWidths();
    expect(after[0]).toBeGreaterThan(first[0]!);
    // One undo brings back the widths from before the drag.
    fireEvent.click(screen.getByRole("button", { name: "undo" }));
    expect(shownWidths()).toEqual(before);
    expect(screen.getByRole("button", { name: "undo" })).toBeDisabled();
  });

  it("a keyboard resize through the page view is also undoable", () => {
    render(<Editor />);
    const before = shownWidths();
    fireEvent.keyDown(screen.getAllByRole("separator")[0]!, { key: "ArrowRight" });
    expect(shownWidths()[0]).toBeCloseTo(before[0]! + 1, 6);
    fireEvent.click(screen.getByRole("button", { name: "undo" }));
    expect(shownWidths()).toEqual(before);
  });
});
