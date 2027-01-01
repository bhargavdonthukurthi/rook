import {
  useId,
  useRef,
  useState,
  useEffect,
  useMemo,
  useCallback,
  memo,
  type CSSProperties,
} from "react";
import {
  Button,
  MoneyText,
  InlineAlert,
  Dialog,
  Popover,
  Select,
  cn,
} from "../../design-system";
import {
  ChevronUp,
  ChevronDown,
  Trash2,
  Plus,
  MoreVertical,
  Settings2,
  FileSpreadsheet,
  Undo2,
  Redo2,
  Maximize2,
  Minimize2,
  MoveHorizontal,
  AlignLeft,
  Eye,
  EyeOff,
  Keyboard,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "../../design-system/dropdown-menu";
import {
  mergeColumnCells,
  autoMergeColumn,
  unmergeColumnCells,
  canMergeColumn,
  protectedColumnReason,
} from "../../domain/table-commands";
import {
  type CustomTable,
  tableAmountIssue,
  hasAutoAmount,
  isHeaderRow,
  isEditable,
  pasteGrid,
  computedAmountForRow,
  subtotalMinor,
  convertToHeaderRow,
  splitHeaderRow,
  addHeaderRow,
  horizontalMergeSpan,
  verticalMergeSpan,
} from "../../domain/custom-table";
import { exponentForCurrency, toMinor } from "../../domain/money";
import {
  defaultColumnWeight,
  resolveTableLayout,
  type Measure,
} from "../../document-engine/table-layout";
import { TableImportDialog } from "./table-import-dialog";

/** Shared with PDF generation; persisted user widths take precedence. */
const EMPTY_HISTORY: CustomTable[] = [];

export function getColumnWidth(table: CustomTable, index: number): number {
  const width = table.columnWidths?.[index];
  return width != null && Number.isFinite(width) && width > 0
    ? Math.max(45, width)
    : defaultColumnWeight(
        table.headers[index] ?? "",
        index,
        table.headers.length,
      );
}

/** Resolves semantic text alignment for headers and cell content. */
export function getColumnAlignment(
  table: CustomTable,
  index: number,
  isHeading: boolean,
): {
  thAlign: "text-left" | "text-center" | "text-right";
  tdAlign: "text-left" | "text-center" | "text-right";
} {
  if (isHeading) return { thAlign: "text-left", tdAlign: "text-left" };
  const h = (table.headers[index] ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  if (
    index === 0 &&
    (h === "#" ||
      h === "SN" ||
      h === "S.N." ||
      h === "S/N" ||
      h === "NO" ||
      h === "SL NO" ||
      h === "SR NO")
  ) {
    return { thAlign: "text-center", tdAlign: "text-center" };
  }
  if (h === "#" || h === "SN" || h === "S.N." || h === "S/N" || h === "NO") {
    return { thAlign: "text-center", tdAlign: "text-center" };
  }
  if (
    index === table.amountColumnIndex ||
    h === "AMOUNT" ||
    h === "TOTAL" ||
    h === "NET AMOUNT" ||
    h === "TOTAL AMOUNT" ||
    h === "LINE TOTAL" ||
    h === "RATE" ||
    h === "UNIT RATE" ||
    h === "PRICE" ||
    h === "UNIT PRICE"
  ) {
    return { thAlign: "text-right", tdAlign: "text-right" };
  }
  if (
    h === "QTY" ||
    h === "QTY." ||
    h === "QUANTITY" ||
    h === "UOM" ||
    h === "UNIT" ||
    h === "UNITS" ||
    h === "NOS" ||
    h === "%" ||
    h.endsWith("%") ||
    h.includes("PERCENT")
  ) {
    return { thAlign: "text-center", tdAlign: "text-center" };
  }
  return { thAlign: "text-left", tdAlign: "text-left" };
}

type CellSpan = {
  colSpan: number;
  rowSpan: number;
  isHidden: boolean;
};

const MemoizedTableRow = memo(function TableRow({
  ri,
  row,
  rowHeight,
  heading,
  disabled,
  currency,
  id,
  selectedCol,
  inRangeColMap,
  spans,
  alignments,
  centerMergedCells,
  headers,
  hasAutoAmt,
  amountColIndex,
  computedMinor,
  onFocusCell,
  onClickCell,
  onChangeCell,
  onKeyDownCell,
  onPasteCell,
  onRowAction,
  separator,
  canMoveUp,
  canMoveDown,
}: {
  ri: number;
  row: string[];
  rowHeight: number;
  heading: boolean;
  disabled: boolean;
  currency: string;
  id: string;
  selectedCol: number | null;
  inRangeColMap: Record<number, boolean>;
  spans: CellSpan[];
  alignments: { tdAlign: string }[];
  centerMergedCells: boolean;
  headers: string[];
  hasAutoAmt: boolean;
  amountColIndex: number | null;
  computedMinor: number | null;
  onFocusCell: (ri: number, ci: number) => void;
  onClickCell: (ri: number, ci: number, shift: boolean) => void;
  onChangeCell: (ri: number, ci: number, val: string) => void;
  onKeyDownCell: (
    ri: number,
    ci: number,
    val: string,
    e: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => void;
  onPasteCell: (
    ri: number,
    ci: number,
    e: React.ClipboardEvent<HTMLTextAreaElement>,
  ) => void;
  onRowAction: (action: (next: CustomTable) => void) => void;
  separator: (axis: "column" | "row", index: number) => React.ReactNode;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  return (
    <tr
      style={{ height: rowHeight }}
      className={heading ? "document-table-heading-row" : undefined}
    >
      {row.map((value, ci) => {
        const span = spans[ci];
        if (!span || span.isHidden) return null;
        const computed = hasAutoAmt && ci === amountColIndex && !heading;
        const tdAlign = alignments[ci]?.tdAlign ?? "";
        const inRange = Boolean(inRangeColMap[ci]);
        const isActive = selectedCol === ci;

        return (
          <td
            key={ci}
            colSpan={span.colSpan}
            rowSpan={span.rowSpan}
            data-active={isActive ? "" : undefined}
            data-selected={inRange ? "" : undefined}
            className={
              span.rowSpan > 1 && centerMergedCells
                ? "document-table-merged-center"
                : undefined
            }
          >
            {computed ? (
              <div className="document-table-computed">
                <MoneyText minor={computedMinor ?? 0} currency={currency} />
              </div>
            ) : (
              // design-standard §7 exemption: spreadsheet cell textarea
              // eslint-disable-next-line local/feature-policy
              <textarea
                disabled={disabled}
                id={`${id}-${ri}-${ci}`}
                data-cell={`${ri}:${ci}`}
                aria-label={`Row ${ri + 1} ${heading ? "Heading" : headers[ci]}`}
                value={value}
                rows={1}
                onFocus={() => onFocusCell(ri, ci)}
                onClick={(e) => onClickCell(ri, ci, e.shiftKey)}
                onChange={(e) => onChangeCell(ri, ci, e.target.value)}
                onKeyDown={(e) => onKeyDownCell(ri, ci, value, e)}
                onPaste={(e) => onPasteCell(ri, ci, e)}
                className={`document-table-cell ${tdAlign}`}
              />
            )}
          </td>
        );
      })}
      <td className="document-table-row-actions">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              disabled={disabled}
              variant="ghost"
              size="sm"
              aria-label={`Row ${ri + 1} options`}
            >
              <MoreVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="document-table-menu" align="end">
            <DropdownMenuLabel>Row {ri + 1}</DropdownMenuLabel>
            <DropdownMenuItem
              onSelect={() =>
                onRowAction((t) => {
                  t.rows.splice(
                    ri,
                    0,
                    t.headers.map(() => ""),
                  );
                  t.rowHeights?.splice(ri, 0, 40);
                })
              }
            >
              Insert above row {ri + 1}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                onRowAction((t) => {
                  t.rows.splice(ri + 1, 0, [...row]);
                  t.rowHeights?.splice(ri + 1, 0, t.rowHeights[ri] ?? 40);
                })
              }
            >
              Duplicate row {ri + 1}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canMoveUp}
              onSelect={() =>
                onRowAction((t) => {
                  t.rows.splice(ri - 1, 0, t.rows.splice(ri, 1)[0]!);
                  if (t.rowHeights)
                    t.rowHeights.splice(
                      ri - 1,
                      0,
                      t.rowHeights.splice(ri, 1)[0]!,
                    );
                })
              }
            >
              Move row up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canMoveDown}
              onSelect={() =>
                onRowAction((t) => {
                  t.rows.splice(ri + 1, 0, t.rows.splice(ri, 1)[0]!);
                  if (t.rowHeights)
                    t.rowHeights.splice(
                      ri + 1,
                      0,
                      t.rowHeights.splice(ri, 1)[0]!,
                    );
                })
              }
            >
              Move row down
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                onRowAction((t) => {
                  if (heading) splitHeaderRow(t, ri);
                  else {
                    if (
                      row.slice(1).some((cell) => cell !== "" && cell !== "<<")
                    )
                      throw Error(
                        "Clear or move populated cells before converting this row to a heading.",
                      );
                    convertToHeaderRow(t, ri);
                  }
                })
              }
            >
              {heading ? "Split heading row" : "Convert to heading"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                onRowAction((t) => {
                  t.rows.splice(ri, 1);
                  t.rowHeights?.splice(ri, 1);
                })
              }
            >
              Delete row {ri + 1}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {separator("row", ri)}
      </td>
    </tr>
  );
});

