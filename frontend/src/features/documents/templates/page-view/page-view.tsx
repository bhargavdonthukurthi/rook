import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useDroppable } from "@dnd-kit/core";
import { Plus } from "lucide-react";
import { Button, InlineAlert, Skeleton } from "../../../../design-system";
import type {
  LayoutPage,
  LayoutRegion,
  PdfLayoutReport,
} from "../../../../document-engine/layout-report";
import type { TemplateLayoutSchema } from "../types/template-schema";
import type { RowCommands } from "../studio/row-commands";
import { canvasShortcut } from "../studio/studio-keyboard";
import { EndDropZone, useDropLine } from "../studio/studio-dnd";
import type { StudioSelection } from "../studio/studio-actions";
import {
  boundaryLine,
  byReadingOrder,
  findBlock,
  isFocusableRegion,
  isRegionSelected,
  regionBox,
  regionKey,
  regionLabel,
  regionName,
  rowIdOfRegion,
  selectionForRegion,
} from "./geometry";
import type { PageImage } from "./pdf-pages";
import { RegionActions } from "./region-actions";
import { useRowDrag } from "./use-row-drag";
import type { PageViewModel } from "./use-page-view";
import "../studio/studio.css";
import "./page-view.css";

const EMPTY_LAYOUT: PdfLayoutReport = { pages: [], regions: [] };
/** Blocks whose text a double-click starts editing. */
const TEXT_BLOCKS = new Set(["text", "rich_text_section"]);
/** The quick-actions toolbar is about this wide (CSS pixels): it is kept inside the page. */
const ACTIONS_WIDTH_PX = 176;
const ACTIONS_HEIGHT_PX = 40;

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
  /** Ctrl+wheel on the pages: one zoom step in or out. */
  onZoomStep?: (direction: 1 | -1) => void;
  /** Double-click on a text block: select it and put the keyboard in the inspector's text editor. */
  onEditBlock?: (blockId: string) => void;
  /** Enter on a region: the inspector is wanted (on a phone, its tab). */
  onOpenInspector?: () => void;
  /** Opens the Add tab at a row position ("Add block at the end"). */
  onInsertAt?: (index: number) => void;
  /** Says something to screen readers (the editor's live region). */
  announce?: (text: string) => void;
}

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
  onClick,
  onPointerDown,
}: {
  entry: Entry;
  zoom: number;
  selected: boolean;
  droppable: boolean;
  onClick: (event: MouseEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  const { setNodeRef } = useDroppable({
    id: entry.region.id,
    disabled: !droppable,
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

  const drag = useRowDrag({
    enabled: editable && !!onMoveRow,
    schema,
    layout,
    zoom,
    frames,
    onMoveRow: onMoveRow ?? (() => undefined),
    announce,
  });
  const paletteLine = useDropLine(schema.rows.map((row) => row.id));
  const line =
    drag.line ??
    (paletteLine !== null ? boundaryLine(layout, schema, paletteLine) : null);

  const entries = useMemo<Entry[]>(() => {
    const seen = new Map<string, number>();
    return layout.regions.map((region, order) => {
      const base = regionKey(region);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return { region, order, key: count ? `${base}#${count}` : base };
    });
  }, [layout]);
  /** Every focusable region in reading order: the walk of Tab and the arrow keys. */
  const walk = useMemo(
    () =>
      entries
        .filter((entry) => isFocusableRegion(entry.region))
        .sort((a, b) => byReadingOrder(a.region, b.region)),
    [entries],
  );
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

  // Ctrl+wheel zooms; the browser's own page zoom must not also run, so the listener cannot be passive.
  const stepRef = useRef(onZoomStep);
  useEffect(() => {
    stepRef.current = onZoomStep;
  });
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!stepRef.current || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      stepRef.current(event.deltaY < 0 ? 1 : -1);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  const focusableByKey = (key: string): HTMLElement | undefined =>
    [
      ...(root.current?.querySelectorAll<HTMLElement>(
        "[data-region-focusable]",
      ) ?? []),
    ].find((element) => element.dataset.regionKey === key);

  // After a keyboard command the selection (a neighbour, or the copy) may have no region yet: wait for the report.
  useEffect(() => {
    if (!refocus.current || !selection.rowId) return;
    const wanted = walk.find(
      (entry) =>
        entry.region.kind === "block" &&
        (selection.blockId
          ? entry.region.id === selection.blockId
          : rowIdOfRegion(schema, entry.region) === selection.rowId),
    );
    const element = wanted ? focusableByKey(wanted.key) : undefined;
    if (!element) return;
    refocus.current = false;
    element.focus();
  });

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

  const click = (region: LayoutRegion, event: MouseEvent<HTMLElement>) => {
    if (drag.consumeClick()) return;
    choose(region, "pointer", event.shiftKey || event.altKey);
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
        choose(entry.region, "keyboard", event.shiftKey);
        onOpenInspector?.();
        break;
      case " ":
        event.preventDefault();
        choose(entry.region, "keyboard", event.shiftKey);
        break;
    }
  };

  const status = model.loading
    ? "Drawing the pages"
    : model.updating
      ? "Updating the pages"
      : "";

  return (
    // Pointer input is only told apart from keyboard input here: every real control below is a named region or button.
    <div
      ref={root}
      className="page-view"
      data-testid="page-view"
      data-updating={model.updating || undefined}
      onPointerDownCapture={() => {
        pointerInput.current = true;
      }}
    >
      <p className="sr-only" role="status">
        {status}
      </p>
      {model.error && (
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
        const actionsRowId =
          selectedEntry && !readOnly && commands
            ? rowIdOfRegion(schema, selectedEntry.region)
            : null;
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
                        onClick={(event) => click(entry.region, event)}
                        onPointerDown={(event) =>
                          drag.begin(event, entry.region.id)
                        }
                      />
                    ))}
                  {interactive.map((entry) => {
                    const { region } = entry;
                    const selected = isRegionSelected(schema, region, selection);
                    const focusable = isFocusableRegion(region);
                    const rowId = rowIdOfRegion(schema, region);
                    const hovered = hover === entry.key;
                    const dragging = drag.rowId !== null && drag.rowId === rowId;
                    return (
                      // A region is a named button over the picture: click or Enter selects it. It is a div because the
                      // design system's Button is a text button, and a region is sized by the engine's layout.
                      <div
                        key={entry.key}
                        role="button"
                        tabIndex={focusable ? 0 : -1}
                        aria-label={regionLabel(schema, region)}
                        aria-pressed={focusable ? selected : undefined}
                        className="page-region"
                        data-region-focusable={focusable ? "" : undefined}
                        data-region-key={entry.key}
                        data-region-kind={region.kind}
                        data-region-id={region.id}
                        data-block-id={
                          region.kind === "block" || region.kind === "table_row"
                            ? region.id
                            : selectionForRegion(schema, region)?.blockId ??
                              undefined
                        }
                        data-row-id={rowId ?? undefined}
                        data-hovered={hovered || undefined}
                        data-selected={selected || undefined}
                        data-dragging={dragging || undefined}
                        style={{
                          ...regionBox(region, zoom),
                          zIndex: entry.order + 1,
                        }}
                        onClick={(event) => click(region, event)}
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
                          if (rowId) drag.begin(event, rowId);
                        }}
                      >
                        {(hovered || selected) && (
                          <span className="page-region-tag" aria-hidden="true">
                            {regionName(schema, region)}
                          </span>
                        )}
                      </div>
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
                  {actionsBox && actionsRowId && commands && (
                    <RegionActions
                      className="page-region-actions"
                      rowId={actionsRowId}
                      blockId={selection.blockId}
                      commands={commands}
                      style={{
                        left: Math.max(
                          0,
                          Math.min(actionsBox.left, width - ACTIONS_WIDTH_PX),
                        ),
                        // Above the region; below it when it starts at the very top of the page.
                        top:
                          actionsBox.top >= ACTIONS_HEIGHT_PX
                            ? actionsBox.top - ACTIONS_HEIGHT_PX
                            : actionsBox.top + actionsBox.height,
                      }}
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
    </div>
  );
}
