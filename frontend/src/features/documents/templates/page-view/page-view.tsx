import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useDndContext, useDroppable } from "@dnd-kit/core";
import { Plus } from "lucide-react";
import { Button, InlineAlert, Skeleton } from "../../../../design-system";
import type {
  LayoutPage,
  LayoutRegion,
  PdfLayoutReport,
} from "../../../../document-engine/layout-report";
import type { TemplateLayoutSchema } from "../types/template-schema";
import type { RowCommands } from "../studio/row-commands";
import { blockLabel } from "../studio/block-catalog";
import { canvasShortcut } from "../studio/studio-keyboard";
import { EndDropZone, useDropLine } from "../studio/studio-dnd";
import type { StudioSelection } from "../studio/studio-actions";
import { useMediaQuery } from "../use-media-query";
import {
  boundaryLine,
  byReadingOrder,
  findBlock,
  hitPaddings,
  isFocusableRegion,
  isRegionSelected,
  isSmallTarget,
  quickActionsPlacement,
  regionBox,
  regionKey,
  regionLabel,
  regionName,
  rowIdOfRegion,
  selectionForRegion,
  walkTargets,
  type BoundaryLine,
  type WalkStop,
} from "./geometry";
import type { PageImage } from "./pdf-pages";
import { RegionActions } from "./region-actions";
import { ColumnResizeHandles } from "./column-resize-handles";
import { isResizableTable, tableSpan, withColumnWidths } from "./column-resize-geometry";
import type { EditSchema } from "../studio/row-inspector";
import { BlockChips, WalkButton, chipNames, type BlockChip } from "./touch-bar";
import {
  findSaveBar,
  useObservedHeight,
  useRestGapAboveViewport,
} from "./use-observed-height";
import { useRememberedLabels } from "./use-remembered-labels";
import { usePaletteDrop } from "./use-palette-drop";
import { useRowDrag } from "./use-row-drag";
import { useVisiblePage } from "./use-visible-page";
import type { PageViewModel } from "./use-page-view";
import "../studio/studio.css";
import "./page-view.css";

const EMPTY_LAYOUT: PdfLayoutReport = { pages: [], regions: [] };
/** Blocks whose text a double-click starts editing. */
const TEXT_BLOCKS = new Set(["text", "rich_text_section"]);
/** The quick-actions toolbar is about this big (CSS pixels): it is kept inside the page. */
const ACTIONS_WIDTH_PX = 176;
const ACTIONS_HEIGHT_PX = 40;
/** A touch screen: the quick actions dock in a bar at the bottom of the screen instead of floating over the page. */
const COARSE_QUERY = "(pointer: coarse)";
/** The height (CSS pixels) of the dashed placeholder a block that is still being drawn shows. */
const GHOST_HEIGHT_PX = 28;
const NO_IDS: ReadonlySet<string> = new Set();

/** What the drawing side says is still on its way; both are optional so a model without them just shows nothing pending. */
interface PendingFields {
  /** Ids of rows and blocks changed since the pages on screen were drawn. */
  pendingIds?: ReadonlySet<string>;
  /** The design has changed and the drawing has not caught up (shown at once, without waiting for the debounce). */
  stale?: boolean;
}

