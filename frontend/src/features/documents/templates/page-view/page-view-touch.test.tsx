import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { modelOf } from "../../../../test/page-view-fixtures";
import type { RowCommands } from "../studio/row-commands";
import { NO_SELECTION, type StudioSelection } from "../studio/studio-actions";
import { createDefaultTemplateSchema } from "../types/template-schema";
import { blockLabel } from "../studio/block-catalog";
import { PageView, type PageViewProps } from "./page-view";
import { PageViewToolbar } from "./page-view-toolbar";
import { chipNames } from "./touch-bar";
import type { PageViewModel } from "./use-page-view";

/**
 * Round two of the page view on a phone and a small window: the touch bar sits above the editor's save bar, a tap on a
 * block no finger can hit alone selects its row (with chips for the row's blocks and a previous / next walk), the
 * "Update failed" pill, the names of regions that are going away or coming, and the panel toggles of the toolbar.
 */

const schema = createDefaultTemplateSchema("quote");
const originalMatchMedia = window.matchMedia;
const originalObserver = globalThis.ResizeObserver;
/** The fit zoom of a phone: every block is 80pt * 0.4 = 32px tall, 8px apart: no padding can make them 44px. */
const PHONE_ZOOM = 0.4;

beforeEach(() => {
  window.matchMedia = originalMatchMedia;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
  globalThis.ResizeObserver = originalObserver;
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
      zoom={PHONE_ZOOM}
      commands={makeCommands()}
      {...props}
      selection={selection}
      onSelect={(next, via) => {
        setSelection(next);
        props.onSelect?.(next, via);
      }}
    />
  );
}

const regionById = (kind: string, id: string) =>
  document.querySelector<HTMLElement>(`[data-region-kind="${kind}"][data-region-id="${id}"]`)!;
const chips = () => screen.queryByRole("group", { name: "Blocks in this row" });
const css = readFileSync(
  join(process.cwd(), "src/features/documents/templates/page-view/page-view.css"),
  "utf8",
);
const shellCss = readFileSync(
  join(process.cwd(), "src/features/documents/templates/studio/studio-shell.css"),
  "utf8",
);
function rule(selector: string, scope = css): string {
  const at = scope.indexOf(selector);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return scope.slice(scope.indexOf("{", at) + 1, scope.indexOf("}", at));
}

/** A ResizeObserver whose callbacks the test fires (jsdom has no layout). */
function stubObserver() {
  const live = new Set<{ element: Element; callback: () => void }>();
  globalThis.ResizeObserver = class {
    private readonly mine: Array<{ element: Element; callback: () => void }> = [];
    constructor(private readonly callback: () => void) {}
    observe(element: Element) {
      const entry = { element, callback: this.callback };
      this.mine.push(entry);
      live.add(entry);
    }
    unobserve() {}
    disconnect() {
      for (const entry of this.mine) live.delete(entry);
    }
  } as unknown as typeof ResizeObserver;
  return { fire: () => act(() => [...live].forEach((entry) => entry.callback())) };
}

