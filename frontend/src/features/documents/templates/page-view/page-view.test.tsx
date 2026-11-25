import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  A4,
  fakeImage,
  layoutOf,
  modelOf,
} from "../../../../test/page-view-fixtures";
import { AddPanel } from "../studio/add-panel";
import type { RowCommands } from "../studio/row-commands";
import { NO_SELECTION, type StudioSelection } from "../studio/studio-actions";
import { StudioDndProvider } from "../studio/studio-dnd";
import { createDefaultTemplateSchema } from "../types/template-schema";
import { PageView, type PageViewProps } from "./page-view";
import { regionBox } from "./geometry";
import type { PageViewModel } from "./use-page-view";

const schema = createDefaultTemplateSchema("quote");
const ZOOM = 1.5;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeCommands(): RowCommands {
  return {
    canMove: vi.fn(() => true),
    moveRow: vi.fn(),
    duplicateRow: vi.fn(),
    removeRow: vi.fn(),
    duplicateBlock: vi.fn(),
    removeBlock: vi.fn(),
  };
}

type Extra = Partial<Omit<PageViewProps, "model">> & {
  initial?: StudioSelection;
  model?: PageViewModel;
};

/** The page view with a selection of its own, like the editor holds one. */
function Harness({ initial = NO_SELECTION, model, ...props }: Extra) {
  const [selection, setSelection] = useState(initial);
  const [shown] = useState(() => model ?? modelOf(schema));
  return (
    <PageView
      schema={schema}
      model={shown}
      zoom={ZOOM}
      {...props}
      selection={selection}
      onSelect={(next, via) => {
        setSelection(next);
        props.onSelect?.(next, via);
      }}
    />
  );
}

const baseProps = {
  schema,
  selection: NO_SELECTION,
  onSelect: () => undefined,
  zoom: ZOOM,
};

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A region's name without its row, column and content: "Item table, row 4, page 1" is "Item table, page 1". */
const short = (label: string) =>
  label
    .replace(/: .*?(?=, (row|page) \d)/, "")
    .replace(/, row \d+/, "")
    .replace(/, column \d+/, "");
/** A region by its short name ("Item table, page 1"); its full name also says the row (see the unique-names tests). */
const regionPattern = (name: string) => {
  const [what, page] = name.split(", page ");
  return new RegExp(
    `^${escaped(what!)}(: .*)?(, row \\d+)?(, column \\d+)?, page ${page}$`,
  );
};
const region = (name: string) =>
  screen.getByRole("button", { name: regionPattern(name) });
const frameOf = (page: number) =>
  document.querySelector<HTMLElement>(`.page-view-frame[data-page="${page}"]`)!;
const rowSurface = (id: string) =>
  document.querySelector<HTMLElement>(`[data-row-region][data-row-id="${id}"]`)!;
const find = (kind: string, id: string) =>
  layoutOf(schema).regions.find((entry) => entry.kind === kind && entry.id === id)!;