/** Domain grid: dimensions are user document data; entity tables use DataTable. */
export function DocumentTableEditor({
  table,
  currency,
  onChange,
  isLast = true,
  disabled = false,
  printWidth = 535.28,
}: {
  table: CustomTable;
  currency: string;
  onChange: (table: CustomTable) => void;
  isLast?: boolean;
  disabled?: boolean;
  printWidth?: number;
}) {
  const amountIssue = useMemo(() => tableAmountIssue(table), [table]);
  const [selected, setSelected] = useState<[number, number]>([0, 0]);
  const [importing, setImporting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [selectionAnchor, setSelectionAnchor] = useState<[number, number]>([
    0, 0,
  ]);
  const [range, setRange] = useState<[number, number, number] | null>(null);
  const [density, setDensity] = useState<
    "document" | "compact" | "comfortable"
  >("compact");
  const [measure, setMeasure] = useState<Measure | null>(null);
  const [metricsFailure, setMetricsFailure] = useState(false);
  useEffect(() => {
    let active = true;
    void import("./editor-table-metrics")
      .then((module) => module.loadEditorTableMeasure())
      .then((next) => {
        if (active) setMeasure(() => next);
      })
      .catch(() => {
        if (active) setMetricsFailure(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const printLayout = useMemo(() => {
    if (!measure) return null;
    try {
      return resolveTableLayout(table, printWidth, measure);
    } catch {
      return null; // Keep invalid/incomplete cells editable; export remains authoritative.
    }
  }, [table, printWidth, measure]);
  const [fitPreference, setFitPreference] = useState<"width" | "content" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [storedPast, setPast] = useState<CustomTable[]>([]);
  const [storedFuture, setFuture] = useState<CustomTable[]>([]);
  // Parent replacements (restore/import/remove another table) must never inherit this grid's history.
  const [historyTable, setHistoryTable] = useState(table);
  // Stable empty history so memoised callbacks below do not change on every render.
  const past = historyTable === table ? storedPast : EMPTY_HISTORY;
  const future = historyTable === table ? storedFuture : EMPTY_HISTORY;
  const section = useRef<HTMLElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const [gridWidth, setGridWidth] = useState(1000);
  // Narrow screens need readable cells and horizontal scrolling. An explicit
  // choice remains in effect when the viewport changes.
  const fit = fitPreference ?? (gridWidth < 640 ? "content" : "width");
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const updateWidth = () => setGridWidth(element.clientWidth);
    updateWidth();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateWidth);
      return () => window.removeEventListener("resize", updateWidth);
    }
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const id = useId();

  // Reset during render so an externally replaced table never exposes an actionable stale history.
  // The expected table reference is updated with our own commits, undo and redo.
  if (historyTable !== table) {
    setHistoryTable(table);
    setPast([]);
    setFuture([]);
    setRange(null);
  }

  useEffect(() => {
    if (!expanded) return;
    const trigger = expandButton.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    section.current
      ?.querySelector<HTMLButtonElement>("[data-collapse]")
      ?.focus();
    return () => {
      document.body.style.overflow = overflow;
      trigger?.focus();
    };
  }, [expanded]);

  useEffect(() => {
    // Modern browsers natively auto-size textareas via CSS field-sizing: content
    if (
      typeof CSS !== "undefined" &&
      CSS.supports?.("field-sizing", "content")
    ) {
      return;
    }
    const container = grid.current;
    function autoHeight() {
      const inputs = Array.from(
        container?.querySelectorAll<HTMLTextAreaElement>("textarea") ?? [],
      );
      // Keep writes and measurements in separate passes; reset first so content can shrink.
      inputs.forEach((input) => {
        if (input.style.height !== "auto") input.style.height = "auto";
      });
      const heights = inputs.map(
        (input) => `${Math.max(input.scrollHeight, 38)}px`,
      );
      inputs.forEach((input, index) => {
        const height = heights[index]!;
        if (input.style.height !== height) input.style.height = height;
      });
    }
    autoHeight();
    if (typeof ResizeObserver !== "undefined" && container) {
      const observer = new ResizeObserver(autoHeight);
      observer.observe(container);
      return () => observer.disconnect();
    }
  }, [table, fit, expanded]);

  function undo() {
    const previous = past.at(-1);
    if (disabled || !previous) return;
    setPast(past.slice(0, -1));
    setFuture([...future, structuredClone(table)]);
    const restored = structuredClone(previous);
    setHistoryTable(restored);
    onChange(restored);
    setError("");
  }
  function redo() {
    const next = future.at(-1);
    if (disabled || !next) return;
    setPast([...past, structuredClone(table)]);
    setFuture(future.slice(0, -1));
    const restored = structuredClone(next);
    setHistoryTable(restored);
    onChange(restored);
    setError("");
  }
  const commit = useCallback(
    (next: CustomTable) => {
      if (disabled) return;
      setPast([...past.slice(-99), structuredClone(table)]);
      setFuture([]);
      setHistoryTable(next);
      onChange(next);
    },
    [disabled, past, table, onChange],
  );

  const change = useCallback(
    (action: (next: CustomTable) => void) => {
      if (disabled) return;
      try {
        const next = structuredClone(table);
        action(next);
        commit(next);
        setError("");
      } catch (e) {
        setError(
          e instanceof Error ? e.message : "Table could not be changed.",
        );
      }
    },
    [disabled, table, commit],
  );

  function addColumn(atIndex?: number) {
    change((t) => {
      // Default: insert before Amount column if Amount is last, or at the end
      const insertIdx =
        atIndex !== undefined
          ? Math.max(0, Math.min(atIndex, t.headers.length))
          : t.amountColumnIndex !== null &&
              t.amountColumnIndex === t.headers.length - 1
            ? t.headers.length - 1
            : t.headers.length;

      const newHeaderName = `Column ${t.headers.length + 1}`;
      t.headers.splice(insertIdx, 0, newHeaderName);

      t.rows.forEach((row) => {
        const isHeading =
          row.length > 1 && row.slice(1).every((c) => c === "<<");
        if (isHeading && insertIdx === 0) row.splice(1, 0, "<<");
        else
          row.splice(
            insertIdx,
            0,
            isHeading || row[insertIdx] === "<<" ? "<<" : "",
          );
      });

      if (t.columnWidths) {
        t.columnWidths.splice(insertIdx, 0, 120);
      }

      // Update role column indices if shifted
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        if (v !== null && v >= insertIdx) {
          t[key] = v + 1;
        }
      }
      if (t.hiddenColumns?.length) {
        t.hiddenColumns = t.hiddenColumns.map((i) =>
          i >= insertIdx ? i + 1 : i,
        );
      }
    });
  }

  function moveColumn(from: number, to: number) {
    if (to < 0 || to >= table.headers.length) return;
    change((t) => {
      if (
        t.rows.some(
          (row, ri) =>
            !isHeaderRow(t, ri) &&
            row.some(
              (cell, ci) =>
                cell === "<<" &&
                ci >= Math.min(from, to) &&
                ci <= Math.max(from, to) + 1,
            ),
        )
      )
        throw Error("Unmerge horizontal cells before moving these columns.");
      const headings = t.rows.map((_, ri) =>
        isHeaderRow(t, ri) ? t.rows[ri]![0] : null,
      );
      const [h] = t.headers.splice(from, 1);
      t.headers.splice(to, 0, h!);
      t.rows.forEach((row) => {
        const [cell] = row.splice(from, 1);
        row.splice(to, 0, cell ?? "");
      });
      headings.forEach((text, ri) => {
        if (text !== null) convertToHeaderRow(t, ri, text);
      });
      if (t.columnWidths) {
        const [w] = t.columnWidths.splice(from, 1);
        t.columnWidths.splice(to, 0, w ?? 150);
      }
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        if (v === from) t[key] = to;
        else if (v !== null && from < to && v > from && v <= to) t[key] = v - 1;
        else if (v !== null && from > to && v >= to && v < from) t[key] = v + 1;
      }
      if (t.hiddenColumns?.length) {
        t.hiddenColumns = t.hiddenColumns.map((v) => {
          if (v === from) return to;
          if (from < to && v > from && v <= to) return v - 1;
          if (from > to && v >= to && v < from) return v + 1;
          return v;
        });
      }
    });
  }

  function removeColumn(index: number) {
    change((t) => {
      if (t.headers.length <= 1)
        throw Error("Table must have at least one column");
      if (
        t.rows.some(
          (row, ri) =>
            !isHeaderRow(t, ri) &&
            (row[index] === "<<" || row[index + 1] === "<<"),
        )
      )
        throw Error("Unmerge horizontal cells before removing this column.");
      const headings = t.rows.map((_, ri) =>
        isHeaderRow(t, ri) ? t.rows[ri]![0] : null,
      );
      t.headers.splice(index, 1);
      t.rows.forEach((row) => row.splice(index, 1));
      headings.forEach((text, ri) => {
        if (text !== null) convertToHeaderRow(t, ri, text);
      });
      if (t.columnWidths) t.columnWidths.splice(index, 1);
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        if (v === index) {
          t[key] = null;
        } else if (v !== null && v > index) {
          t[key] = v - 1;
        }
      }
      if (t.hiddenColumns?.length) {
        t.hiddenColumns = t.hiddenColumns
          .filter((v) => v !== index)
          .map((v) => (v > index ? v - 1 : v));
      }
    });
  }

  function toggleColumnHidden(index: number) {
    change((t) => {
      const hidden = new Set(t.hiddenColumns ?? []);
      if (hidden.has(index)) {
        hidden.delete(index);
      } else {
        if (t.headers.length - hidden.size <= 1) {
          throw Error("At least one column must stay visible");
        }
        hidden.add(index);
      }
      t.hiddenColumns = Array.from(hidden).sort((a, b) => a - b);
    });
  }

  function resize(axis: "column" | "row", index: number, delta: number) {
    change((t) => {
      if (axis === "column") {
        t.columnWidths = Array.from({ length: t.headers.length }, (_, i) =>
          getColumnWidth(t, i),
        );
        t.columnWidths[index] = Math.min(
          2000,
          Math.max(45, t.columnWidths[index]! + delta),
        );
      } else {
        t.rowHeights = Array.from(
          { length: t.rows.length },
          (_, i) => t.rowHeights?.[i] ?? 40,
        );
        t.rowHeights[index] = Math.min(
          2000,
          Math.max(28, t.rowHeights[index]! + delta),
        );
      }
    });
  }

  const focus = useCallback((row: number, col: number) => {
    const next = grid.current?.querySelector<HTMLTextAreaElement>(
      `[data-cell="${row}:${col}"]`,
    );
    next?.focus();
    next?.select();
  }, []);

  const navigate = useCallback(
    (row: number, col: number, key: string, shift: boolean) => {
      let rr = row,
        cc = col;
      for (
        let n = 0;
        n <= table.headers.length * (table.rows.length + 1);
        n++
      ) {
        if (key === "Enter" || key === "ArrowDown") rr += shift ? -1 : 1;
        else if (key === "ArrowUp") rr--;
        else {
          cc += shift ? -1 : 1;
          if (cc >= table.headers.length) {
            cc = 0;
            rr++;
          }
          if (cc < 0) {
            cc = table.headers.length - 1;
            rr--;
          }
        }
        if (rr < 0) return;
        if (rr >= table.rows.length) {
          change((t) => {
            t.rows.push(t.headers.map(() => ""));
            t.rowHeights?.push(40);
          });
          requestAnimationFrame(() => focus(rr, cc));
          return;
        }
        if (isEditable(table, rr, cc)) {
          focus(rr, cc);
          return;
        }
      }
    },
    [table, change, focus],
  );

  function separator(axis: "column" | "row", index: number) {
    return (
      <span
        role="slider"
        aria-label={`Resize ${axis} ${index + 1}`}
        aria-disabled={disabled}
        aria-orientation={axis === "column" ? "vertical" : "horizontal"}
        aria-valuenow={
          axis === "column"
            ? getColumnWidth(table, index)
            : (table.rowHeights?.[index] ?? 40)
        }
        aria-valuemin={axis === "column" ? 45 : 28}
        aria-valuemax={2000}
        tabIndex={disabled ? -1 : 0}
        className={`document-resize document-resize-${axis}`}
        onKeyDown={(e) => {
          if (
            ["ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight"].includes(e.key)
          ) {
            e.preventDefault();
            resize(
              axis,
              index,
              ["ArrowLeft", "ArrowUp"].includes(e.key) ? -10 : 10,
            );
          }
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && e.buttons === 1)
            resize(axis, index, axis === "column" ? e.movementX : e.movementY);
        }}
      />
    );
  }

  const weights =
    printLayout?.widths ??
    table.headers.map((_, i) => getColumnWidth(table, i));
  const totalWeight = weights.reduce((sum, width) => sum + width, 0);
  const displayScale = (fit === "width" ? Math.max(1, gridWidth - 49) : Math.max(totalWeight * 1.5, table.headers.length * 100)) / printWidth;
  const selectedRange =
    range && range[2] < table.headers.length && range[1] < table.rows.length
      ? range
      : null;
  const noVerticalMerges = () => {
    if (table.rows.some((row) => row.includes("^^")))
      throw Error(
        "Unmerge vertical cells before inserting, moving, duplicating or deleting rows.",
      );
  };
  function rowAction(action: (next: CustomTable) => void) {
    change((next) => {
      noVerticalMerges();
      action(next);
    });
  }
  function splitHorizontalColumn(column: number) {
    change((next) => {
      const spans: [number, number, number][] = [];
      next.rows.forEach((_, ri) => {
        if (isHeaderRow(next, ri)) return;
        const [start, end] = horizontalMergeSpan(next, ri, column);
        if (end <= start) return;
        for (let ci = start; ci <= end; ci++) {
          const [top, bottom] = verticalMergeSpan(next, ri, ci);
          if (top !== bottom || next.rows[ri]?.[ci] === "^^")
            throw Error(
              "Unmerge intersecting vertical cells before splitting horizontal cells.",
            );
        }
        spans.push([ri, start, end]);
      });
      spans.forEach(([ri, start, end]) => {
        for (let ci = start + 1; ci <= end; ci++) next.rows[ri]![ci] = "";
      });
    });
  }
  function selectCell(row: number, col: number, shift: boolean) {
    setSelected([row, col]);
    if (shift && selectionAnchor[1] === col) {
      const [anchorStart, anchorEnd] = verticalMergeSpan(
        table,
        selectionAnchor[0],
        col,
      );
      const [start, end] = verticalMergeSpan(table, row, col);
      setRange([Math.min(anchorStart, start), Math.max(anchorEnd, end), col]);
    } else {
      setSelectionAnchor([row, col]);
      setRange(null);
    }
  }

  const tableSpans = useMemo(() => {
    const rowCount = table.rows.length;
    const colCount = table.headers.length;
    const result: CellSpan[][] = [];
    for (let r = 0; r < rowCount; r++) {
      const row = table.rows[r] ?? [];
      const rowSpans: CellSpan[] = [];
      for (let c = 0; c < colCount; c++) {
        const val = row[c];
        if (val === "<<" || val === "^^") {
          rowSpans.push({ colSpan: 1, rowSpan: 1, isHidden: true });
          continue;
        }
        let endCol = c;
        while (endCol + 1 < colCount && row[endCol + 1] === "<<") endCol++;
        let bottomRow = r;
        while (
          bottomRow + 1 < rowCount &&
          table.rows[bottomRow + 1]?.[c] === "^^"
        )
          bottomRow++;
        rowSpans.push({
          colSpan: endCol - c + 1,
          rowSpan: bottomRow - r + 1,
          isHidden: false,
        });
      }
      result.push(rowSpans);
    }
    return result;
  }, [table.rows, table.headers.length]);

  const changeCell = useCallback(
    (ri: number, ci: number, val: string) => {
      if (disabled) return;
      try {
        const nextRows = [...table.rows];
        nextRows[ri] = [...nextRows[ri]!];
        nextRows[ri]![ci] = val;
        const next: CustomTable = { ...table, rows: nextRows };
        setPast((p) => [...p.slice(-30), table]);
        setFuture([]);
        setHistoryTable(next);
        onChange(next);
        setError("");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to update table.");
      }
    },
    [disabled, table, onChange],
  );

  const onKeyDownCell = useCallback(
    (
      ri: number,
      ci: number,
      value: string,
      e: React.KeyboardEvent<HTMLTextAreaElement>,
    ) => {
      if (e.nativeEvent.isComposing || (e.shiftKey && e.key === "Enter"))
        return;
      if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const [currentStart, currentEnd] = verticalMergeSpan(table, ri, ci);
        const candidate = Math.max(
          0,
          Math.min(
            table.rows.length - 1,
            e.key === "ArrowDown" ? currentEnd + 1 : currentStart - 1,
          ),
        );
        const [target, targetEnd] = verticalMergeSpan(table, candidate, ci);
        if (!range || range[2] !== ci) setSelectionAnchor([ri, ci]);
        const anchor = range && range[2] === ci ? selectionAnchor[0] : ri;
        const [anchorStart, anchorEnd] = verticalMergeSpan(table, anchor, ci);
        setRange([
          Math.min(anchorStart, target),
          Math.max(anchorEnd, targetEnd),
          ci,
        ]);
        focus(target, ci);
        return;
      }
      if (e.key === "Escape") {
        e.currentTarget.blur();
        return;
      }
      if (
        e.key === "Tab" ||
        e.key === "Enter" ||
        (e.key === "ArrowUp" && e.currentTarget.selectionStart === 0) ||
        (e.key === "ArrowDown" && e.currentTarget.selectionEnd === value.length)
      ) {
        e.preventDefault();
        navigate(ri, ci, e.key, e.shiftKey);
      }
    },
    [table, range, selectionAnchor, focus, navigate],
  );

  const onPasteCell = useCallback(
    (ri: number, ci: number, e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const text = e.clipboardData.getData("text/plain");
      if (/[\t\n\r]/.test(text)) {
        e.preventDefault();
        change((t) => pasteGrid(t, text, ri, ci));
      }
    },
    [change],
  );

  return (
    // The section becomes a modal dialog when expanded; its handler traps descendant focus.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      ref={section}
      className={`document-table-editor${expanded ? " document-table-editor--expanded" : ""}`}
      role={expanded ? "dialog" : undefined}
      aria-modal={expanded ? true : undefined}
      aria-label={
        expanded ? "Expanded document table" : "Document table editor"
      }
      onKeyDown={(e) => {
        if (
          e.defaultPrevented ||
          (e.target instanceof HTMLElement && e.target.closest('[role="menu"]'))
        )
          return;
        if (expanded && e.key === "Escape" && !settingsOpen && !importing) {
          e.preventDefault();
          setExpanded(false);
        }
        if (
          expanded &&
          e.key === "Tab" &&
          e.target instanceof HTMLElement &&
          section.current?.contains(e.target)
        ) {
          const items = Array.from(
            section.current.querySelectorAll<HTMLElement>(
              'button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]',
            ),
          );
          const first = items[0],
            last = items.at(-1);
          if (e.shiftKey && e.target === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && e.target === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      <div className="document-table-toolbar">
        {/* design-standard §7 exemption: inline spreadsheet title input */}
        {/* eslint-disable-next-line local/feature-policy */}
        <input
          disabled={disabled}
          aria-label="Table label"
          value={table.label ?? ""}
          placeholder="Table title"
          className="document-table-label"
          onChange={(e) =>
            change((t) => {
              t.label = e.target.value || null;
            })
          }
        />
        <div className="document-table-toolbar-group document-table-toolbar-group--import">
          <Button
            type="button"
            disabled={disabled}
            variant="ghost"
            size="sm"
            title="Import Excel"
            onClick={() => setImporting(true)}
          >
            <FileSpreadsheet />
            Import Excel
          </Button>
        </div>
        <div
          className="document-table-toolbar-group document-table-toolbar-group--history"
          role="group"
          aria-label="Table history"
        >
          <Button
            type="button"
            disabled={disabled || !past.length}
            variant="ghost"
            size="sm"
            className="document-table-icon-action"
            aria-label="Undo"
            title="Undo"
            onClick={undo}
          >
            <Undo2 />
          </Button>
          <Button
            type="button"
            disabled={disabled || !future.length}
            variant="ghost"
            size="sm"
            className="document-table-icon-action"
            aria-label="Redo"
            title="Redo"
            onClick={redo}
          >
            <Redo2 />
          </Button>
        </div>
        <div className="document-table-toolbar-group document-table-toolbar-group--view">
          {/* A div, not a label: a label would re-open the searchable list when an option inside it is clicked. */}
          <div className="document-table-density">
            <span>View</span>
            <Select
              aria-label="Table density"
              className="document-table-select"
              value={density}
              onChange={(e) => setDensity(e.target.value as typeof density)}
            >
              <option value="document">Document</option>
              <option value="compact">Compact</option>
              <option value="comfortable">Comfortable</option>
            </Select>
          </div>
          <div
            className="document-table-view-toggle"
            role="group"
            aria-label="Table sizing"
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Fit width"
              title="Fit width"
              aria-pressed={fit === "width"}
              onClick={() => setFitPreference("width")}
            >
              <MoveHorizontal />
              <span>Width</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Fit content"
              title="Fit content"
              aria-pressed={fit === "content"}
              onClick={() => setFitPreference("content")}
            >
              <AlignLeft />
              <span>Content</span>
            </Button>
          </div>
          <Button
            ref={expandButton}
            data-collapse={expanded ? "" : undefined}
            type="button"
            variant="ghost"
            size="sm"
            className="document-table-icon-action"
            aria-label={expanded ? "Collapse table" : "Expand table"}
            title={expanded ? "Collapse table" : "Expand table"}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
        </div>
        <div className="document-table-toolbar-group document-table-toolbar-group--manage">
          <Button
            type="button"
            disabled={disabled}
            variant={table.hideHeaders ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={table.hideHeaders}
            title={
              table.hideHeaders
                ? "Table headers hidden in PDF (Click to show)"
                : "Hide table headers in PDF (Click to hide)"
            }
            onClick={() =>
              change((t) => {
                t.hideHeaders = !t.hideHeaders;
              })
            }
            className={cn(
              "gap-1.5 min-h-8 text-xs font-medium cursor-pointer",
              table.hideHeaders &&
                "bg-brand/10 text-brand border border-brand/20 font-semibold",
            )}
          >
            {table.hideHeaders ? (
              <EyeOff className="h-3.5 w-3.5" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            <span>
              {table.hideHeaders
                ? "Headers Hidden in PDF"
                : "Hide Headers in PDF"}
            </span>
          </Button>
          <Popover
            open={shortcutsOpen}
            onOpenChange={setShortcutsOpen}
            label="Keyboard shortcuts"
            constrainHeight
            className="document-table-shortcuts-popover"
            trigger={
              <Button
                type="button"
                variant={shortcutsOpen ? "secondary" : "ghost"}
                size="sm"
                className="document-table-shortcuts-trigger"
                aria-label="Keyboard shortcuts"
                aria-expanded={shortcutsOpen}
                title="Keyboard shortcuts"
                onClick={() => setShortcutsOpen((open) => !open)}
              >
                <Keyboard aria-hidden="true" />
                <span>Shortcuts</span>
              </Button>
            }
          >
            <div className="document-table-shortcuts-content">
              <p className="document-table-shortcuts-title">
                Keyboard shortcuts
              </p>
              <p className="document-table-instructions">
                Tab or Enter moves between cells. Shift+Enter adds a line.
                Shift-click or Shift+Arrow Up/Down selects rows in one column;
                use its column menu to merge. Focus the grid for Ctrl/Cmd+Z to
                undo; Ctrl/Cmd+Shift+Z or Ctrl+Y redoes.
              </p>
            </div>
          </Popover>
          <Button
            type="button"
            disabled={disabled}
            variant="ghost"
            size="sm"
            aria-label="Columns & Settings"
            title="Columns & Settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 />
            {(table.hiddenColumns?.length ?? 0) > 0
              ? `Columns (${table.hiddenColumns!.length} hidden)`
              : "Columns"}
          </Button>
          <Button
            type="button"
            disabled={disabled}
            variant="ghost"
            size="sm"
            title="Add column"
            onClick={() => addColumn()}
          >
            <Plus />
            Add column
          </Button>
        </div>
      </div>
      <p id={`${id}-instructions`} className="sr-only">
        Tab or Enter moves between cells. Shift+Enter adds a line. Shift-click
        or Shift+Arrow Up/Down selects rows in one column; use its column menu
        to merge. Focus the grid for Ctrl/Cmd+Z to undo; Ctrl/Cmd+Shift+Z or
        Ctrl+Y redoes.
      </p>
      {metricsFailure && (
        <InlineAlert tone="warning">
          Document font measurements are unavailable. Column proportions are
          approximate; PDF preview remains authoritative.
        </InlineAlert>
      )}
      {measure && !printLayout && (
        <InlineAlert tone="warning">
          This table does not fit the document layout. Adjust column widths,
          font size or page orientation in Columns before exporting.
        </InlineAlert>
      )}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {gridWidth < 640 && fit === "content" && <p className="text-xs text-muted-foreground">Swipe across the table to edit more columns. Use Fit width above to see the whole table.</p>}
      {hasAutoAmount(table) && <p className="text-xs text-muted-foreground">A quantity label such as L/S counts as one unit. Enter a number when the quantity is different.</p>}
      {amountIssue && <InlineAlert tone="error">{amountIssue.row === 0 ? "Check the table's numeric column settings before saving or previewing." : `Enter a valid number in row ${amountIssue.row}, column ${amountIssue.column} before saving or previewing.`}</InlineAlert>}
      {/* The focusable grid region owns table history shortcuts, while inputs retain native undo. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={grid}
        className="document-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Editable document table"
        aria-describedby={`${id}-instructions`}
        onKeyDown={(e) => {
          // Text inputs retain native text undo. Table history applies while the grid itself owns focus.
          if (
            (e.ctrlKey || e.metaKey) &&
            e.target === grid.current &&
            ["z", "y"].includes(e.key.toLowerCase())
          ) {
            e.preventDefault();
            if (e.key.toLowerCase() === "y" || e.shiftKey) redo();
            else undo();
          }
        }}
      >
        {/* design-standard §7 exemption: merged-cell spreadsheet grid */}
        {/* eslint-disable-next-line local/feature-policy */}
        <table
          role="grid"
          aria-label="Editable document cells"
          className={`document-table-grid document-table-grid--${fit}`}
          data-density={density}
          style={
            {
              ...(fit === "content"
                ? {
                    width:
                      Math.max(totalWeight * 1.5, table.headers.length * 100) +
                      48,
                  }
                : {}),
              "--document-table-font-size":
                density === "document" && printLayout
                  ? `${printLayout.fontSize * displayScale}px`
                  : density === "compact"
                    ? "0.75rem"
                    : "0.8125rem",
              "--document-table-padding":
                density === "document" && printLayout
                  ? `${printLayout.hPadding * displayScale}px`
                  : density === "compact"
                    ? "var(--space-4)"
                    : "var(--space-8)",
              "--document-table-v-padding": density === "document" && printLayout ? `${printLayout.vPadding * displayScale}px` : density === "compact" ? "var(--space-4)" : "var(--space-8)",
              "--document-table-cell-height":
                density === "document" && printLayout
                  ? `${(printLayout.fontSize * 1.2 + printLayout.vPadding * 2) * displayScale}px`
                  : density === "compact"
                    ? "var(--space-32)"
                    : "var(--control-md)",
              "--document-table-min-inline-size": `${table.headers.length * 64 + 48}px`,
            } as CSSProperties
          }
        >
          <colgroup>
            {weights.map((weight, i) => (
              <col
                key={i}
                style={{
                  width:
                    fit === "width"
                      ? (Math.max(0, gridWidth - 49) * weight) / totalWeight
                      : (Math.max(
                          totalWeight * 1.5,
                          table.headers.length * 100,
                        ) *
                          weight) /
                        totalWeight,
                }}
              />
            ))}
            <col style={{ width: 48 }} />
          </colgroup>
          <thead>
            <tr>
              {table.headers.map((header, ci) => {
                const { thAlign } = getColumnAlignment(table, ci, false);
                const allowed = canMergeColumn(table, ci);
                const isHidden = table.hiddenColumns?.includes(ci) ?? false;
                return (
                  <th
                    key={ci}
                    scope="col"
                    className={cn(thAlign, isHidden && "opacity-50")}
                    title={isHidden ? "Hidden in PDF & view" : undefined}
                  >
                    {/* design-standard §7 exemption: spreadsheet column header textarea */}
                    {/* eslint-disable-next-line local/feature-policy */}
                    <textarea
                      disabled={disabled}
                      aria-label={`Column ${ci + 1} header`}
                      value={header}
                      rows={2}
                      placeholder={`Column ${ci + 1}`}
                      className="document-table-heading"
                      onChange={(e) =>
                        change((t) => {
                          t.headers[ci] = e.target.value;
                        })
                      }
                    />
                    <div className="document-table-header-tools">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            className="document-table-column-menu"
                            disabled={disabled}
                            variant="ghost"
                            size="sm"
                            aria-label={`Column ${ci + 1} options`}
                            title={`Column ${ci + 1} options`}
                          >
                            <MoreVertical />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          className="document-table-menu"
                          align="start"
                        >
                          <DropdownMenuLabel>Column {ci + 1}</DropdownMenuLabel>
                          <DropdownMenuItem onSelect={() => addColumn(ci)}>
                            Insert column before
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => addColumn(ci + 1)}>
                            Insert column after
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={ci === 0}
                            onSelect={() => moveColumn(ci, ci - 1)}
                          >
                            Move {header || `Column ${ci + 1}`} left
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={ci === table.headers.length - 1}
                            onSelect={() => moveColumn(ci, ci + 1)}
                          >
                            Move {header || `Column ${ci + 1}`} right
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={disabled || table.headers.length <= 1}
                            onSelect={() => removeColumn(ci)}
                          >
                            Remove {header || `Column ${ci + 1}`} column
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={
                              disabled ||
                              (!isHidden &&
                                table.headers.length -
                                  (table.hiddenColumns?.length ?? 0) <=
                                  1)
                            }
                            onSelect={() => toggleColumnHidden(ci)}
                          >
                            {isHidden
                              ? "Show in PDF & view"
                              : "Hide in PDF & view"}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {!allowed && (
                            <DropdownMenuLabel>
                              {protectedColumnReason(table, ci)}
                            </DropdownMenuLabel>
                          )}
                          <DropdownMenuItem
                            disabled={
                              !allowed || disabled || !table.rows.length
                            }
                            onSelect={() =>
                              change((t) => {
                                autoMergeColumn(t, ci);
                              })
                            }
                          >
                            Auto merge consecutive equal cells
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={
                              !allowed ||
                              disabled ||
                              !selectedRange ||
                              selectedRange[2] !== ci ||
                              selectedRange[0] === selectedRange[1]
                            }
                            onSelect={() => {
                              if (selectedRange)
                                change((t) => {
                                  mergeColumnCells(
                                    t,
                                    ci,
                                    selectedRange[0],
                                    selectedRange[1],
                                  );
                                });
                            }}
                          >
                            Merge selected rows in this column
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!allowed || disabled}
                            onSelect={() =>
                              change((t) => {
                                if (selectedRange && selectedRange[2] === ci)
                                  unmergeColumnCells(
                                    t,
                                    ci,
                                    selectedRange[0],
                                    selectedRange[1],
                                  );
                                else unmergeColumnCells(t, ci);
                              })
                            }
                          >
                            {selectedRange && selectedRange[2] === ci
                              ? "Unmerge selected rows in this column"
                              : "Unmerge all cells in this column"}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={disabled}
                            onSelect={() => splitHorizontalColumn(ci)}
                          >
                            Split horizontal merges in this column
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {separator("column", ci)}
                  </th>
                );
              })}
              <th scope="col">
                <span className="sr-only">Row actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, ri) => {
              const heading = isHeaderRow(table, ri);
              const selectedCol = selected[0] === ri ? selected[1] : null;
              const inRangeColMap: Record<number, boolean> = {};
              if (selectedRange) {
                const ci = selectedRange[2];
                const span = tableSpans[ri]?.[ci];
                const bottom = span ? ri + span.rowSpan - 1 : ri;
                if (ri <= selectedRange[1] && bottom >= selectedRange[0]) {
                  inRangeColMap[ci] = true;
                }
              }
              const rowAlignments = table.headers.map((_, ci) =>
                getColumnAlignment(table, ci, heading),
              );
              const computedMinor =
                hasAutoAmount(table) && !heading
                  ? toMinor(
                      computedAmountForRow(table, ri),
                      exponentForCurrency(currency),
                    )
                  : null;

              return (
                <MemoizedTableRow
                  key={ri}
                  ri={ri}
                  row={row}
                  rowHeight={density === "document" && printLayout
                    ? (table.rowHeights?.[ri] ?? printLayout.fontSize * 1.2 + printLayout.vPadding * 2) * displayScale
                    : table.rowHeights?.[ri] ?? (density === "comfortable" ? 40 : 28)}
                  heading={heading}
                  disabled={disabled}
                  currency={currency}
                  id={id}
                  selectedCol={selectedCol}
                  inRangeColMap={inRangeColMap}
                  spans={tableSpans[ri] ?? []}
                  alignments={rowAlignments}
                  centerMergedCells={Boolean(table.centerMergedCells)}
                  headers={table.headers}
                  hasAutoAmt={hasAutoAmount(table)}
                  amountColIndex={table.amountColumnIndex}
                  computedMinor={computedMinor}
                  onFocusCell={(r, c) => setSelected([r, c])}
                  onClickCell={(r, c, shift) => selectCell(r, c, shift)}
                  onChangeCell={changeCell}
                  onKeyDownCell={onKeyDownCell}
                  onPasteCell={onPasteCell}
                  onRowAction={rowAction}
                  separator={separator}
                  canMoveUp={ri > 0}
                  canMoveDown={ri < table.rows.length - 1}
                />
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="document-table-footer">
        {selectedRange && (
          <p className="document-table-selection-hint" role="status">
            Rows {selectedRange[0] + 1}–{selectedRange[1] + 1} selected in
            column {selectedRange[2] + 1}.{" "}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRange(null)}
            >
              Clear selection
            </Button>
          </p>
        )}
        <div className="document-table-actions">
          <Button
            type="button"
            disabled={disabled}
            variant="secondary"
            size="sm"
            onClick={() =>
              change((t) => {
                t.rows.push(t.headers.map(() => ""));
                t.rowHeights?.push(40);
              })
            }
          >
            <Plus />
            Add row
          </Button>
          <Button
            type="button"
            disabled={disabled}
            variant="ghost"
            size="sm"
            onClick={() =>
              change((t) => {
                addHeaderRow(t);
                t.rowHeights?.push(40);
              })
            }
          >
            Add heading row
          </Button>
        </div>
        {table.showSubtotal && (
          <div className="document-table-subtotal">
            Table Subtotal:{" "}
            <MoneyText
              minor={subtotalMinor(table, exponentForCurrency(currency))}
              currency={currency}
            />
          </div>
        )}
      </div>

      {/* 4. Modal Dialogs: Import Spreadsheet & Settings */}
      {importing && (
        <TableImportDialog
          existing={table}
          onImport={commit}
          close={() => setImporting(false)}
        />
      )}

      <Dialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        title="Columns & Table Settings"
        description="Configure column templates, automated calculations, and PDF styling."
        footer={
          <Button
            variant="primary"
            size="sm"
            onClick={() => setSettingsOpen(false)}
          >
            Done
          </Button>
        }
      >
        <div className="space-y-4 py-2 text-xs">
          {/* Quick Column Templates */}
          <div>
            <label
              htmlFor={`${id}-template`}
              className="block font-semibold text-foreground mb-1.5"
            >
              Column Template
            </label>
            <Select
              id={`${id}-template`}
              className="document-table-select"
              disabled={disabled}
              defaultValue=""
              onChange={(e) =>
                change((t) => {
                  const detailed = e.target.value === "detailed";
                  const simple = e.target.value === "simple";
                  t.headers = simple
                    ? ["#", "Item description", "Amount"]
                    : detailed
                      ? [
                          "#",
                          "Item description",
                          "Unit",
                          "Quantity",
                          "Rate",
                          "Amount",
                        ]
                      : ["#", "Item description", "Quantity", "Rate", "Amount"];
                  t.rows = t.rows.map((row) =>
                    t.headers.map((_, i) => row[i] ?? ""),
                  );
                  t.amountColumnIndex = t.headers.length - 1;
                  t.quantityColumnIndex = simple ? null : detailed ? 3 : 2;
                  t.rateColumnIndex = simple ? null : detailed ? 4 : 3;
                  t.columnWidths = null;
                })
              }
            >
              <option value="">Choose preset template...</option>
              <option value="standard">Standard (Qty × Rate = Amount)</option>
              <option value="detailed">
                Detailed (Unit, Qty, Rate, Amount)
              </option>
              <option value="simple">Simple (Description & Amount)</option>
            </Select>
          </div>

          {/* Manage Columns Section in Settings Modal */}
          <div className="pt-2 border-t border-border/60 space-y-2">
            <div className="flex items-center justify-between">
              <span className="block font-semibold text-foreground">
                Current Columns ({table.headers.length})
              </span>
              {/* eslint-disable-next-line local/feature-policy */}
              <button
                type="button"
                disabled={disabled}
                onClick={() => addColumn()}
                className="text-xs text-brand hover:underline inline-flex items-center gap-1 font-medium cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>Add new column</span>
              </button>
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {table.headers.map((h, i) => {
                const isHidden = table.hiddenColumns?.includes(i) ?? false;
                return (
                <div
                  key={i}
                  className={cn(
                    "flex items-center gap-2 bg-surface-subtle/50 p-1.5 border border-border/60",
                    isHidden && "opacity-60",
                  )}
                >
                  <span className="text-muted-foreground font-mono text-xs w-5 text-center">
                    {i + 1}
                  </span>
                  {/* eslint-disable-next-line local/feature-policy */}
                  <input
                    type="text"
                    disabled={disabled}
                    aria-label={`Settings column ${i + 1} header`}
                    value={h}
                    onChange={(e) =>
                      change((t) => {
                        t.headers[i] = e.target.value;
                      })
                    }
                    className="flex-1 min-h-7 px-2 text-xs border border-border bg-surface text-foreground font-medium"
                  />
                  <div className="flex items-center gap-1">
                    {/* eslint-disable-next-line local/feature-policy */}
                    <button
                      type="button"
                      disabled={
                        disabled ||
                        (!isHidden &&
                          table.headers.length -
                            (table.hiddenColumns?.length ?? 0) <=
                            1)
                      }
                      onClick={() => toggleColumnHidden(i)}
                      aria-label={isHidden ? `Show column ${i + 1}` : `Hide column ${i + 1}`}
                      title={
                        isHidden
                          ? "Hidden in PDF & view — click to show"
                          : "Visible in PDF & view — click to hide"
                      }
                      className={cn(
                        "h-6 w-6 inline-flex items-center justify-center cursor-pointer disabled:opacity-20",
                        isHidden
                          ? "text-brand"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {isHidden ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {/* eslint-disable-next-line local/feature-policy */}
                    <button
                      type="button"
                      disabled={disabled || i === 0}
                      onClick={() => moveColumn(i, i - 1)}
                      title="Move up"
                      className="h-6 w-6 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-20 cursor-pointer"
                    >
                      <ChevronUp className="h-3.5 w-3.5" />
                    </button>
                    {/* eslint-disable-next-line local/feature-policy */}
                    <button
                      type="button"
                      disabled={disabled || i === table.headers.length - 1}
                      onClick={() => moveColumn(i, i + 1)}
                      title="Move down"
                      className="h-6 w-6 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-20 cursor-pointer"
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                    {/* eslint-disable-next-line local/feature-policy */}
                    <button
                      type="button"
                      disabled={disabled || table.headers.length <= 1}
                      onClick={() => removeColumn(i)}
                      title="Delete column"
                      className="h-6 w-6 inline-flex items-center justify-center text-muted-foreground hover:text-destructive disabled:opacity-20 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );})}
            </div>
          </div>

          {/* Column Roles */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-border/60">
            {(
              [
                ["amountColumnIndex", "Amount column"],
                ["quantityColumnIndex", "Quantity column"],
                ["rateColumnIndex", "Rate column"],
              ] as const
            ).map(([key, label]) => (
              <div key={key}>
                <label
                  htmlFor={`${id}-${key}`}
                  className="block font-medium text-muted-foreground mb-1"
                >
                  {label}
                </label>
                <Select
                  id={`${id}-${key}`}
                  className="document-table-select"
                  disabled={disabled}
                  value={table[key] ?? ""}
                  onChange={(e) =>
                    change((t) => {
                      t[key] =
                        e.target.value === "" ? null : Number(e.target.value);
                    })
                  }
                >
                  <option value="">None</option>
                  {table.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </Select>
              </div>
            ))}
          </div>

          {/* Display Toggles */}
          <div className="pt-2 border-t border-border/60 space-y-2">
            <span className="block font-semibold text-foreground mb-1">
              Display & PDF Options
            </span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["showSubtotal", "Show table subtotal"],
                  ["showTotal", "Show document total"],
                  ["boxedTotal", "Box total in PDF"],
                  ["centerMergedCells", "Center merged cells"],
                  ["hideHeaders", "Hide table headers in PDF"],
                ] as const
              )
                .filter(([k]) => isLast || k !== "showTotal")
                .map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-2 cursor-pointer select-none"
                  >
                    {/* eslint-disable-next-line local/feature-policy */}
                    <input
                      disabled={disabled}
                      type="checkbox"
                      checked={Boolean(table[key])}
                      onChange={(e) =>
                        change((t) => {
                          t[key] = e.target.checked;
                        })
                      }
                      className="border-border text-brand focus:ring-brand"
                    />
                    <span className="text-foreground">{label}</span>
                  </label>
                ))}
            </div>
          </div>

          {/* PDF Sizing & Orientation */}
          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-border/60">
            <div>
              <label
                htmlFor={`${id}-fontSize`}
                className="block font-medium text-muted-foreground mb-1"
              >
                Document font size
              </label>
              {/* eslint-disable-next-line local/feature-policy */}
              <input
                id={`${id}-fontSize`}
                disabled={disabled}
                type="number"
                min={6}
                max={32}
                value={table.fontSize ?? ""}
                placeholder="Default"
                onChange={(e) =>
                  change((t) => {
                    t.fontSize =
                      e.target.value === "" ? null : Number(e.target.value);
                  })
                }
                className="w-full min-h-8 px-2 border border-border bg-surface text-foreground font-mono"
              />
            </div>
            <div>
              <label
                htmlFor={`${id}-cellPadding`}
                className="block font-medium text-muted-foreground mb-1"
              >
                Document cell padding
              </label>
              {/* eslint-disable-next-line local/feature-policy */}
              <input
                id={`${id}-cellPadding`}
                disabled={disabled}
                type="number"
                min={0}
                max={30}
                value={table.cellPadding ?? ""}
                placeholder="Default"
                onChange={(e) =>
                  change((t) => {
                    t.cellPadding =
                      e.target.value === "" ? null : Number(e.target.value);
                  })
                }
                className="w-full min-h-8 px-2 border border-border bg-surface text-foreground font-mono"
              />
            </div>
            <div>
              <label
                htmlFor={`${id}-orientation`}
                className="block font-medium text-muted-foreground mb-1"
              >
                PDF Orientation
              </label>
              <Select
                id={`${id}-orientation`}
                className="document-table-select"
                disabled={disabled}
                value={table.orientation ?? ""}
                onChange={(e) =>
                  change((t) => {
                    t.orientation =
                      e.target.value === ""
                        ? null
                        : (e.target.value as "portrait" | "landscape");
                  })
                }
              >
                <option value="">Automatic</option>
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </Select>
            </div>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