describe("the touch bar above the save bar (D1)", () => {
  /** The editor's page: the page view and the sticky save bar are in one form. */
  function InForm() {
    return (
      <form>
        <Harness initial={{ rowId: "row_items", blockId: "items_table_1" }} />
        <div className="form-actions">save bar</div>
      </form>
    );
  }
  const heights = (save: number, dock: number) =>
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.classList.contains("form-actions")
        ? save
        : this.classList.contains("page-actions-dock")
          ? dock
          : 0;
      return { height, width: 375, top: 0, left: 0, right: 375, bottom: height, x: 0, y: 0, toJSON: () => ({}) };
    });

  it("measures the save bar and the dock, and offsets the dock and the page's bottom room by them", () => {
    pointer(true);
    const observer = stubObserver();
    heights(72, 140);
    render(<InForm />);
    observer.fire();
    const view = screen.getByTestId("page-view");
    expect(view.style.getPropertyValue("--studio-save-bar-height")).toBe("72px");
    expect(view.style.getPropertyValue("--page-actions-height")).toBe("140px");
    // The dock is inside the page view, so it reads the variables; the stylesheet puts it above the save bar.
    expect(screen.getByTestId("page-actions-dock").closest(".page-view")).toBe(view);
    expect(rule(".page-actions-dock {")).toMatch(/inset-block-end:\s*calc\(\s*var\(--studio-save-bar-height/);
    expect(rule(".page-actions-dock {")).toMatch(/var\(--studio-save-bar-rest, 0px\)/);
    // The save bar is z-index 20 and the dock 10: they never overlap, because the dock is lifted by the save bar's height.
    expect(rule(".page-actions-dock {")).toMatch(/z-index:\s*var\(--z-sticky\)/);
    const room = rule(".page-view[data-bottom-bar]");
    expect(room).toMatch(/--page-actions-height/);
    expect(room).toMatch(/--studio-save-bar-height/);
  });

  it("rides on the save bar's actual top edge: scrolled to the very end the bar rests above the screen's edge and the dock lifts by that room", () => {
    pointer(true);
    const observer = stubObserver();
    // A 600px screen. The bar (72px) is stuck at the bottom (bottom edge 600) until the page is scrolled to its end, where
    // it rests 40px above it (bottom edge 560).
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 600 });
    let barBottom = 600;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const isBar = this.classList.contains("form-actions");
      const height = isBar ? 72 : this.classList.contains("page-actions-dock") ? 100 : 0;
      const bottom = isBar ? barBottom : height;
      return { height, width: 375, top: bottom - height, left: 0, right: 375, bottom, x: 0, y: 0, toJSON: () => ({}) };
    });
    try {
      render(<InForm />);
      observer.fire();
      const view = screen.getByTestId("page-view");
      expect(view.style.getPropertyValue("--studio-save-bar-rest")).toBe("");
      barBottom = 560;
      act(() => {
        window.dispatchEvent(new Event("scroll"));
      });
      expect(view.style.getPropertyValue("--studio-save-bar-rest")).toBe("40px");
      expect(view.style.getPropertyValue("--studio-save-bar-height")).toBe("72px");
      barBottom = 600;
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(view.style.getPropertyValue("--studio-save-bar-rest")).toBe("");
    } finally {
      Reflect.deleteProperty(document.documentElement, "clientHeight");
    }
  });

  it("follows the save bar when it changes size, and sets nothing where there is none", () => {
    pointer(true);
    const observer = stubObserver();
    const spy = heights(72, 100);
    const { unmount } = render(<InForm />);
    observer.fire();
    const view = () => screen.getByTestId("page-view");
    expect(view().style.getPropertyValue("--studio-save-bar-height")).toBe("72px");
    spy.mockRestore();
    heights(56, 100);
    observer.fire();
    expect(view().style.getPropertyValue("--studio-save-bar-height")).toBe("56px");
    unmount();
    // Not in a form with a save bar (a story, a test): the variable is left unset, the CSS falls back to the safe area.
    render(<Harness initial={{ rowId: "row_items", blockId: "items_table_1" }} />);
    observer.fire();
    expect(screen.getByTestId("page-view").style.getPropertyValue("--studio-save-bar-height")).toBe("");
    expect(rule(".page-actions-dock {")).toMatch(/env\(safe-area-inset-bottom/);
  });

  it("has no dock (and no variables) on a fine pointer", () => {
    pointer(false);
    const observer = stubObserver();
    heights(72, 100);
    render(<InForm />);
    observer.fire();
    expect(screen.queryByTestId("page-actions-dock")).toBeNull();
    expect(screen.getByTestId("page-view").getAttribute("style") ?? "").not.toMatch(/save-bar/);
  });
});