describe("the overlay", () => {
  it.each([0.75, 1, 1.5, 2.667])(
    "places every region at its points times the zoom (%s), on a frame the size of the page",
    (zoom) => {
      render(<Harness zoom={zoom} />);
      expect(frameOf(0).style.width).toBe(`${A4.width * zoom}px`);
      expect(frameOf(0).style.height).toBe(`${A4.height * zoom}px`);
      for (const [kind, id, label] of [
        ["block", "items_table_1", "Item table, page 1"],
        ["block", "rich_text_notes", "Rich text section, page 1"],
        ["footer", "footer", "Page footer, page 1"],
      ] as const) {
        const box = regionBox(find(kind, id), zoom);
        const element = region(label);
        expect(element.style.left).toBe(`${box.left}px`);
        expect(element.style.top).toBe(`${box.top}px`);
        expect(element.style.width).toBe(`${box.width}px`);
        expect(element.style.height).toBe(`${box.height}px`);
      }
      expect(rowSurface("row_items").style.top).toBe(
        `${find("row", "row_items").y * zoom}px`,
      );
    },
  );

  it("draws blocks above rows, in the engine's drawing order", () => {
    render(<Harness />);
    const block = Number(region("Item table, page 1").style.zIndex);
    expect(block).toBeGreaterThan(Number(rowSurface("row_items").style.zIndex));
  });

  it("puts each region on the page it belongs to", () => {
    render(<Harness />);
    expect(
      within(frameOf(1)).getByRole("button", { name: regionPattern("Signatures, page 2") }),
    ).toBeInTheDocument();
    expect(
      within(frameOf(0)).queryByRole("button", { name: regionPattern("Signatures, page 2") }),
    ).toBeNull();
  });

  it("reserves the page before anything is drawn and shows a skeleton, with no regions", () => {
    render(<Harness model={modelOf(schema, { shown: null, loading: true })} />);
    expect(frameOf(0).style.width).toBe(`${A4.width * ZOOM}px`);
    expect(frameOf(0).style.height).toBe(`${A4.height * ZOOM}px`);
    expect(frameOf(0)).toHaveAttribute("data-loading");
    expect(screen.queryAllByRole("button", { name: /, page \d/ })).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent("Drawing the pages");
  });

  it("keeps the frame size when the bitmaps arrive (no layout shift)", () => {
    const { rerender } = render(
      <PageView
        {...baseProps}
        model={modelOf(schema, { shown: null, loading: true })}
      />,
    );
    const before = [frameOf(0).style.width, frameOf(0).style.height];
    rerender(<PageView {...baseProps} model={modelOf(schema)} />);
    expect([frameOf(0).style.width, frameOf(0).style.height]).toEqual(before);
    expect(frameOf(0)).not.toHaveAttribute("data-loading");
  });

  it("names the pages and the regions for assistive technology", () => {
    render(<Harness />);
    expect(screen.getByRole("region", { name: "Page 1 of 2" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Page 2 of 2" })).toBeInTheDocument();
    for (const name of [
      "Company header, page 1",
      "Document title, page 1",
      "Item table, page 1",
      "Totals, page 1",
      "Page footer, page 1",
      "Company header, page 2",
    ])
      expect(region(name)).toBeInTheDocument();
    // Row surfaces only back drags and gaps: they are not in the accessibility tree.
    expect(rowSurface("row_items")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("pointer selection", () => {
  it("selects the block under a click and announces it", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const announce = vi.fn();
    render(<Harness onSelect={onSelect} announce={announce} />);
    await user.click(region("Item table, page 1"));
    expect(onSelect).toHaveBeenCalledWith(
      { rowId: "row_items", blockId: "items_table_1" },
      "pointer",
    );
    expect(announce).toHaveBeenCalledWith("Item table, row 4, page 1 selected.");
    expect(region("Item table, page 1")).toHaveAttribute("aria-pressed", "true");
  });

  it("selects the row on Shift or Alt+click", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await user.keyboard("{Shift>}");
    await user.click(region("Item table, page 1"));
    await user.keyboard("{/Shift}");
    expect(onSelect).toHaveBeenLastCalledWith(
      { rowId: "row_items", blockId: null },
      "pointer",
    );
    fireEvent.click(region("Rich text section, page 1"), { altKey: true });
    expect(onSelect).toHaveBeenLastCalledWith(
      { rowId: "row_notes", blockId: null },
      "pointer",
    );
  });

  it("selects the row when the click lands on the row but on no block", () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    fireEvent.click(rowSurface("row_parties"));
    expect(onSelect).toHaveBeenCalledWith(
      { rowId: "row_parties", blockId: null },
      "pointer",
    );
  });

  it("selects the company header and title blocks from the header and title regions, and nothing from the footer", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await user.click(region("Company header, page 1"));
    expect(onSelect).toHaveBeenLastCalledWith(
      { rowId: "row_header", blockId: "company_header_1" },
      "pointer",
    );
    await user.click(region("Document title, page 1"));
    expect(onSelect).toHaveBeenLastCalledWith(
      { rowId: "row_title", blockId: "doc_title_1" },
      "pointer",
    );
    onSelect.mockClear();
    await user.click(region("Page footer, page 1"));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("highlights a hovered region with its name, and outlines the selected one", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const items = region("Item table, page 1");
    await user.hover(items);
    expect(items).toHaveAttribute("data-hovered");
    expect(within(items).getByText("Item table")).toBeInTheDocument();
    await user.unhover(items);
    expect(items).not.toHaveAttribute("data-hovered");
    expect(within(items).queryByText("Item table")).toBeNull();
    await user.click(items);
    expect(items).toHaveAttribute("data-selected");
    expect(within(items).getByText("Item table")).toBeInTheDocument();
    expect(region("Totals, page 1")).not.toHaveAttribute("data-selected");
  });

  it("outlines the row region when a row is selected on its own", () => {
    render(<Harness initial={{ rowId: "row_notes", blockId: null }} />);
    expect(rowSurface("row_notes")).toHaveAttribute("data-selected");
    expect(region("Rich text section, page 1")).not.toHaveAttribute("data-selected");
  });

  it("shows table row regions only while the table is selected, and they only highlight on hover", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(document.querySelectorAll('[data-region-kind="table_row"]')).toHaveLength(0);
    await user.click(region("Item table, page 1"));
    const rows = document.querySelectorAll<HTMLElement>('[data-region-kind="table_row"]');
    expect(rows).toHaveLength(3);
    await user.hover(rows[1]!);
    expect(rows[1]).toHaveAttribute("data-hovered");
    expect(rows[1]).toHaveAttribute("aria-label", "Item table, row 4, table row 2, page 1");
    // Not a tab stop: table rows are for a later phase.
    expect(rows[1]).toHaveAttribute("tabindex", "-1");
  });
});

describe("keyboard", () => {
  it("walks the regions in reading order across pages with the arrow keys, selecting as it goes", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    act(() => region("Company header, page 1").focus());
    const walked: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      await user.keyboard("{ArrowDown}");
      walked.push(short((document.activeElement as HTMLElement).getAttribute("aria-label") ?? ""));
    }
    expect(walked).toEqual([
      "Document title, page 1",
      "Party card, page 1",
      "Key-value grid, page 1",
      "Item table, page 1",
      "Payment terms, page 1",
      "Totals, page 1",
      "Rich text section, page 1",
      "Page footer, page 1",
      "Company header, page 2",
      "Signatures, page 2",
      "Page footer, page 2",
      "Page footer, page 2",
    ]);
    expect(onSelect).toHaveBeenCalledWith(
      { rowId: "row_items", blockId: "items_table_1" },
      "keyboard",
    );
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(region("Signatures, page 2"));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(region("Company header, page 1"));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(region("Page footer, page 2"));
  });

  it("opens the inspector on Enter", async () => {
    const user = userEvent.setup();
    const onOpenInspector = vi.fn();
    render(<Harness onOpenInspector={onOpenInspector} />);
    act(() => region("Totals, page 1").focus());
    await user.keyboard("{Enter}");
    expect(onOpenInspector).toHaveBeenCalledTimes(1);
    expect(region("Totals, page 1")).toHaveAttribute("aria-pressed", "true");
  });

  it("deletes, duplicates and moves the row with the editor's own commands", async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    render(<Harness commands={commands} />);
    act(() => region("Item table, page 1").focus());
    await user.keyboard("{Delete}");
    expect(commands.removeRow).toHaveBeenCalledWith("row_items");
    await user.keyboard("{Control>}d{/Control}");
    expect(commands.duplicateRow).toHaveBeenCalledWith("row_items");
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(commands.moveRow).toHaveBeenLastCalledWith("row_items", -1);
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(commands.moveRow).toHaveBeenLastCalledWith("row_items", 1);
    // Alt+arrows move the row, they do not walk to a neighbour.
    expect(document.activeElement).toBe(region("Item table, page 1"));
  });

  it("does nothing from the page footer, and does not let the selected row be deleted from there", async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    const outer = vi.fn();
    render(
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions
      <div onKeyDown={(event) => outer(event.defaultPrevented)}>
        <Harness
          commands={commands}
          initial={{ rowId: "row_items", blockId: "items_table_1" }}
        />
      </div>,
    );
    act(() => region("Page footer, page 1").focus());
    await user.keyboard("{Delete}");
    expect(commands.removeRow).not.toHaveBeenCalled();
    expect(outer).toHaveBeenLastCalledWith(true);
  });

  it("changes nothing on a read-only template", async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    render(<Harness commands={commands} readOnly />);
    act(() => region("Item table, page 1").focus());
    await user.keyboard("{Delete}");
    expect(commands.removeRow).not.toHaveBeenCalled();
    expect(screen.queryByRole("toolbar", { name: "Block actions" })).toBeNull();
  });

  it("moves focus onto the new selection after a keyboard command, once its region exists", async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    const model = modelOf(schema);
    const props = { ...baseProps, model, commands };
    const { rerender } = render(
      <PageView
        {...props}
        selection={{ rowId: "row_items", blockId: "items_table_1" }}
      />,
    );
    act(() => region("Item table, page 1").focus());
    await user.keyboard("{Delete}");
    // The editor selected the next row; focus follows to its first block.
    rerender(
      <PageView {...props} selection={{ rowId: "row_totals", blockId: null }} />,
    );
    expect(document.activeElement).toBe(region("Payment terms, page 1"));
  });
});

