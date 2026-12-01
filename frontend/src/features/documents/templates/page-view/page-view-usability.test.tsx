import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  A4,
  layoutOf,
  modelOf,
} from "../../../../test/page-view-fixtures";
import { AddPanel } from "../studio/add-panel";
import type { RowCommands } from "../studio/row-commands";
import { NO_SELECTION, type StudioSelection } from "../studio/studio-actions";
import { StudioDndProvider } from "../studio/studio-dnd";
import { createDefaultTemplateSchema } from "../types/template-schema";
import { PageView, type PageViewProps } from "./page-view";
import { PageViewToolbar } from "./page-view-toolbar";
import { regionBox } from "./geometry";
import type { PageViewModel } from "./use-page-view";

/**
 * The page view's usability fixes: footer, names, table rows, pending states, scroll-linked page number, touch targets and
 * docking, error banner, restored focus, and where a palette drop lands. Zoom steps, hit padding maths and placement maths are
 * unit tested in geometry.test.ts; the wheel and drag basics in page-view.test.tsx.
 */

const schema = createDefaultTemplateSchema("quote");
const ZOOM = 1.5;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  window.matchMedia = originalMatchMedia;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.matchMedia = originalMatchMedia;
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

const baseProps = {
  schema,
  selection: NO_SELECTION,
  onSelect: () => undefined,
  zoom: ZOOM,
};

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

const byName = (name: string) => screen.getByRole("button", { name });
const frameOf = (page: number) =>
  document.querySelector<HTMLElement>(`.page-view-frame[data-page="${page}"]`)!;
const regionById = (kind: string, id: string) =>
  document.querySelector<HTMLElement>(
    `[data-region-kind="${kind}"][data-region-id="${id}"]`,
  )!;
const css = readFileSync(
  join(process.cwd(), "src/features/documents/templates/page-view/page-view.css"),
  "utf8",
);
/** The declarations of the first rule of `css` whose selector list contains `selector`. */
function rule(selector: string, scope = css): string {
  const at = scope.indexOf(selector);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return scope.slice(scope.indexOf("{", at) + 1, scope.indexOf("}", at));
}

describe("the page footer (D6)", () => {
  it("opens the page settings on click, Enter and Space, announces them, and selects nothing", async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();
    const onOpenInspector = vi.fn();
    const onSelect = vi.fn();
    const announce = vi.fn();
    render(
      <Harness
        onOpenDocument={onOpenDocument}
        onOpenInspector={onOpenInspector}
        onSelect={onSelect}
        announce={announce}
      />,
    );
    const footer = byName("Page footer, page 1");
    await user.click(footer);
    expect(onOpenDocument).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenLastCalledWith("Page settings");
    act(() => footer.focus());
    await user.keyboard("{Enter}");
    expect(onOpenDocument).toHaveBeenCalledTimes(2);
    await user.keyboard(" ");
    expect(onOpenDocument).toHaveBeenCalledTimes(3);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenInspector).not.toHaveBeenCalled();
    // It is still a labelled tab stop, and it is not a toggle (nothing to press).
    expect(footer).toHaveAttribute("tabindex", "0");
    expect(footer).not.toHaveAttribute("aria-pressed");
  });

  it("works on a read-only template too (only looking at the settings)", async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();
    render(<Harness readOnly onOpenDocument={onOpenDocument} />);
    await user.click(byName("Page footer, page 2"));
    expect(onOpenDocument).toHaveBeenCalledTimes(1);
  });
});