describe("selecting on a phone (D2)", () => {
  it("selects the ROW when a block's touch target is under 44px, and lists the row's blocks as chips", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await user.click(regionById("block", "facts_1"));
    expect(onSelect).toHaveBeenCalledWith({ rowId: "row_parties", blockId: null }, "keyboard");
    const group = chips()!;
    expect(group).toBeInTheDocument();
    const names = within(group).getAllByRole("button").map((button) => button.textContent);
    expect(names).toEqual([blockLabel("party_card"), blockLabel("key_value_grid")]);
    // Nothing is selected inside the row yet; the row's own outline is the selection.
    for (const chip of within(group).getAllByRole("button")) expect(chip).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector('[data-row-region][data-row-id="row_parties"]')).toHaveAttribute("data-selected");
  });

  it("selects a block from its chip, and a second tap on the chip opens the inspector like a tap on a selected block", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const announce = vi.fn();
    render(<Harness onSelect={onSelect} announce={announce} initial={{ rowId: "row_parties", blockId: null }} />);
    const grid = within(chips()!).getByRole("button", { name: blockLabel("key_value_grid") });
    await user.click(grid);
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_parties", blockId: "facts_1" }, "keyboard");
    expect(announce).toHaveBeenLastCalledWith(`${blockLabel("key_value_grid")} selected.`);
    expect(grid).toHaveAttribute("aria-pressed", "true");
    expect(within(chips()!).getByRole("button", { name: blockLabel("party_card") })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await user.click(grid);
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_parties", blockId: "facts_1" }, "pointer");
  });

  it("gives two blocks of the same type in one row different chip names (their position)", () => {
    pointer(true);
    const twin = structuredClone(schema);
    const row = twin.rows.find((candidate) => candidate.id === "row_parties")!;
    const party = row.columns.find((column) => column.block.type === "party_card")!;
    row.columns = [
      party,
      { ...structuredClone(party), id: "col_twin", block: { ...structuredClone(party.block), id: "party_twin" } },
    ];
    render(<Harness schema={twin} initial={{ rowId: "row_parties", blockId: null }} />);
    const names = within(chips()!).getAllByRole("button").map((button) => button.textContent);
    expect(names).toEqual([`${blockLabel("party_card")} (left)`, `${blockLabel("party_card")} (right)`]);
    expect(new Set(names).size).toBe(2);
  });

  it("names chips by position only where a name repeats", () => {
    expect(chipNames(["Party card", "Details"])).toEqual(["Party card", "Details"]);
    expect(chipNames(["A", "A", "B"])).toEqual(["A (left)", "A (middle)", "B"]);
    expect(chipNames(["A", "B", "A"])).toEqual(["A (left)", "B", "A (right)"]);
    expect(chipNames(["A", "A", "A", "A"])).toEqual(["A (column 1)", "A (column 2)", "A (column 3)", "A (column 4)"]);
  });

  it("opens the inspector (a pointer select) when the row is tapped again", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} initial={{ rowId: "row_parties", blockId: null }} />);
    await user.click(regionById("block", "facts_1"));
    expect(onSelect).toHaveBeenCalledWith({ rowId: "row_parties", blockId: null }, "pointer");
  });

  it("keeps the 44px chip height and scrolls the chips sideways", () => {
    expect(rule(".page-block-chips {")).toMatch(/overflow-x:\s*auto/);
    expect(rule(".page-block-chips .page-block-chip")).toMatch(/min-height:\s*calc\(var\(--touch-target\) - var\(--space-4\)\)/);
  });

  it("still selects the block itself when its target is big enough", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} zoom={1.5} />);
    await user.click(regionById("block", "items_table_1"));
    expect(onSelect).toHaveBeenCalledWith({ rowId: "row_items", blockId: "items_table_1" }, "pointer");
    // The row's chips are still offered (one block here).
    expect(within(chips()!).getAllByRole("button")).toHaveLength(1);
  });

  it("leaves a fine pointer alone: a click on a small block selects the block, and there are no chips", async () => {
    pointer(false);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await user.click(regionById("block", "facts_1"));
    expect(onSelect).toHaveBeenCalledWith({ rowId: "row_parties", blockId: "facts_1" }, "pointer");
    expect(chips()).toBeNull();
    expect(screen.queryByRole("button", { name: "Next block" })).toBeNull();
  });

  it("does not hand a read-only template's tap to the row (there is nothing to choose among)", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness readOnly onSelect={onSelect} />);
    await user.click(regionById("block", "facts_1"));
    expect(onSelect).toHaveBeenCalledWith({ rowId: "row_parties", blockId: "facts_1" }, "pointer");
    expect(chips()).toBeNull();
  });
});