describe("double-click", () => {
  it("starts editing a text block and leaves other blocks alone", async () => {
    const user = userEvent.setup();
    const onEditBlock = vi.fn();
    render(<Harness onEditBlock={onEditBlock} />);
    await user.dblClick(region("Rich text section, page 1"));
    expect(onEditBlock).toHaveBeenCalledWith("rich_text_notes");
    onEditBlock.mockClear();
    await user.dblClick(region("Item table, page 1"));
    expect(onEditBlock).not.toHaveBeenCalled();
  });

  it("does not start editing on a read-only template", async () => {
    const user = userEvent.setup();
    const onEditBlock = vi.fn();
    render(<Harness onEditBlock={onEditBlock} readOnly />);
    await user.dblClick(region("Rich text section, page 1"));
    expect(onEditBlock).not.toHaveBeenCalled();
  });
});

describe("quick actions", () => {
  it("anchors the block actions inside the top right of a tall selected region and calls the shared commands", async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    render(
      <Harness
        commands={commands}
        initial={{ rowId: "row_items", blockId: "items_table_1" }}
      />,
    );
    const bar = screen.getByRole("toolbar", { name: "Block actions" });
    const box = regionBox(find("block", "items_table_1"), ZOOM);
    // The item table is 120px tall at this zoom (at least 90): inside its outline, at the top right, never above it.
    expect(bar.style.top).toBe(`${box.top + 4}px`);
    expect(bar.style.left).toBe(`${box.left + box.width - 176 - 4}px`);
    await user.click(within(bar).getByRole("button", { name: "Duplicate block" }));
    expect(commands.duplicateBlock).toHaveBeenCalledWith("items_table_1");
    await user.click(within(bar).getByRole("button", { name: "Delete block" }));
    expect(commands.removeBlock).toHaveBeenCalledWith("items_table_1");
    await user.click(within(bar).getByRole("button", { name: "Move row up" }));
    expect(commands.moveRow).toHaveBeenCalledWith("row_items", -1);
    await user.click(within(bar).getByRole("button", { name: "Move row down" }));
    expect(commands.moveRow).toHaveBeenCalledWith("row_items", 1);
  });

  it("acts on the row when a row is selected on its own", async () => {
    const user = userEvent.setup();
    const commands = makeCommands();
    render(
      <Harness commands={commands} initial={{ rowId: "row_notes", blockId: null }} />,
    );
    const bar = screen.getByRole("toolbar", { name: "Row actions" });
    await user.click(within(bar).getByRole("button", { name: "Delete row" }));
    expect(commands.removeRow).toHaveBeenCalledWith("row_notes");
    await user.click(within(bar).getByRole("button", { name: "Duplicate row" }));
    expect(commands.duplicateRow).toHaveBeenCalledWith("row_notes");
  });

  it("never covers the block above: a short full-width region gets the bar level with its own top, at the page's right edge", () => {
    const layout = layoutOf(schema);
    const items = layout.regions.find((entry) => entry.kind === "block" && entry.id === "items_table_1")!;
    items.h = 40; // 60px: under 90, and no room beside it on the page
    const model = modelOf(schema);
    model.shown = { ...model.shown!, layout };
    render(
      <Harness
        model={model}
        commands={makeCommands()}
        initial={{ rowId: "row_items", blockId: "items_table_1" }}
      />,
    );
    const bar = screen.getByRole("toolbar", { name: "Block actions" });
    const box = regionBox(items, ZOOM);
    expect(Number.parseFloat(bar.style.top)).toBeGreaterThanOrEqual(box.top);
    expect(bar.style.top).toBe(`${box.top}px`);
  });

  it("docks the bar beside a short region when the page has room on its right", () => {
    const layout = layoutOf(schema);
    const items = layout.regions.find((entry) => entry.kind === "block" && entry.id === "items_table_1")!;
    items.h = 40;
    items.w = 200; // 300px wide: room on the right
    const model = modelOf(schema);
    model.shown = { ...model.shown!, layout };
    render(
      <Harness
        model={model}
        commands={makeCommands()}
        initial={{ rowId: "row_items", blockId: "items_table_1" }}
      />,
    );
    const bar = screen.getByRole("toolbar", { name: "Block actions" });
    const box = regionBox(items, ZOOM);
    expect(bar.style.left).toBe(`${box.left + box.width + 4}px`);
    expect(bar.style.top).toBe(`${box.top}px`);
  });
});