export interface PageViewProps {
  schema: TemplateLayoutSchema;
  /** The pages and layout to show (from `usePageView`, or built by hand in tests and stories). */
  model: PageViewModel;
  selection: StudioSelection;
  /** `via` tells a click or tap from the keyboard (the editor opens the inspector tab on a phone only for the first). */
  onSelect: (selection: StudioSelection, via: "pointer" | "keyboard") => void;
  /** Look only: regions can be selected, nothing can be moved, copied or deleted. */
  readOnly?: boolean;
  /** The editor's row and block commands (the same ones the inspector, the shortcuts and the Outline use). */
  commands?: RowCommands;
  /** The editor's move-row command (final row position), for dragging a region. */
  onMoveRow?: (from: number, to: number) => void;
  /** CSS pixels per PDF point: a region's box is its points times this. */
  zoom: number;
  /** Ctrl+wheel on the pages: the zoom steps (positive in, negative out) of the wheel ticks of one animation frame, summed. */
  onZoomStep?: (steps: number) => void;
  /** Double-click on a text block: select it and put the keyboard in the inspector's text editor. */
  onEditBlock?: (blockId: string) => void;
  /** Enter on a region: the inspector is wanted (on a phone, its tab). */
  onOpenInspector?: () => void;
  /** Opens the Add tab at a row position ("Add block at the end"). */
  onInsertAt?: (index: number) => void;
  /** Says something to screen readers (the editor's live region). */
  announce?: (text: string) => void;
  /** Enter or a click on the page footer: the Document tab with the page settings is wanted. */
  onOpenDocument?: () => void;
  /** The page most in view while scrolling (1-based), for the toolbar's "Page N of M". */
  onVisiblePageChange?: (page: number) => void;
  /** A new value asks for the focus to go to the selection's region once it exists (after Undo brings a block back). */
  focusToken?: number;
  /** Receives the row position a palette block would drop at, read from the last pointer position. */
  paletteDropRef?: MutableRefObject<number | null>;
  /** The editor's design edit: lets the handles on a selected table's column boundaries change its column widths. */
  onEditSchema?: EditSchema;
}

/** Whether a region is of a row or block that has been removed from the design while the pages still show it. */
function isPendingRemoved(
  schema: TemplateLayoutSchema,
  region: LayoutRegion,
  pendingIds: ReadonlySet<string>,
): boolean {
  if (pendingIds.size === 0) return false;
  if (region.kind === "row")
    return (
      pendingIds.has(region.id) &&
      !schema.rows.some((row) => row.id === region.id)
    );
  if (region.kind !== "block" && region.kind !== "table_row") return false;
  if (findBlock(schema, region.id)) return false;
  return (
    pendingIds.has(region.id) ||
    (region.rowId !== undefined && pendingIds.has(region.rowId))
  );
}

/** The small text of the tag a table row shows on hover: its row number in the table. */
const tableRowTag = (region: LayoutRegion) => `Row ${(region.rowIndex ?? 0) + 1}`;

/** The size of every page: the report's, else the bitmaps', else the one page that is reserved while nothing has drawn. */
function pageSizesOf(model: PageViewModel): LayoutPage[] {
  const shown = model.shown;
  if (shown && shown.layout.pages.length > 0) return shown.layout.pages;
  if (shown && shown.pages.length > 0)
    return shown.pages.map((page) => ({
      width: page.widthPt,
      height: page.heightPt,
    }));
  return [model.fallbackPage];
}

/** A drawn page: its canvas is moved into the frame, and replaced only when a newer one is ready. */
function PageBitmap({ image }: { image: PageImage | undefined }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    if (image) {
      if (element.firstChild !== image.element)
        element.replaceChildren(image.element);
    } else element.replaceChildren();
  }, [image]);
  return <div ref={host} className="page-view-bitmap" aria-hidden="true" />;
}

interface Entry {
  region: LayoutRegion;
  /** Drawing order: later is on top. */
  order: number;
  key: string;
}