describe("walking the blocks with Previous and Next (D2)", () => {
  const previous = () => screen.getByRole("button", { name: "Previous block" });
  const next = () => screen.getByRole("button", { name: "Next block" });

  it("walks the blocks in reading order, without opening the inspector or wrapping", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const announce = vi.fn();
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    render(<Harness onSelect={onSelect} announce={announce} initial={{ rowId: "row_items", blockId: "items_table_1" }} />);
    await user.click(previous());
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_parties", blockId: "facts_1" }, "keyboard");
    await user.click(previous());
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_parties", blockId: "party_client" }, "keyboard");
    expect(announce).toHaveBeenLastCalledWith(`${blockLabel("party_card")} selected, row 3.`);
    expect(scrolled).toHaveBeenLastCalledWith({ block: "center" });
    expect(scrolled.mock.contexts.at(-1)).toBe(regionById("block", "party_client"));
    await user.click(next());
    await user.click(next());
    await user.click(next());
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_totals", blockId: "payment_terms_1" }, "keyboard");
    for (const via of onSelect.mock.calls.map((call) => call[1])) expect(via).toBe("keyboard");
  });

  it("stops at the first and the last block", async () => {
    pointer(true);
    const user = userEvent.setup();
    render(<Harness initial={{ rowId: "row_header", blockId: "company_header_1" }} />);
    expect(previous()).toBeDisabled();
    expect(next()).toBeEnabled();
    cleanup();
    render(<Harness initial={{ rowId: "row_signatures", blockId: "signature_matrix_1" }} />);
    expect(next()).toBeDisabled();
    await user.click(previous());
    expect(screen.getByRole("button", { name: "Next block" })).toBeEnabled();
  });

  it("starts from a selected row: Next is its first block, Previous the block before it", async () => {
    pointer(true);
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} initial={{ rowId: "row_parties", blockId: null }} />);
    await user.click(previous());
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_title", blockId: "doc_title_1" }, "keyboard");
    cleanup();
    render(<Harness onSelect={onSelect} initial={{ rowId: "row_parties", blockId: null }} />);
    await user.click(next());
    expect(onSelect).toHaveBeenLastCalledWith({ rowId: "row_parties", blockId: "party_client" }, "keyboard");
  });

  it("is 44px or more and sits in the dock beside the four actions", () => {
    pointer(true);
    render(<Harness initial={{ rowId: "row_items", blockId: "items_table_1" }} />);
    const dock = screen.getByTestId("page-actions-dock");
    expect(within(dock).getByRole("toolbar", { name: "Block actions" })).toBeInTheDocument();
    expect(dock).toContainElement(previous());
    expect(dock).toContainElement(next());
    expect(previous()).toHaveClass("control-icon-sm");
  });
});