describe("zoom", () => {
  /** requestAnimationFrame that runs only when told to: the frames of a wheel burst. */
  function manualFrames() {
    const queue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      queue.push(callback);
      return queue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      queue[id - 1] = () => undefined;
    });
    return {
      pending: () => queue.length,
      run: () => {
        const batch = queue.splice(0);
        act(() => batch.forEach((callback) => callback(0)));
      },
    };
  }

  it("steps the zoom on Ctrl+wheel only, one summed step count per animation frame", () => {
    const frames = manualFrames();
    const onZoomStep = vi.fn();
    render(<Harness onZoomStep={onZoomStep} />);
    const view = screen.getByTestId("page-view");
    fireEvent.wheel(view, { deltaY: -100 });
    expect(frames.pending()).toBe(0);
    fireEvent.wheel(view, { deltaY: -100, ctrlKey: true });
    // Nothing is applied until the frame.
    expect(onZoomStep).not.toHaveBeenCalled();
    frames.run();
    expect(onZoomStep).toHaveBeenLastCalledWith(1);
    fireEvent.wheel(view, { deltaY: 100, ctrlKey: true });
    frames.run();
    expect(onZoomStep).toHaveBeenLastCalledWith(-1);
  });

  it("accumulates a burst of Ctrl+wheel ticks inside one frame and applies the sum once", () => {
    const frames = manualFrames();
    const onZoomStep = vi.fn();
    render(<Harness onZoomStep={onZoomStep} />);
    const view = screen.getByTestId("page-view");
    for (let tick = 0; tick < 5; tick += 1)
      fireEvent.wheel(view, { deltaY: -40, ctrlKey: true });
    fireEvent.wheel(view, { deltaY: 40, ctrlKey: true });
    // One frame was asked for, however many ticks came.
    expect(frames.pending()).toBe(1);
    expect(onZoomStep).not.toHaveBeenCalled();
    frames.run();
    expect(onZoomStep).toHaveBeenCalledTimes(1);
    expect(onZoomStep).toHaveBeenCalledWith(4);
    // The next burst starts from zero, and a burst that cancels out asks for nothing.
    fireEvent.wheel(view, { deltaY: -40, ctrlKey: true });
    fireEvent.wheel(view, { deltaY: 40, ctrlKey: true });
    frames.run();
    expect(onZoomStep).toHaveBeenCalledTimes(1);
  });

  it("drops a pending frame when the view goes away", () => {
    const frames = manualFrames();
    const onZoomStep = vi.fn();
    const { unmount } = render(<Harness onZoomStep={onZoomStep} />);
    fireEvent.wheel(screen.getByTestId("page-view"), { deltaY: -40, ctrlKey: true });
    unmount();
    expect(window.cancelAnimationFrame).toHaveBeenCalled();
    frames.run();
    expect(onZoomStep).not.toHaveBeenCalled();
  });
});