describe("region names (D7)", () => {
  it("gives every region a different name that says its block, row and page", () => {
    render(<Harness initial={{ rowId: "row_items", blockId: "items_table_1" }} />);
    const names = screen
      .getAllByRole("button", { name: /, page \d/ })
      .map((element) => element.getAttribute("aria-label")!);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Item table, row 4, page 1");
    expect(names).toContain("Company header, row 1, page 1");
    expect(names).toContain("Company header, row 1, page 2");
    expect(names).toContain("Page footer, page 1");
    expect(names).toContain("Page footer, page 2");
    expect(names).toContain("Item table, row 4, table row 2, page 1");
    // The two blocks of one row are told apart by label, so no column is needed.
    expect(names).toContain("Party card, row 3, page 1");
    expect(names).toContain("Key-value grid, row 3, page 1");
  });

  it("keeps the hover tag short: the block's name only", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const items = byName("Item table, row 4, page 1");
    await user.hover(items);
    expect(within(items).getByText("Item table")).toBeInTheDocument();
    expect(items.querySelector(".page-region-tag")?.textContent).toBe("Item table");
  });
});

describe("a selected table (D8)", () => {
  it("outlines only the table; its printed rows are not selected, only marked as part of it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(byName("Item table, row 4, page 1"));
    const selected = document.querySelectorAll(".page-region[data-selected]");
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveAttribute("data-region-kind", "block");
    const rows = document.querySelectorAll<HTMLElement>('[data-region-kind="table_row"]');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).not.toHaveAttribute("data-selected");
      expect(row).toHaveAttribute("data-in-selected-table");
    }
  });

  it("shows a subtle row number on hover of a table row, and nothing before", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ rowId: "row_items", blockId: "items_table_1" }} />);
    const rows = document.querySelectorAll<HTMLElement>('[data-region-kind="table_row"]');
    expect(rows[1]!.querySelector(".page-region-tag")).toBeNull();
    await user.hover(rows[1]!);
    expect(rows[1]).toHaveAttribute("data-hovered");
    expect(rows[1]!.querySelector(".page-region-tag")?.textContent).toBe("Row 2");
    await user.unhover(rows[1]!);
    expect(rows[1]!.querySelector(".page-region-tag")).toBeNull();
  });

  it("styles the printed rows with a light highlight and no outline, and puts the tag inside the region", () => {
    const hover = rule('.page-region[data-region-kind="table_row"]:hover');
    expect(hover).toMatch(/outline:\s*none/);
    expect(hover).toMatch(/background:/);
    const tag = rule(".page-region-tag {");
    expect(tag).toMatch(/inset-block-start:\s*0/);
    expect(tag).not.toMatch(/inset-block-end:\s*100%/);
    // The solid 2px outline belongs to data-selected, which a table row never has.
    expect(rule(".page-region[data-selected],")).toMatch(/outline:\s*2px solid/);
  });
});