describe("the toolbar's pill (D6)", () => {
  const toolbar = (extra: Partial<Parameters<typeof PageViewToolbar>[0]> = {}) => (
    <PageViewToolbar
      scale={1}
      fitting
      onZoomChange={() => undefined}
      onFit={() => undefined}
      currentPage={1}
      totalPages={1}
      updating={false}
      {...extra}
    />
  );

  it("says 'Update failed' instead of 'Updating…' when the last drawing failed, and clears when it is retried", () => {
    const { rerender } = render(toolbar({ updating: true, failed: true }));
    expect(screen.getByText("Update failed")).toBeInTheDocument();
    expect(screen.queryByText("Updating…")).toBeNull();
    rerender(toolbar({ updating: true, failed: false }));
    expect(screen.queryByText("Update failed")).toBeNull();
    expect(screen.getByText("Updating…")).toBeInTheDocument();
    rerender(toolbar({}));
    expect(screen.queryByText("Updating…")).toBeNull();
  });

  it("does not call the page view updating while its drawing has failed", () => {
    const stale = { ...modelOf(schema, { error: "The page could not be drawn." }), stale: true } as PageViewModel;
    render(<PageView schema={schema} model={stale} selection={NO_SELECTION} onSelect={() => undefined} zoom={1} />);
    expect(screen.getByTestId("page-view")).not.toHaveAttribute("data-updating");
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});

describe("names of regions that are going or coming (D7)", () => {
  const removedModel = (extra: object): PageViewModel =>
    ({ ...modelOf(schema), ...extra }) as PageViewModel;
  const reduced = { ...schema, rows: schema.rows.filter((row) => row.id !== "row_notes") };
  const props = { zoom: 1.5, selection: NO_SELECTION, onSelect: () => undefined };

  it("keeps the name a removed block had, with '(removing)' after it", () => {
    const pending = new Set(["row_notes", "rich_text_notes"]);
    const { rerender } = render(<PageView schema={schema} model={removedModel({})} {...props} />);
    const before = regionById("block", "rich_text_notes").getAttribute("aria-label")!;
    expect(before).toMatch(/^Rich text/);
    rerender(<PageView schema={reduced} model={removedModel({ pendingIds: pending })} {...props} />);
    expect(regionById("block", "rich_text_notes")).toHaveAttribute("aria-label", `${before} (removing)`);
    // It is only a name: still inert and out of the tab order.
    expect(regionById("block", "rich_text_notes")).toHaveAttribute("aria-disabled", "true");
    // Once the pages are drawn again the region is gone, and a later block of the same id would be named afresh.
    rerender(<PageView schema={reduced} model={removedModel({ pendingIds: new Set() })} {...props} />);
    expect(regionById("block", "rich_text_notes")).toHaveAttribute("aria-label", "Block, page 1");
  });

  it("falls back to the generic name, still marked '(removing)', when it was never seen alive", () => {
    render(
      <PageView
        schema={reduced}
        model={removedModel({ pendingIds: new Set(["row_notes", "rich_text_notes"]) })}
        {...props}
      />,
    );
    expect(regionById("block", "rich_text_notes")).toHaveAttribute("aria-label", "Block, page 1 (removing)");
  });

  it("names the dashed placeholder of a block that is coming 'New block (adding)'", () => {
    const row = schema.rows[5]!;
    const added = { ...schema, rows: [...schema.rows.slice(0, 5), { ...row, id: "row_new" }, ...schema.rows.slice(5)] };
    render(<PageView schema={added} model={removedModel({ pendingIds: new Set(["row_new"]) })} {...props} />);
    expect(screen.getByRole("img", { name: "New block (adding)" })).toBe(screen.getByTestId("page-pending-ghost"));
  });
});

describe("the toolbar's panel toggles (D13)", () => {
  function panelToolbar(tools: boolean, inspector: boolean) {
    const handlers = {
      onToolsChange: vi.fn(),
      onInspectorChange: vi.fn(),
      onFocusChange: vi.fn(),
    };
    render(
      <PageViewToolbar
        scale={1}
        fitting
        onZoomChange={() => undefined}
        onFit={() => undefined}
        currentPage={1}
        totalPages={1}
        updating={false}
        panels={{ tools, inspector, ...handlers }}
      />,
    );
    return handlers;
  }

  it("has a pressed button per shown panel, and toggles each", async () => {
    const user = userEvent.setup();
    const handlers = panelToolbar(true, false);
    const tools = screen.getByRole("button", { name: "Tools panel" });
    const inspector = screen.getByRole("button", { name: "Inspector panel" });
    expect(tools).toHaveAttribute("aria-pressed", "true");
    expect(inspector).toHaveAttribute("aria-pressed", "false");
    await user.click(tools);
    expect(handlers.onToolsChange).toHaveBeenCalledWith(false);
    await user.click(inspector);
    expect(handlers.onInspectorChange).toHaveBeenCalledWith(true);
  });

  it("turns Focus on while a panel is shown, and off when both are hidden", async () => {
    const user = userEvent.setup();
    const shown = panelToolbar(true, true);
    expect(screen.getByRole("button", { name: "Focus mode" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Focus mode" }));
    expect(shown.onFocusChange).toHaveBeenCalledWith(true);
    cleanup();
    const hidden = panelToolbar(false, false);
    expect(screen.getByRole("button", { name: "Focus mode" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Focus mode" }));
    expect(hidden.onFocusChange).toHaveBeenCalledWith(false);
  });

  it("has no panel buttons without panel controls (a narrow screen has tabs)", () => {
    render(
      <PageViewToolbar
        scale={1}
        fitting
        onZoomChange={() => undefined}
        onFit={() => undefined}
        currentPage={1}
        totalPages={1}
        updating={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "Tools panel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Focus mode" })).toBeNull();
  });

  it("lets the centre pane take the room: columns follow the hidden panels and the side panels give way", () => {
    expect(shellCss).toMatch(/--studio-side-width:\s*clamp\(/);
    expect(rule(".studio-shell[data-wide] {", shellCss)).toMatch(/minmax\(0,\s*1fr\)/);
    expect(rule(".studio-shell[data-wide][data-tools-hidden] {", shellCss)).toMatch(/^\s*grid-template-columns:\s*minmax\(0, 1fr\) var\(--studio-side-width\)/);
    expect(rule(".studio-shell[data-wide][data-inspector-hidden] {", shellCss)).toMatch(/var\(--studio-side-width\) minmax\(0, 1fr\)/);
    expect(rule(".studio-shell[data-wide][data-tools-hidden][data-inspector-hidden] {", shellCss)).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    );
    expect(shellCss).toMatch(/\[data-tools-hidden\] > \.studio-pane-tools[\s\S]*display:\s*none/);
  });
});