describe("while a newer drawing is on its way", () => {
  const bitmapOf = (frame: HTMLElement) => frame.querySelector("[data-fake-page]");

  it("keeps the previous pages mounted, swaps them for the new ones together, and says it is updating", () => {
    const first = modelOf(schema);
    const { rerender } = render(<PageView {...baseProps} model={first} />);
    const old = bitmapOf(frameOf(0));
    expect(old).toHaveAttribute("data-fake-page", "a-0");
    rerender(<PageView {...baseProps} model={{ ...first, updating: true }} />);
    expect(bitmapOf(frameOf(0))).toBe(old);
    expect(screen.getByRole("status")).toHaveTextContent("Updating the pages");
    expect(region("Item table, page 1")).toBeInTheDocument();

    const next = modelOf(schema);
    next.shown = {
      ...next.shown!,
      id: "r2",
      pages: next.shown!.pages.map((_, index) => fakeImage(index, "b")),
    };
    rerender(<PageView {...baseProps} model={next} />);
    expect(bitmapOf(frameOf(0))).toHaveAttribute("data-fake-page", "b-0");
    expect(bitmapOf(frameOf(1))).toHaveAttribute("data-fake-page", "b-1");
    expect(document.querySelectorAll("[data-fake-page^='a-']")).toHaveLength(0);
  });

  it("keeps the last good pages and offers Try again when a drawing fails", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(
      <Harness
        model={modelOf(schema, { error: "The page could not be drawn. Try again.", retry })}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The last pages drawn are shown.");
    expect(region("Item table, page 1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows the error on its own when nothing has been drawn yet", () => {
    render(
      <Harness
        model={modelOf(schema, { shown: null, error: "Could not draw.", loading: false })}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Could not draw.");
    expect(frameOf(0)).toBeInTheDocument();
  });
});

/** jsdom has no layout: page frames are 10000 apart from the top of the screen, rows sit where the report puts them. */
function stubLayout(zoom: number) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    let top = 0;
    let height = 0;
    if (this instanceof HTMLElement && this.classList.contains("page-view-frame")) {
      top = Number(this.dataset.page) * 10_000;
      height = A4.height * zoom;
    } else if (this instanceof HTMLElement && this.dataset.rowRegion !== undefined) {
      const entry = find("row", this.dataset.rowId!);
      top = entry.y * zoom + entry.page * 10_000;
      height = entry.h * zoom;
    }
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 500,
      width: 500,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect;
  });
}

const pointerMove = (y: number) =>
  act(async () => {
    fireEvent.pointerMove(window, { clientX: 100, clientY: y, pointerId: 1, isPrimary: true });
  });
const pressOn = (element: HTMLElement) =>
  fireEvent.pointerDown(element, {
    clientX: 100,
    clientY: 450,
    button: 0,
    isPrimary: true,
    pointerId: 1,
  });

describe("dragging a region to reorder", () => {
  it("draws the insertion line at the nearest row boundary and moves the row on release", async () => {
    stubLayout(1);
    const onMoveRow = vi.fn();
    const onSelect = vi.fn();
    render(<Harness zoom={1} onMoveRow={onMoveRow} onSelect={onSelect} />);
    const items = region("Item table, page 1");
    // The item table is row 3 (y 420 to 500); the boundary above row 2 is drawn at y 310.
    pressOn(items);
    await pointerMove(449); // under the threshold: still a click
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
    await pointerMove(330);
    await pointerMove(311);
    const line = screen.getByTestId("page-drop-line");
    expect(line).toHaveAttribute("data-index", "2");
    expect(line.style.top).toBe("310px");
    expect(items).toHaveAttribute("data-dragging");
    // A browser sends the click in the same task as the release; it is not a selection.
    act(() => {
      fireEvent.pointerUp(window, { clientX: 100, clientY: 311, pointerId: 1, isPrimary: true });
      fireEvent.click(items);
    });
    expect(onMoveRow).toHaveBeenCalledWith(3, 2);
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
    // The click is not a selection of the block under the release, but the moved row is the selection now.
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_items", blockId: null }, "keyboard");
    // The next click is an ordinary one again.
    fireEvent.click(items);
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_items", blockId: "items_table_1" }, "pointer");
  });

  it("shows no line, and moves nothing, when dropping would change nothing", async () => {
    stubLayout(1);
    const onMoveRow = vi.fn();
    render(<Harness zoom={1} onMoveRow={onMoveRow} />);
    pressOn(region("Item table, page 1"));
    await pointerMove(405); // beside the row's own top boundary
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
    await act(async () => {
      fireEvent.pointerUp(window, { pointerId: 1, isPrimary: true });
    });
    expect(onMoveRow).not.toHaveBeenCalled();
  });

  it("cancels on Escape", async () => {
    stubLayout(1);
    const onMoveRow = vi.fn();
    render(<Harness zoom={1} onMoveRow={onMoveRow} />);
    pressOn(region("Item table, page 1"));
    await pointerMove(311);
    expect(screen.getByTestId("page-drop-line")).toBeInTheDocument();
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
    await act(async () => {
      fireEvent.pointerUp(window, { pointerId: 1, isPrimary: true });
    });
    expect(onMoveRow).not.toHaveBeenCalled();
  });

  it("does not drag on a read-only template", async () => {
    stubLayout(1);
    render(<Harness zoom={1} onMoveRow={vi.fn()} readOnly />);
    pressOn(region("Item table, page 1"));
    await pointerMove(311);
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
  });
});

describe("dropping a block from the palette", () => {
  it("draws the same insertion line over the page and adds the block at it", async () => {
    stubLayout(1);
    const onPaletteDrop = vi.fn();
    render(
      <StudioDndProvider
        schema={schema}
        onMoveRow={() => undefined}
        onPaletteDrop={onPaletteDrop}
      >
        <AddPanel
          readOnly={false}
          insertAt={null}
          rowCount={schema.rows.length}
          hasSelectedRow={false}
          onAdd={() => undefined}
          onPageBreak={() => undefined}
          onCancelInsert={() => undefined}
        />
        <Harness zoom={1} />
      </StudioDndProvider>,
    );
    const item = screen.getByRole("button", { name: /^Divider/ });
    fireEvent.pointerDown(item, { clientX: 5, clientY: 5, button: 0, isPrimary: true, pointerId: 1 });
    await act(async () => {
      fireEvent.pointerMove(document, { clientX: 60, clientY: 150, pointerId: 1, isPrimary: true });
    });
    // Over the lower half of row 1 (y 220 to 300): the block lands below it, at boundary 2 (y 310).
    await act(async () => {
      fireEvent.pointerMove(document, { clientX: 60, clientY: 290, pointerId: 1, isPrimary: true });
    });
    const line = screen.getByTestId("page-drop-line");
    expect(line).toHaveAttribute("data-index", "2");
    expect(line.style.top).toBe("310px");
    await act(async () => {
      fireEvent.pointerUp(document, { clientX: 60, clientY: 290, pointerId: 1, isPrimary: true });
    });
    expect(onPaletteDrop).toHaveBeenCalledWith({ kind: "block", type: "divider" }, 2);
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
  });
});