/** The row's region that backs a drop from the palette (a droppable id must be on one element only). */
function RowSurface({
  entry,
  zoom,
  selected,
  droppable,
  removed,
  onClick,
  onPointerDown,
}: {
  entry: Entry;
  zoom: number;
  selected: boolean;
  droppable: boolean;
  removed: boolean;
  onClick: (event: MouseEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  const { setNodeRef } = useDroppable({
    id: entry.region.id,
    disabled: !droppable || removed,
  });
  return (
    // A pointer-only surface (the block regions above it are the keyboard way in): it selects the row under a gap, and
    // backs dragging a row and dropping a palette block.
    <div
      ref={setNodeRef}
      className="page-region-row"
      aria-hidden="true"
      data-row-region=""
      data-row-id={entry.region.id}
      data-selected={selected || undefined}
      data-pending={removed ? "removed" : undefined}
      style={{ ...regionBox(entry.region, zoom), zIndex: entry.order + 1 }}
      onClick={onClick}
      onPointerDown={onPointerDown}
    />
  );
}

/**
 * The editing surface made of the real PDF: its pages as images, with an invisible overlay of regions from the engine's
 * layout report, so what is seen is exactly what prints. A region can be hovered (outline and name), clicked (selects the
 * block; Shift or Alt+click the row), moved between with Tab and the arrow keys, acted on with the keyboard (Delete,
 * Ctrl+D, Alt+Up and Down: the editor's own commands), and dragged to reorder. Dropping a block from the palette goes
 * through the studio's drag context (rows are drop targets), so the page shows the same insertion line.
 *
 * The pages and the regions in `model.shown` change together; while a newer drawing is on its way the previous pages stay
 * (page frames keep their size, so nothing moves). It must sit inside the studio's `StudioDndProvider` to accept drops.
 */
export function PageView({
  schema,
  model,
  selection,
  onSelect,
  readOnly = false,
  commands,
  onMoveRow,
  zoom,
  onZoomStep,
  onEditBlock,
  onOpenInspector,
  onInsertAt,
  announce,
  onOpenDocument,
  onVisiblePageChange,
  focusToken,
  paletteDropRef,
  onEditSchema,
}: PageViewProps) {
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<number, HTMLElement>());
  /** The last input was a pointer: focus then does not select (the click already did). */
  const pointerInput = useRef(false);
  /** A keyboard command ran: put focus back on the selection once its region exists. */
  const refocus = useRef(false);
  const [hover, setHover] = useState<string | null>(null);
  const layout = model.shown?.layout ?? EMPTY_LAYOUT;
  const bitmaps = model.shown?.pages;
  const sizes = pageSizesOf(model);
  const editable = !readOnly;
  const coarse = useMediaQuery(COARSE_QUERY);
  // The selected table gets drag handles on its column boundaries (editable designs, with a pointer: a phone has the
  // inspector's width fields instead).
  const selectedBlock = selection.blockId ? findBlock(schema, selection.blockId) : undefined;
  const resizableTable =
    editable && !coarse && onEditSchema && isResizableTable(selectedBlock) ? selectedBlock : null;
  const { pendingIds = NO_IDS, stale = false } = model as PageViewModel &
    PendingFields;

  const drag = useRowDrag({
    enabled: editable && !!onMoveRow,
    schema,
    layout,
    zoom,
    frames,
    onMoveRow: onMoveRow ?? (() => undefined),
    // The row that was moved is the selection afterwards (the block stays selected when it is one of its own).
    onMoved: (rowId) => {
      if (selection.rowId !== rowId)
        onSelect({ rowId, blockId: null }, "keyboard");
    },
    announce,
  });
  const dnd = useDndContext();
  const paletteDragging = dnd.active?.data.current?.kind === "palette";
  const palettePointerLine = usePaletteDrop({
    active: paletteDragging,
    schema,
    layout,
    zoom,
    frames,
    root,
    targetRef: paletteDropRef,
  });
  const paletteLine = useDropLine(schema.rows.map((row) => row.id));
  const line: BoundaryLine | null =
    drag.line ??
    palettePointerLine ??
    (paletteLine !== null ? boundaryLine(layout, schema, paletteLine) : null);

  useVisiblePage({
    root,
    frames,
    pageCount: sizes.length,
    onChange: onVisiblePageChange,
  });

  const entries = useMemo<Entry[]>(() => {
    const seen = new Map<string, number>();
    return layout.regions.map((region, order) => {
      const base = regionKey(region);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return { region, order, key: count ? `${base}#${count}` : base };
    });
  }, [layout]);
  /** Regions of rows and blocks the design no longer has, until the pages are drawn again: dimmed, struck through, inert. */
  const removedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const entry of entries)
      if (isPendingRemoved(schema, entry.region, pendingIds))
        keys.add(entry.key);
    return keys;
  }, [entries, schema, pendingIds]);
  // A removed block's name in the design is gone, so its old name is kept ("Item table, row 4, page 1 (removing)").
  const labelItems = useMemo(
    () =>
      entries.map((entry) => ({
        key: entry.key,
        current: regionLabel(schema, entry.region),
        keep: !removedKeys.has(entry.key),
      })),
    [entries, schema, removedKeys],
  );
  const remembered = useRememberedLabels(labelItems);
  const nameOf = (entry: Entry): string => {
    const current = labelItems[entry.order]?.current ?? "";
    return removedKeys.has(entry.key)
      ? `${remembered.get(entry.key) ?? current} (removing)`
      : current;
  };
  /** Rows the design has but the pages do not show yet: a dashed placeholder stands where they will be. */
  const ghosts = useMemo(() => {
    const result: { id: string; line: BoundaryLine }[] = [];
    if (pendingIds.size === 0) return result;
    schema.rows.forEach((row, index) => {
      if (!pendingIds.has(row.id)) return;
      if (
        layout.regions.some(
          (region) => region.kind === "row" && region.id === row.id,
        )
      )
        return;
      const at = boundaryLine(layout, schema, index);
      if (at) result.push({ id: row.id, line: at });
    });
    return result;
  }, [pendingIds, schema, layout]);
  /** Every focusable region in reading order: the walk of Tab and the arrow keys. */
  const walk = useMemo(
    () =>
      entries
        .filter(
          (entry) =>
            isFocusableRegion(entry.region) && !removedKeys.has(entry.key),
        )
        .sort((a, b) => byReadingOrder(a.region, b.region)),
    [entries, removedKeys],
  );
  /** The blocks in reading order, once each: the walk of the touch bar's "Previous block" and "Next block". */
  const stops = useMemo(() => {
    const seen = new Set<string>();
    const list: WalkStop[] = [];
    for (const entry of walk) {
      if (entry.region.kind === "footer") continue;
      const target = selectionForRegion(schema, entry.region);
      if (!target?.rowId || !target.blockId || seen.has(target.blockId)) continue;
      seen.add(target.blockId);
      list.push({ rowId: target.rowId, blockId: target.blockId, key: entry.key });
    }
    return list;
  }, [walk, schema]);
  /** The first region of each row takes the palette drops (a row can have a region on each page it crosses). */
  const droppableKeys = useMemo(() => {
    const first = new Set<string>();
    const rows = new Set<string>();
    for (const entry of entries) {
      if (entry.region.kind !== "row" || rows.has(entry.region.id)) continue;
      rows.add(entry.region.id);
      first.add(entry.key);
    }
    return first;
  }, [entries]);

  const selectedEntry = useMemo(
    () =>
      entries.find(
        (entry) =>
          isFocusableRegion(entry.region) &&
          isRegionSelected(schema, entry.region, selection),
      ) ??
      entries.find(
        (entry) =>
          entry.region.kind === "row" &&
          isRegionSelected(schema, entry.region, selection),
      ),
    [entries, schema, selection],
  );

  // Ctrl+wheel zooms; the browser's own page zoom must not also run, so the listener cannot be passive. A burst of ticks
  // inside one frame is summed and applied once (a trackpad pinch sends many), so no tick is lost to a stale zoom.
  const stepRef = useRef(onZoomStep);
  useEffect(() => {
    stepRef.current = onZoomStep;
  });
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let pending = 0;
    let frame = 0;
    const flush = () => {
      frame = 0;
      const steps = pending;
      pending = 0;
      if (steps !== 0) stepRef.current?.(steps);
    };
    const wheel = (event: WheelEvent) => {
      if (!stepRef.current || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      pending += event.deltaY < 0 ? 1 : -1;
      if (!frame) frame = window.requestAnimationFrame(flush);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", wheel);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  const focusableByKey = (key: string): HTMLElement | undefined =>
    [
      ...(root.current?.querySelectorAll<HTMLElement>(
        "[data-region-focusable]",
      ) ?? []),
    ].find((element) => element.dataset.regionKey === key);

  // The editor asks for the focus to follow a selection it restored (Undo of a delete).
  const lastToken = useRef(focusToken);
  useEffect(() => {
    if (focusToken === lastToken.current) return;
    lastToken.current = focusToken;
    refocus.current = true;
  }, [focusToken]);

  // After a command that moved or restored the selection it may have no region yet: wait for the report.
  useEffect(() => {
    if (!refocus.current || !selection.rowId) return;
    const wanted = walk.find(
      (entry) =>
        entry.region.kind !== "footer" &&
        (selection.blockId
          ? selectionForRegion(schema, entry.region)?.blockId ===
            selection.blockId
          : rowIdOfRegion(schema, entry.region) === selection.rowId),
    );
    const element = wanted ? focusableByKey(wanted.key) : undefined;
    if (!element) return;
    refocus.current = false;
    element.focus();
    element.scrollIntoView?.({ block: "nearest" });
  });

  const openDocument = () => {
    announce?.("Page settings");
    onOpenDocument?.();
  };

  const choose = (
    region: LayoutRegion,
    via: "pointer" | "keyboard",
    row = false,
  ) => {
    const next = selectionForRegion(schema, region, row);
    if (!next) return null;
    const changed =
      next.rowId !== selection.rowId || next.blockId !== selection.blockId;
    // A tap on what is already selected still counts (on a phone it opens the inspector).
    if (changed || via === "pointer") onSelect(next, via);
    if (changed) announce?.(`${regionLabel(schema, region)} selected.`);
    return next;
  };

  const click = (
    region: LayoutRegion,
    event: MouseEvent<HTMLElement>,
    small = false,
  ) => {
    if (drag.consumeClick()) return;
    // The footer belongs to no block: it opens the page settings, where its text is.
    if (region.kind === "footer") {
      openDocument();
      return;
    }
    if (small) {
      // A finger cannot hit this block alone: the tap selects its row (a bigger target), and the touch bar lists the row's
      // blocks. It stays on the canvas (the chips are here); tapping the row again opens the inspector like any tap.
      const rowSelected =
        selection.blockId === null &&
        selection.rowId === selectionForRegion(schema, region, true)?.rowId;
      choose(region, rowSelected ? "pointer" : "keyboard", true);
      return;
    }
    choose(region, "pointer", event.shiftKey || event.altKey);
  };

  /** A chip of the touch bar: select that block (a second tap on the selected one opens the inspector). */
  const pickChip = (chip: BlockChip) => {
    if (!selection.rowId) return;
    const already = selection.blockId === chip.blockId;
    onSelect({ rowId: selection.rowId, blockId: chip.blockId }, already ? "pointer" : "keyboard");
    if (!already) announce?.(`${chip.name} selected.`);
  };

  const walkTo = (stop: WalkStop | null) => {
    if (!stop) return;
    onSelect({ rowId: stop.rowId, blockId: stop.blockId }, "keyboard");
    const block = findBlock(schema, stop.blockId);
    const row = schema.rows.findIndex((candidate) => candidate.id === stop.rowId);
    announce?.(
      `${block ? blockLabel(block.type) : "Block"} selected, row ${row + 1}.`,
    );
    focusableByKey(stop.key)?.scrollIntoView?.({ block: "center" });
  };

  const doubleClick = (region: LayoutRegion) => {
    const next = selectionForRegion(schema, region);
    const block = next?.blockId ? findBlock(schema, next.blockId) : undefined;
    if (!next || !block || !TEXT_BLOCKS.has(block.type) || readOnly) return;
    onSelect(next, "pointer");
    onEditBlock?.(block.id);
  };

  const focusNeighbour = (entry: Entry, to: "next" | "previous" | "first" | "last") => {
    const at = walk.findIndex((candidate) => candidate.key === entry.key);
    const target =
      to === "first"
        ? walk[0]
        : to === "last"
          ? walk[walk.length - 1]
          : walk[at + (to === "next" ? 1 : -1)];
    if (!target) return;
    const element = focusableByKey(target.key);
    element?.focus();
    element?.scrollIntoView?.({ block: "nearest" });
  };

  const keyDown = (event: KeyboardEvent<HTMLElement>, entry: Entry) => {
    pointerInput.current = false;
    if (event.defaultPrevented) return;
    const ownRow = rowIdOfRegion(schema, entry.region);
    if (
      !ownRow &&
      (event.key === "Delete" ||
        event.key === "Backspace" ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") ||
        (event.altKey && event.key.startsWith("Arrow")))
    ) {
      // The page footer belongs to no row: the editor's own canvas shortcut (which acts on the selected row) must not run.
      event.preventDefault();
      return;
    }
    if (editable && commands) {
      // The selection is the target's own row (`data-row-id`): a region that has none (the footer) acts on nothing.
      const used = canvasShortcut(event, null, {
        remove: (rowId) => {
          refocus.current = true;
          commands.removeRow(rowId);
        },
        duplicate: (rowId) => {
          refocus.current = true;
          commands.duplicateRow(rowId);
        },
        move: (rowId, delta) => {
          refocus.current = true;
          commands.moveRow(rowId, delta);
        },
      });
      if (used) return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        event.preventDefault();
        focusNeighbour(entry, "next");
        break;
      case "ArrowUp":
      case "ArrowLeft":
        event.preventDefault();
        focusNeighbour(entry, "previous");
        break;
      case "Home":
        event.preventDefault();
        focusNeighbour(entry, "first");
        break;
      case "End":
        event.preventDefault();
        focusNeighbour(entry, "last");
        break;
      case "Enter":
        event.preventDefault();
        if (entry.region.kind === "footer") {
          openDocument();
          break;
        }
        choose(entry.region, "keyboard", event.shiftKey);
        onOpenInspector?.();
        break;
      case " ":
        event.preventDefault();
        if (entry.region.kind === "footer") {
          openDocument();
          break;
        }
        choose(entry.region, "keyboard", event.shiftKey);
        break;
    }
  };

  // A failed drawing is told by the alert (and the toolbar's "Update failed"), not also by "updating".
  const failed = !!model.error;
  const updating = !failed && (model.updating || stale);
  const status = model.loading
    ? "Drawing the pages"
    : updating
      ? "Updating the pages"
      : "";
  const actionsRowId =
    selectedEntry && !readOnly && commands
      ? rowIdOfRegion(schema, selectedEntry.region)
      : null;
  const dockActions = coarse && !!actionsRowId && !!commands;
  // The touch bar: the selected row's blocks, and the neighbours of the selection in reading order.
  const chips = useMemo<BlockChip[]>(() => {
    if (!dockActions) return [];
    const row = schema.rows.find((candidate) => candidate.id === actionsRowId);
    const columns = row?.columns ?? [];
    const names = chipNames(columns.map((column) => blockLabel(column.block.type)));
    return columns.map((column, index) => ({
      blockId: column.block.id,
      name: names[index]!,
      selected: selection.blockId === column.block.id,
    }));
  }, [dockActions, schema, actionsRowId, selection.blockId]);
  const walking = walkTargets(stops, selection);

  // The touch bar sits above the editor's sticky save bar (which would cover it), and the pages keep room under both.
  const [rootElement, setRootElement] = useState<HTMLElement | null>(null);
  const attachRoot = useCallback((node: HTMLDivElement | null) => {
    root.current = node;
    setRootElement(node);
  }, []);
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const saveBar = dockActions ? findSaveBar(rootElement) : null;
  const saveBarHeight = useObservedHeight(saveBar);
  // Scrolled to the very end the save bar rests above the form's own bottom space instead of at the screen's edge: the
  // dock rides on the bar's actual top edge.
  const saveBarRest = useRestGapAboveViewport(saveBar);
  const dockHeight = useObservedHeight(dock);

  return (
    // Pointer input is only told apart from keyboard input here: every real control below is a named region or button.
    <div
      ref={attachRoot}
      className="page-view"
      data-testid="page-view"
      data-updating={updating || undefined}
      data-bottom-bar={dockActions || undefined}
      style={
        dockActions
          ? ({
              ...(saveBarHeight > 0
                ? { "--studio-save-bar-height": `${saveBarHeight}px` }
                : null),
              ...(saveBarRest > 0
                ? { "--studio-save-bar-rest": `${saveBarRest}px` }
                : null),
              ...(dockHeight > 0
                ? { "--page-actions-height": `${dockHeight}px` }
                : null),
            } as CSSProperties)
          : undefined
      }
      onPointerDownCapture={() => {
        pointerInput.current = true;
      }}
    >
      <p className="sr-only" role="status">
        {status}
      </p>
      {model.error && (
        // Over the pages, pinned to the top of the pane: an error that arrives must not push the pages down.
        <div className="page-view-alerts" data-testid="page-view-alert">
          <InlineAlert
            tone="error"
            title="The pages could not be drawn"
            action={
              <Button variant="secondary" size="sm" onClick={model.retry}>
                Try again
              </Button>
            }
          >
            {model.shown
              ? `${model.error} The last pages drawn are shown.`
              : model.error}
          </InlineAlert>
        </div>
      )}
      {sizes.map((size, page) => {
        const image = bitmaps?.[page];
        const here = entries.filter((entry) => entry.region.page === page);
        const interactive = here
          .filter(
            (entry) =>
              isFocusableRegion(entry.region) ||
              (entry.region.kind === "table_row" &&
                selection.blockId === entry.region.id),
          )
          .sort((a, b) => byReadingOrder(a.region, b.region));
        const captionId = `${uid}-page-${page}`;
        const width = size.width * zoom;
        const height = size.height * zoom;
        const actionsBox =
          selectedEntry?.region.page === page
            ? regionBox(selectedEntry.region, zoom)
            : null;
        // Regions smaller than a finger get invisible padding up to the touch size (see the stylesheet: coarse pointers only).
        const padding = hitPaddings(
          interactive
            .filter((entry) => entry.region.kind !== "table_row")
            .map((entry) => ({
              id: entry.key,
              box: regionBox(entry.region, zoom),
            })),
          { width, height },
        );
        return (
          <section
            key={page}
            className="page-view-page"
            aria-labelledby={captionId}
          >
            <p id={captionId} className="page-view-caption">
              {`Page ${page + 1} of ${sizes.length}`}
            </p>
            <div
              ref={(element) => {
                if (element) frames.current.set(page, element);
                else frames.current.delete(page);
              }}
              className="page-view-frame"
              data-page={page}
              data-loading={image ? undefined : true}
              style={{ width, height }}
            >
              <PageBitmap image={image} />
              {!image && (
                <Skeleton
                  className="page-view-skeleton"
                  width="100%"
                  height="100%"
                />
              )}
              {model.shown && (
                <div className="page-view-overlay">
                  {here
                    .filter((entry) => entry.region.kind === "row")
                    .map((entry) => (
                      <RowSurface
                        key={entry.key}
                        entry={entry}
                        zoom={zoom}
                        selected={isRegionSelected(schema, entry.region, selection)}
                        droppable={droppableKeys.has(entry.key) && editable}
                        removed={removedKeys.has(entry.key)}
                        onClick={(event) => click(entry.region, event)}
                        onPointerDown={(event) =>
                          drag.begin(event, entry.region.id)
                        }
                      />
                    ))}
                  {interactive.map((entry) => {
                    const { region } = entry;
                    const selected = isRegionSelected(schema, region, selection);
                    const tableRow = region.kind === "table_row";
                    const removed = removedKeys.has(entry.key);
                    const focusable = isFocusableRegion(region) && !removed;
                    const rowId = rowIdOfRegion(schema, region);
                    const hovered = hover === entry.key;
                    const dragging = drag.rowId !== null && drag.rowId === rowId;
                    const pad = padding.get(entry.key);
                    // On a touch screen a block no finger can hit alone hands its tap to its row.
                    const small =
                      coarse &&
                      editable &&
                      (region.kind === "block" ||
                        region.kind === "header" ||
                        region.kind === "title") &&
                      isSmallTarget(regionBox(region, zoom), pad);
                    return (
                      // A region is a named button over the picture: click or Enter selects it. It is a div because the
                      // design system's Button is a text button, and a region is sized by the engine's layout.
                      <div
                        key={entry.key}
                        role="button"
                        tabIndex={focusable ? 0 : -1}
                        aria-label={nameOf(entry)}
                        aria-pressed={
                          focusable && region.kind !== "footer"
                            ? selected
                            : undefined
                        }
                        aria-disabled={removed || undefined}
                        className="page-region"
                        data-region-focusable={focusable ? "" : undefined}
                        data-region-key={entry.key}
                        data-region-kind={region.kind}
                        data-region-id={region.id}
                        data-block-id={
                          region.kind === "block" || tableRow
                            ? region.id
                            : selectionForRegion(schema, region)?.blockId ??
                              undefined
                        }
                        data-row-id={rowId ?? undefined}
                        data-hovered={hovered || undefined}
                        data-selected={selected || undefined}
                        data-in-selected-table={
                          tableRow && selection.blockId === region.id
                            ? ""
                            : undefined
                        }
                        data-dragging={dragging || undefined}
                        data-pending={removed ? "removed" : undefined}
                        style={
                          {
                            ...regionBox(region, zoom),
                            zIndex: entry.order + 1,
                            ...(pad
                              ? {
                                  "--hit-top": `${pad.top}px`,
                                  "--hit-right": `${pad.right}px`,
                                  "--hit-bottom": `${pad.bottom}px`,
                                  "--hit-left": `${pad.left}px`,
                                }
                              : null),
                          } as CSSProperties
                        }
                        onClick={(event) => click(region, event, small)}
                        onDoubleClick={() => doubleClick(region)}
                        onKeyDown={(event) => keyDown(event, entry)}
                        onFocus={() => {
                          if (!pointerInput.current && focusable)
                            choose(region, "keyboard");
                        }}
                        onPointerEnter={() => setHover(entry.key)}
                        onPointerLeave={() =>
                          setHover((current) =>
                            current === entry.key ? null : current,
                          )
                        }
                        onPointerDown={(event) => {
                          if (rowId && !removed) drag.begin(event, rowId);
                        }}
                      >
                        {(hovered || selected) && !removed && (
                          <span className="page-region-tag" aria-hidden="true">
                            {tableRow
                              ? tableRowTag(region)
                              : regionName(schema, region)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                  {resizableTable &&
                    (() => {
                      const span = tableSpan(layout.regions, resizableTable.id, page);
                      return span ? (
                        <ColumnResizeHandles
                          block={resizableTable}
                          span={span}
                          zoom={zoom}
                          announce={announce}
                          onResize={(widths, source) =>
                            onEditSchema?.(
                              (current) => withColumnWidths(current, resizableTable.id, widths),
                              { source },
                            )
                          }
                        />
                      ) : null;
                    })()}
                  {ghosts
                    .filter((ghost) => ghost.line.page === page)
                    .map((ghost) => {
                      const sibling = layout.regions.find(
                        (candidate) =>
                          candidate.kind === "row" && candidate.page === page,
                      );
                      return (
                        <div
                          key={ghost.id}
                          className="page-region-ghost"
                          data-testid="page-pending-ghost"
                          data-row-id={ghost.id}
                          role="img"
                          aria-label="New block (adding)"
                          style={{
                            left: sibling ? sibling.x * zoom : 0,
                            width: sibling ? sibling.w * zoom : width,
                            top: ghost.line.y * zoom - GHOST_HEIGHT_PX / 2,
                            height: GHOST_HEIGHT_PX,
                          }}
                        />
                      );
                    })}
                  {line?.page === page && (
                    <div
                      className="page-view-drop-line"
                      data-testid="page-drop-line"
                      data-index={line.index}
                      aria-hidden="true"
                      style={{ top: line.y * zoom }}
                    />
                  )}
                  {actionsBox && actionsRowId && commands && !dockActions && (
                    <RegionActions
                      className="page-region-actions"
                      rowId={actionsRowId}
                      blockId={selection.blockId}
                      commands={commands}
                      style={quickActionsPlacement(
                        actionsBox,
                        { width, height },
                        { width: ACTIONS_WIDTH_PX, height: ACTIONS_HEIGHT_PX },
                      )}
                    />
                  )}
                </div>
              )}
            </div>
          </section>
        );
      })}
      {editable && (
        <EndDropZone>
          {onInsertAt && (
            <Button
              variant="secondary"
              className="studio-add-end"
              onClick={() => onInsertAt(schema.rows.length)}
            >
              <Plus aria-hidden="true" />
              Add block at the end
            </Button>
          )}
        </EndDropZone>
      )}
      {dockActions && actionsRowId && commands && (
        // On a touch screen the actions sit in a bar at the bottom of the screen, above the editor's save bar, not over the
        // page where a thumb would cover blocks: the row's blocks as chips, then previous / the four actions / next.
        <div
          ref={setDock}
          className="page-actions-dock"
          data-testid="page-actions-dock"
        >
          <BlockChips chips={chips} onPick={pickChip} />
          <div className="page-actions-main">
            <WalkButton
              direction="previous"
              disabled={!walking.previous}
              onClick={() => walkTo(walking.previous)}
            />
            <RegionActions
              className="page-region-actions page-region-actions-bar"
              rowId={actionsRowId}
              blockId={selection.blockId}
              commands={commands}
            />
            <WalkButton
              direction="next"
              disabled={!walking.next}
              onClick={() => walkTo(walking.next)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