describe("rows that are still being drawn (D2)", () => {
  const bothEdits = (extra: Partial<PageViewModel> & { pendingIds?: Set<string>; stale?: boolean }) =>
    ({ ...modelOf(schema), ...extra }) as PageViewModel;

  it("shows nothing pending when the model has no such fields", () => {
    render(<PageView {...baseProps} model={modelOf(schema)} />);
    expect(document.querySelector("[data-pending]")).toBeNull();
    expect(screen.queryByTestId("page-pending-ghost")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("dims a removed row's regions, takes them out of the walk and does not let them be clicked", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const reduced = { ...schema, rows: schema.rows.filter((row) => row.id !== "row_notes") };
    render(
      <PageView
        {...baseProps}
        schema={reduced}
        onSelect={onSelect}
        model={bothEdits({ pendingIds: new Set(["row_notes", "rich_text_notes"]) })}
      />,
    );
    const block = regionById("block", "rich_text_notes");
    expect(block).toHaveAttribute("data-pending", "removed");
    expect(block).toHaveAttribute("aria-disabled", "true");
    expect(block).toHaveAttribute("tabindex", "-1");
    expect(block).not.toHaveAttribute("data-region-focusable");
    expect(document.querySelector('[data-row-region][data-row-id="row_notes"]')).toHaveAttribute(
      "data-pending",
      "removed",
    );
    await user.click(block);
    fireEvent.click(document.querySelector('[data-row-region][data-row-id="row_notes"]')!);
    expect(onSelect).not.toHaveBeenCalled();
    // The others are untouched.
    expect(regionById("block", "items_table_1")).not.toHaveAttribute("data-pending");
    // The stylesheet strikes it through and ignores the pointer.
    expect(rule('.page-region[data-pending="removed"],')).toMatch(/pointer-events:\s*none/);
    expect(rule('.page-region[data-pending="removed"] {')).toMatch(/linear-gradient/);
  });

  it("walks past a removed region with the arrow keys", async () => {
    const user = userEvent.setup();
    const reduced = { ...schema, rows: schema.rows.filter((row) => row.id !== "row_notes") };
    render(
      <PageView
        {...baseProps}
        schema={reduced}
        model={bothEdits({ pendingIds: new Set(["row_notes", "rich_text_notes"]) })}
      />,
    );
    act(() => byName("Totals, row 5, page 1").focus());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(byName("Page footer, page 1"));
  });

  it("shows a dashed ghost at the drop line for a row the pages do not have yet", () => {
    const row = schema.rows[5]!;
    const added = {
      ...schema,
      rows: [...schema.rows.slice(0, 5), { ...row, id: "row_new" }, ...schema.rows.slice(5)],
    };
    render(
      <PageView
        {...baseProps}
        schema={added}
        model={bothEdits({ pendingIds: new Set(["row_new"]) })}
      />,
    );
    const ghost = screen.getByTestId("page-pending-ghost");
    expect(ghost).toHaveAttribute("data-row-id", "row_new");
    // It is named (not hidden), so a screen reader knows a block is on its way.
    expect(ghost).toHaveAttribute("role", "img");
    expect(ghost).toHaveAccessibleName("New block (adding)");
    // Halfway through the gap between totals (ends at 600) and notes (starts at 620), centred on the line.
    expect(ghost.style.top).toBe(`${610 * ZOOM - 14}px`);
    expect(ghost.style.height).toBe("28px");
    expect(rule(".page-region-ghost {")).toMatch(/dashed/);
  });

  it("says it is updating at once when the model is stale, without waiting for a drawing", () => {
    const { rerender } = render(<PageView {...baseProps} model={modelOf(schema)} />);
    expect(screen.getByRole("status")).toHaveTextContent("");
    rerender(<PageView {...baseProps} model={bothEdits({ stale: true })} />);
    expect(screen.getByRole("status")).toHaveTextContent("Updating the pages");
    expect(screen.getByTestId("page-view")).toHaveAttribute("data-updating");
  });
});

describe("the page number follows the scroll (D9)", () => {
  class FakeObserver {
    static all: FakeObserver[] = [];
    observed = new Set<Element>();
    constructor(
      readonly callback: IntersectionObserverCallback,
      readonly init: IntersectionObserverInit | undefined,
    ) {
      FakeObserver.all.push(this);
    }
    observe(element: Element) {
      this.observed.add(element);
    }
    unobserve(element: Element) {
      this.observed.delete(element);
    }
    disconnect() {
      this.observed.clear();
    }
    /** The visible height (CSS pixels) of each page, by page number from 0. */
    emit(heights: number[]) {
      const entries = [...this.observed].map((target) => {
        const height = heights[Number((target as HTMLElement).dataset.page)] ?? 0;
        return {
          target,
          isIntersecting: height > 0,
          intersectionRect: { height },
          intersectionRatio: height / 1263,
          boundingClientRect: { height: 1263 },
        } as unknown as IntersectionObserverEntry;
      });
      act(() => this.callback(entries, this as unknown as IntersectionObserver));
    }
  }
  beforeEach(() => {
    FakeObserver.all = [];
    vi.stubGlobal("IntersectionObserver", FakeObserver);
  });

  it("reports the page most in view, when it changes, and never an invisible one", () => {
    const onVisiblePageChange = vi.fn();
    render(
      <div className="studio-canvas-scroll" data-testid="scroller">
        <Harness onVisiblePageChange={onVisiblePageChange} />
      </div>,
    );
    const observer = FakeObserver.all.at(-1)!;
    expect(observer.init?.root).toBe(screen.getByTestId("scroller"));
    expect([...observer.observed]).toEqual([frameOf(0), frameOf(1)]);
    observer.emit([900, 100]);
    expect(onVisiblePageChange).toHaveBeenLastCalledWith(1);
    observer.emit([300, 700]);
    expect(onVisiblePageChange).toHaveBeenLastCalledWith(2);
    expect(onVisiblePageChange).toHaveBeenCalledTimes(2);
    // Still page two on a later report: not reported again.
    observer.emit([200, 800]);
    expect(onVisiblePageChange).toHaveBeenCalledTimes(2);
    // Page two scrolls away entirely.
    observer.emit([500, 0]);
    expect(onVisiblePageChange).toHaveBeenLastCalledWith(1);
    // A tie goes to the earlier page.
    observer.emit([400, 400]);
    expect(onVisiblePageChange).toHaveBeenCalledTimes(3);
    // Nothing visible at all: nothing to say.
    observer.emit([0, 0]);
    expect(onVisiblePageChange).toHaveBeenCalledTimes(3);
  });

  it("stops observing when the view goes away", () => {
    const { unmount } = render(<Harness onVisiblePageChange={vi.fn()} />);
    const observer = FakeObserver.all.at(-1)!;
    expect(observer.observed.size).toBe(2);
    unmount();
    expect(observer.observed.size).toBe(0);
  });

  it("does nothing where there is no IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    expect(() => render(<Harness onVisiblePageChange={vi.fn()} />)).not.toThrow();
  });
});

describe("the toolbar (D3, D5, D9)", () => {
  const toolbar = (props: Partial<Parameters<typeof PageViewToolbar>[0]> = {}) => (
    <PageViewToolbar
      scale={1}
      fitting={false}
      onZoomChange={() => undefined}
      onFit={() => undefined}
      currentPage={1}
      totalPages={3}
      updating={false}
      {...props}
    />
  );

  it("moves to the next round step with + and -, so 100 percent can be reached from a fitted zoom", async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn();
    const { rerender } = render(toolbar({ scale: 0.66, fitting: true, onZoomChange }));
    expect(screen.getByText("66%")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(onZoomChange).toHaveBeenLastCalledWith(0.67);
    await user.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(onZoomChange).toHaveBeenLastCalledWith(0.5);
    const walked: number[] = [];
    let scale = 0.66;
    for (let press = 0; press < 3; press += 1) {
      onZoomChange.mockImplementation((next: number) => {
        scale = next;
      });
      await user.click(screen.getByRole("button", { name: "Zoom in" }));
      walked.push(scale);
      rerender(toolbar({ scale, onZoomChange }));
    }
    expect(walked).toEqual([0.67, 0.75, 0.9]);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(scale).toBe(1);
    expect(screen.getAllByText("90%").length).toBeGreaterThan(0);
  });

  it("has Fit as its own button, pressed while fitting, and enables the buttons by the zoom", async () => {
    const user = userEvent.setup();
    const onFit = vi.fn();
    const { rerender } = render(toolbar({ scale: 0.38, fitting: true, onFit }));
    expect(screen.getByRole("button", { name: "Fit to width" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // A fitted 38 percent (below the old 50 percent minimum) still has somewhere to go on both sides.
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Fit to width" }));
    expect(onFit).toHaveBeenCalledTimes(1);
    rerender(toolbar({ scale: 0.25 }));
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeEnabled();
    // A page fitted below the manual minimum cannot be zoomed out further either.
    rerender(toolbar({ scale: 0.2, fitting: true }));
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    rerender(toolbar({ scale: 2 }));
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeEnabled();
    expect(screen.getByText("200%")).toBeInTheDocument();
  });

  it("makes the page number a button that goes to the next page, when there is one", async () => {
    const user = userEvent.setup();
    const onNextPage = vi.fn();
    const { rerender } = render(toolbar({ currentPage: 2, totalPages: 3, onNextPage }));
    const button = screen.getByRole("button", { name: "Page 2 of 3. Go to the next page" });
    expect(button).toHaveTextContent("Page 2 of 3");
    await user.click(button);
    expect(onNextPage).toHaveBeenCalledTimes(1);
    rerender(toolbar({ currentPage: 1, totalPages: 1, onNextPage }));
    expect(screen.queryByRole("button", { name: /Go to the next page/ })).toBeNull();
    expect(screen.getByText("Page 1 of 1")).toBeInTheDocument();
  });

  it("shows the Updating pill", () => {
    render(toolbar({ updating: true }));
    expect(screen.getByText("Updating…")).toBeInTheDocument();
  });
});

describe("touch targets and the bottom bar (D11, D13)", () => {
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
  const selected = { rowId: "row_items", blockId: "items_table_1" };

  it("docks the four quick actions in a bar below the page on a coarse pointer, not over the pages", async () => {
    pointer(true);
    const user = userEvent.setup();
    const commands = makeCommands();
    render(<Harness commands={commands} initial={selected} />);
    const bar = screen.getByRole("toolbar", { name: "Block actions" });
    expect(bar).toHaveClass("page-region-actions-bar");
    expect(bar.closest(".page-view-overlay")).toBeNull();
    expect(bar.closest(".page-view-frame")).toBeNull();
    expect(bar.style.top).toBe("");
    expect(bar.style.left).toBe("");
    expect(within(bar).getAllByRole("button")).toHaveLength(4);
    expect(screen.getByTestId("page-view")).toHaveAttribute("data-bottom-bar");
    await user.click(within(bar).getByRole("button", { name: "Duplicate block" }));
    expect(commands.duplicateBlock).toHaveBeenCalledWith("items_table_1");
    // One bar in the document, whichever page the selection is on.
    expect(screen.getAllByRole("toolbar", { name: "Block actions" })).toHaveLength(1);
    // The four actions sit in the dock with the row's block chips and the previous / next walk (see page-view-touch.test).
    expect(bar.closest(".page-actions-dock")).toBe(screen.getByTestId("page-actions-dock"));
    // The stylesheet pins the dock above the save bar (the safe area when there is none), with room kept under the pages.
    const dockRule = rule(".page-actions-dock {");
    expect(dockRule).toMatch(/position:\s*fixed/);
    expect(dockRule).toMatch(/inset-block-end:\s*calc\(\s*var\(--studio-save-bar-height,\s*env\(safe-area-inset-bottom/);
    expect(rule(".page-view[data-bottom-bar]")).toMatch(/padding-block-end[^;]*--studio-save-bar-height/);
  });

  it("keeps the floating bar over the page on a fine pointer", () => {
    pointer(false);
    render(<Harness commands={makeCommands()} initial={selected} />);
    const bar = screen.getByRole("toolbar", { name: "Block actions" });
    expect(bar).not.toHaveClass("page-region-actions-bar");
    expect(bar.closest(".page-view-overlay")).not.toBeNull();
    expect(screen.getByTestId("page-view")).not.toHaveAttribute("data-bottom-bar");
  });

  it("shows no bar on a coarse pointer for a read-only template or no selection", () => {
    pointer(true);
    const { unmount } = render(<Harness commands={makeCommands()} readOnly initial={selected} />);
    expect(screen.queryByRole("toolbar", { name: "Block actions" })).toBeNull();
    unmount();
    render(<Harness commands={makeCommands()} />);
    expect(screen.queryByRole("toolbar", { name: /actions/ })).toBeNull();
  });

  it("gives regions under 44px an invisible hit padding that stops at the neighbour, and none to big ones", () => {
    const layout = layoutOf(schema);
    // Make the key-value grid 8pt tall (12px): it needs padding, and the party card beside it is its neighbour.
    const grid = layout.regions.find((entry) => entry.id === "facts_1")!;
    grid.h = 8;
    const model = modelOf(schema);
    model.shown = { ...model.shown!, layout };
    render(<PageView {...baseProps} model={model} />);
    const small = regionById("block", "facts_1");
    expect(small.style.getPropertyValue("--hit-top")).toMatch(/px$/);
    const pad = (name: string) => Number.parseFloat(small.style.getPropertyValue(name));
    // 12px tall: 32px short of 44, split over top and bottom, and 257.5pt (386px) wide: no side padding.
    expect(pad("--hit-top") + pad("--hit-bottom")).toBeCloseTo(32, 1);
    expect(pad("--hit-left") + pad("--hit-right")).toBe(0);
    // The padded area never reaches the region above's bottom edge (the midpoint rule).
    const above = regionBox(layout.regions.find((entry) => entry.id === "doc_title_1" || entry.kind === "title")!, ZOOM);
    const own = regionBox(grid, ZOOM);
    expect(own.top - pad("--hit-top")).toBeGreaterThanOrEqual(above.top + above.height);
    // A 120px region needs none.
    expect(regionById("block", "items_table_1").style.getPropertyValue("--hit-top")).toBe("");
    // The padding is drawn by a ::before on coarse pointers only.
    const coarse = css.slice(css.indexOf("@media (pointer: coarse)"));
    expect(rule(".page-region::before", coarse)).toMatch(/--hit-top/);
  });
});

describe("the error banner (D12)", () => {
  it("floats over the pages, in a pinned layer of its own, keeping the alert role and Try again", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const withError = modelOf(schema, { error: "The page could not be drawn. Try again.", retry });
    const { rerender } = render(<PageView {...baseProps} model={modelOf(schema)} />);
    const before = [frameOf(0).style.width, frameOf(0).style.height];
    rerender(<PageView {...baseProps} model={withError} />);
    const layer = screen.getByTestId("page-view-alert");
    expect(layer).toHaveClass("page-view-alerts");
    expect(within(layer).getByRole("alert")).toHaveTextContent("The last pages drawn are shown.");
    // The frames are exactly as they were (the layer is out of the flow: see its rule below).
    expect([frameOf(0).style.width, frameOf(0).style.height]).toEqual(before);
    await user.click(within(layer).getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    const layerRule = rule(".page-view-alerts {");
    expect(layerRule).toMatch(/position:\s*absolute/);
    expect(layerRule).toMatch(/z-index:/);
    expect(layerRule).toMatch(/pointer-events:\s*none/);
    const alertRule = rule(".page-view-alerts > .inline-alert");
    expect(alertRule).toMatch(/position:\s*sticky/);
    expect(alertRule).toMatch(/top:/);
    expect(alertRule).toMatch(/pointer-events:\s*auto/);
  });
});

describe("focus after a selection is restored (D13)", () => {
  it("moves focus to the restored block's region when the editor asks, once the region exists", () => {
    const model = modelOf(schema);
    const props = { ...baseProps, model, commands: makeCommands() };
    const items = { rowId: "row_items", blockId: "items_table_1" };
    const { rerender } = render(<PageView {...props} selection={items} focusToken={0} />);
    expect(document.activeElement).toBe(document.body);
    rerender(<PageView {...props} selection={items} focusToken={1} />);
    expect(document.activeElement).toBe(byName("Item table, row 4, page 1"));
    // Another render does not steal the focus back.
    act(() => byName("Totals, row 5, page 1").focus());
    rerender(<PageView {...props} selection={items} focusToken={1} />);
    expect(document.activeElement).toBe(byName("Totals, row 5, page 1"));
  });

  it("waits for the region of a block the pages do not show yet", () => {
    const shortLayout = layoutOf(schema);
    shortLayout.regions = shortLayout.regions.filter((entry) => entry.id !== "items_table_1");
    const model = modelOf(schema);
    const later = { ...model, shown: { ...model.shown!, layout: shortLayout } };
    const items = { rowId: "row_items", blockId: "items_table_1" };
    const props = { ...baseProps, commands: makeCommands() };
    const { rerender } = render(<PageView {...props} model={later} selection={items} focusToken={0} />);
    rerender(<PageView {...props} model={later} selection={items} focusToken={1} />);
    expect(document.activeElement).toBe(document.body);
    rerender(<PageView {...props} model={model} selection={items} focusToken={1} />);
    expect(document.activeElement).toBe(byName("Item table, row 4, page 1"));
  });
});

/** jsdom has no layout: frames are 10000 apart, the page view fills the screen, rows sit where the report puts them. */
function stubLayout(zoom: number) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
    this: Element,
  ) {
    let top = 0;
    let height = 0;
    if (this instanceof HTMLElement && this.classList.contains("page-view")) {
      height = 100_000;
    } else if (this instanceof HTMLElement && this.classList.contains("page-view-frame")) {
      top = Number(this.dataset.page) * 10_000;
      height = A4.height * zoom;
    } else if (this instanceof HTMLElement && this.dataset.rowRegion !== undefined) {
      const entry = layoutOf(schema).regions.find(
        (candidate) => candidate.kind === "row" && candidate.id === this.dataset.rowId,
      )!;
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

describe("a palette block dropped after a fast jump (D10)", () => {
  function setup() {
    stubLayout(1);
    const seen: { index: number; pointer: number | null }[] = [];
    const target = { current: null as number | null };
    function Drop() {
      return (
        <StudioDndProvider
          schema={schema}
          onMoveRow={() => undefined}
          onPaletteDrop={(_item, index) => seen.push({ index, pointer: target.current })}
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
          <PageView {...baseProps} model={modelOf(schema)} zoom={1} paletteDropRef={target} />
        </StudioDndProvider>
      );
    }
    render(<Drop />);
    return { seen, target };
  }
  const press = () => {
    const item = screen.getByRole("button", { name: /^Divider/ });
    fireEvent.pointerDown(item, { clientX: 5, clientY: 5, button: 0, isPrimary: true, pointerId: 1 });
  };
  const move = (target: Document | Window, y: number, x = 60) =>
    act(async () => {
      fireEvent.pointerMove(target, { clientX: x, clientY: y, pointerId: 1, isPrimary: true });
    });

  it("takes the row position from the last pointer position, not from the collision that lags behind it", async () => {
    const { seen } = setup();
    press();
    // dnd-kit sees the drag start and the first move, over the lower half of the parties row (y 320 to 400).
    await move(document, 150);
    await move(document, 390);
    expect(screen.getByTestId("page-drop-line")).toHaveAttribute("data-index", "3");
    // Then the pointer jumps straight to the gap between the items table (ends 500) and the totals (starts 520):
    // the drop line follows the pointer even though dnd-kit has not seen the move yet.
    await move(window, 511);
    const line = screen.getByTestId("page-drop-line");
    expect(line).toHaveAttribute("data-index", "4");
    expect(line.style.top).toBe("510px");
    await act(async () => {
      fireEvent.pointerUp(document, { clientX: 60, clientY: 511, pointerId: 1, isPrimary: true });
    });
    expect(seen).toHaveLength(1);
    // dnd-kit's own answer is the stale one; the editor reads the pointer's.
    expect(seen[0]).toEqual({ index: 3, pointer: 4 });
    expect(screen.queryByTestId("page-drop-line")).toBeNull();
  });

  it("gives no pointer position when the release is not over the pages, so the drop uses dnd-kit's own", async () => {
    const { seen } = setup();
    press();
    await move(document, 150);
    await move(document, 390);
    // Released beyond the page view's right edge (over the side panels).
    await move(window, 511, 900);
    await act(async () => {
      fireEvent.pointerUp(document, { clientX: 900, clientY: 511, pointerId: 1, isPrimary: true });
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.pointer).toBeNull();
  });

  it("forgets the position once the drag is over", async () => {
    const { seen, target } = setup();
    press();
    await move(document, 150);
    await move(document, 390);
    await act(async () => {
      fireEvent.pointerUp(document, { clientX: 60, clientY: 390, pointerId: 1, isPrimary: true });
    });
    expect(seen[0]!.pointer).toBe(3);
    expect(target.current).toBeNull();
  });
});
