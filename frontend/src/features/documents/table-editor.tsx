import { useId, useRef, useState } from "react";
import {
  Button,
  FormField,
  Input,
  Textarea,
  Select,
  MoneyText,
  InlineAlert,
} from "../../design-system";
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Trash2,
} from "lucide-react";
import {
  type CustomTable,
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
import { TableImportDialog } from "./table-import-dialog";
/** Domain grid: dimensions are user document data; entity tables use DataTable. */
export function DocumentTableEditor({
  table,
  currency,
  onChange,
  isLast = true,
  disabled = false,
}: {
  table: CustomTable;
  currency: string;
  onChange: (table: CustomTable) => void;
  isLast?: boolean;
  disabled?: boolean;
}) {
  const [selected, setSelected] = useState<[number, number]>([0, 0]);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const id = useId();
  const [r, c] = selected;
  function change(action: (next: CustomTable) => void) {
    if (disabled) return;
    try {
      const next = structuredClone(table);
      action(next);
      onChange(next);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Table could not be changed.");
    }
  }
  function moveColumn(from: number, to: number) {
    if (to < 0 || to >= table.headers.length) return;
    change((t) => {
      t.headers.splice(to, 0, t.headers.splice(from, 1)[0]!);
      t.rows.forEach((row) => row.splice(to, 0, row.splice(from, 1)[0] ?? ""));
      if (t.columnWidths)
        t.columnWidths.splice(to, 0, t.columnWidths.splice(from, 1)[0]!);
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
    });
  }
  function removeColumn(index: number) {
    change((t) => {
      if (t.headers.length <= 1)
        throw Error("Table must have at least one column");
      t.headers.splice(index, 1);
      t.rows.forEach((row) => row.splice(index, 1));
      t.columnWidths?.splice(index, 1);
      for (const key of [
        "amountColumnIndex",
        "quantityColumnIndex",
        "rateColumnIndex",
      ] as const) {
        const v = t[key];
        t[key] =
          v === index
            ? key === "amountColumnIndex"
              ? t.headers.length - 1
              : null
            : v !== null && v > index
              ? v - 1
              : v;
      }
    });
  }
  function resize(axis: "column" | "row", index: number, delta: number) {
    change((t) => {
      if (axis === "column") {
        t.columnWidths = Array.from(
          { length: t.headers.length },
          (_, i) => t.columnWidths?.[i] ?? 150,
        );
        t.columnWidths[index] = Math.min(
          2000,
          Math.max(60, t.columnWidths[index]! + delta),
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
  function focus(row: number, col: number) {
    const next = grid.current?.querySelector<HTMLTextAreaElement>(
      `[data-cell="${row}:${col}"]`,
    );
    next?.focus();
    next?.select();
  }
  function navigate(row: number, col: number, key: string, shift: boolean) {
    let rr = row,
      cc = col;
    for (let n = 0; n <= table.headers.length * (table.rows.length + 1); n++) {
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
        change((t) => t.rows.push(t.headers.map(() => "")));
        requestAnimationFrame(() => focus(rr, cc));
        return;
      }
      if (isEditable(table, rr, cc)) {
        focus(rr, cc);
        return;
      }
    }
  }
  function separator(axis: "column" | "row", index: number) {
    return (
      <span
        role="slider"
        aria-label={`Resize ${axis} ${index + 1}`}
        aria-disabled={disabled}
        aria-orientation={axis === "column" ? "vertical" : "horizontal"}
        aria-valuenow={
          axis === "column"
            ? (table.columnWidths?.[index] ?? 150)
            : (table.rowHeights?.[index] ?? 40)
        }
        aria-valuemin={axis === "column" ? 60 : 28}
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
  return (
    <section className="field-stack" aria-label="Document table editor">
      <fieldset aria-disabled={disabled} className="field-stack">
        <FormField label="Table label">
          <Input
            disabled={disabled}
            value={table.label ?? ""}
            onChange={(e) =>
              change((t) => {
                t.label = e.target.value || null;
              })
            }
          />
        </FormField>
        <div className="page-actions">
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() => change((t) => t.rows.push(t.headers.map(() => "")))}
          >
            Add row
          </Button>
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() => change((t) => addHeaderRow(t))}
          >
            Add heading row
          </Button>
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() =>
              change((t) => {
                t.headers.push(`Column ${t.headers.length + 1}`);
                t.rows.forEach((row) => row.push(""));
                t.columnWidths?.push(150);
                if (t.amountColumnIndex === null)
                  t.amountColumnIndex = t.headers.length - 1;
              })
            }
          >
            Add column
          </Button>
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() => setImporting(true)}
          >
            Import spreadsheet
          </Button>
        </div>
        <details>
          <summary>Table configuration</summary>
          <div className="field-stack">
            <FormField label="Column template">
              <Select
                disabled={disabled}
                defaultValue=""
                onChange={(e) =>
                  change((t) => {
                    const detailed = e.target.value === "detailed",
                      simple = e.target.value === "simple";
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
                        : [
                            "#",
                            "Item description",
                            "Quantity",
                            "Rate",
                            "Amount",
                          ];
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
                <option value="">Choose template</option>
                {["standard", "detailed", "simple"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </FormField>
            {(
              [
                "amountColumnIndex",
                "quantityColumnIndex",
                "rateColumnIndex",
              ] as const
            ).map((key) => (
              <FormField
                key={key}
                label={
                  key === "amountColumnIndex"
                    ? "Amount column"
                    : key === "quantityColumnIndex"
                      ? "Quantity column"
                      : "Rate column"
                }
              >
                <Select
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
              </FormField>
            ))}
            {(
              [
                "showSubtotal",
                "showTotal",
                "boxedTotal",
                "centerMergedCells",
              ] as const
            )
              .filter((k) => isLast || k !== "showTotal")
              .map((key) => (
                <FormField
                  key={key}
                  label={
                    {
                      showSubtotal: "Show table subtotal",
                      showTotal: "Show document total",
                      boxedTotal: "Box total",
                      centerMergedCells: "Center merged cells",
                    }[key]
                  }
                >
                  <Input
                    disabled={disabled}
                    type="checkbox"
                    checked={table[key]}
                    onChange={(e) =>
                      change((t) => {
                        t[key] = e.target.checked;
                      })
                    }
                  />
                </FormField>
              ))}
            {(["fontSize", "cellPadding"] as const).map((key) => (
              <FormField
                key={key}
                label={
                  key === "fontSize" ? "PDF font size" : "PDF cell padding"
                }
              >
                <Input
                  disabled={disabled}
                  type="number"
                  min={key === "fontSize" ? 6 : 0}
                  max={key === "fontSize" ? 32 : 30}
                  value={table[key] ?? ""}
                  onChange={(e) =>
                    change((t) => {
                      t[key] =
                        e.target.value === "" ? null : Number(e.target.value);
                    })
                  }
                />
              </FormField>
            ))}
            <FormField label="PDF orientation">
              <Select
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
                <option>portrait</option>
                <option>landscape</option>
              </Select>
            </FormField>
          </div>
        </details>
        <div className="page-actions" aria-label="Selected cell actions">
          <Button
            variant="ghost"
            disabled={
              disabled || !table.rows[r] || c >= table.headers.length - 1
            }
            onClick={() =>
              change((t) => {
                t.rows[r]![c + 1] = "<<";
              })
            }
          >
            Merge right
          </Button>
          <Button
            variant="ghost"
            disabled={disabled || !table.rows[r + 1]}
            onClick={() =>
              change((t) => {
                t.rows[r + 1]![c] = "^^";
              })
            }
          >
            Merge down
          </Button>
          <Button
            variant="ghost"
            disabled={disabled || !table.rows[r]}
            onClick={() =>
              change((t) => {
                const [a, b] = horizontalMergeSpan(t, r, c);
                for (let i = a + 1; i <= b; i++) t.rows[r]![i] = "";
                const [top, bottom] = verticalMergeSpan(t, r, c);
                for (let i = top + 1; i <= bottom; i++) t.rows[i]![c] = "";
              })
            }
          >
            Split selected merge
          </Button>
          <Button
            variant="ghost"
            disabled={disabled || !table.rows[r]}
            onClick={() => change((t) => convertToHeaderRow(t, r))}
          >
            Convert selected row to heading
          </Button>
          <Button
            variant="ghost"
            disabled={disabled || !table.rows[r]}
            onClick={() => change((t) => splitHeaderRow(t, r))}
          >
            Split heading row
          </Button>
        </div>
        <div
          ref={grid}
          className="document-grid-scroll"
          tabIndex={0}
          role="region"
          aria-label="Editable document table"
        >
          <table
            role="grid"
            aria-label="Editable document cells"
            className="document-grid"
          >
            <thead>
              <tr>
                {table.headers.map((h, i) => (
                  <th
                    key={i}
                    scope="col"
                    style={{
                      width: table.columnWidths?.[i] ?? 150,
                      minWidth: 60,
                    }}
                  >
                    <Input
                      disabled={disabled}
                      aria-label={`Column ${i + 1} header`}
                      value={h}
                      onChange={(e) =>
                        change((t) => {
                          t.headers[i] = e.target.value;
                        })
                      }
                    />
                    <div className="flex items-center justify-end gap-0.5 mt-1">
                      <button
                        type="button"
                        aria-label={`Move column ${i + 1} left`}
                        title={`Move column left`}
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-20 cursor-pointer"
                        disabled={disabled || i === 0}
                        onClick={() => moveColumn(i, i - 1)}
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move column ${i + 1} right`}
                        title={`Move column right`}
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-20 cursor-pointer"
                        disabled={disabled || i === table.headers.length - 1}
                        onClick={() => moveColumn(i, i + 1)}
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove column ${i + 1}`}
                        title={`Remove column`}
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 disabled:opacity-20 cursor-pointer"
                        disabled={disabled || table.headers.length <= 1}
                        onClick={() => removeColumn(i)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {separator("column", i)}
                  </th>
                ))}
                <th scope="col">Rows</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, ri) => (
                <tr key={ri} style={{ height: table.rowHeights?.[ri] ?? 40 }}>
                  {row.map((value, ci) => {
                    if (value === "<<" || value === "^^") return null;
                    const [, end] = horizontalMergeSpan(table, ri, ci);
                    const [, bottom] = verticalMergeSpan(table, ri, ci);
                    const heading = isHeaderRow(table, ri);
                    const computed =
                      hasAutoAmount(table) &&
                      ci === table.amountColumnIndex &&
                      !heading;
                    return (
                      <td
                        key={ci}
                        colSpan={end - ci + 1}
                        rowSpan={bottom - ri + 1}
                        onFocus={() => setSelected([ri, ci])}
                      >
                        {computed ? (
                          <MoneyText
                            minor={toMinor(
                              computedAmountForRow(table, ri),
                              exponentForCurrency(currency),
                            )}
                            currency={currency}
                          />
                        ) : (
                          <Textarea
                            disabled={disabled}
                            id={`${id}-${ri}-${ci}`}
                            data-cell={`${ri}:${ci}`}
                            aria-label={`Row ${ri + 1} ${heading ? "Heading" : table.headers[ci]}`}
                            value={value}
                            onChange={(e) =>
                              change((t) => {
                                t.rows[ri]![ci] = e.target.value;
                              })
                            }
                            onKeyDown={(e) => {
                              if (
                                e.nativeEvent.isComposing ||
                                (e.shiftKey && e.key === "Enter")
                              )
                                return;
                              if (e.key === "Escape") {
                                e.currentTarget.blur();
                                return;
                              }
                              if (
                                e.key === "Tab" ||
                                e.key === "Enter" ||
                                (e.key === "ArrowUp" &&
                                  e.currentTarget.selectionStart === 0) ||
                                (e.key === "ArrowDown" &&
                                  e.currentTarget.selectionEnd === value.length)
                              ) {
                                e.preventDefault();
                                navigate(ri, ci, e.key, e.shiftKey);
                              }
                            }}
                            onPaste={(e) => {
                              const text =
                                e.clipboardData.getData("text/plain");
                              if (/[\t\n\r]/.test(text)) {
                                e.preventDefault();
                                change((t) => pasteGrid(t, text, ri, ci));
                              }
                            }}
                          />
                        )}
                      </td>
                    );
                  })}
                  <td>
                    <div className="page-actions">
                      <Button
                        disabled={disabled}
                        variant="ghost"
                        onClick={() =>
                          change((t) => {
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
                      </Button>
                      <Button
                        disabled={disabled}
                        variant="ghost"
                        onClick={() =>
                          change((t) => {
                            t.rows.splice(
                              ri + 1,
                              0,
                              row.map((v) => (v === "^^" ? "" : v)),
                            );
                            t.rowHeights?.splice(
                              ri + 1,
                              0,
                              t.rowHeights[ri] ?? 40,
                            );
                          })
                        }
                      >
                        Duplicate row {ri + 1}
                      </Button>
                      {([-1, 1] as const).map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          aria-label={`Move row ${ri + 1} ${delta < 0 ? "up" : "down"}`}
                          title={`Move row ${delta < 0 ? "up" : "down"}`}
                          className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-20 cursor-pointer"
                          disabled={
                            disabled ||
                            ri + delta < 0 ||
                            ri + delta >= table.rows.length
                          }
                          onClick={() =>
                            change((t) => {
                              t.rows.splice(
                                ri + delta,
                                0,
                                t.rows.splice(ri, 1)[0]!,
                              );
                              if (t.rowHeights)
                                t.rowHeights.splice(
                                  ri + delta,
                                  0,
                                  t.rowHeights.splice(ri, 1)[0]!,
                                );
                            })
                          }
                        >
                          {delta < 0 ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      ))}
                      <button
                        type="button"
                        aria-label={`Delete row ${ri + 1}`}
                        title="Delete row"
                        disabled={disabled}
                        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 disabled:opacity-20 cursor-pointer"
                        onClick={() =>
                          change((t) => {
                            t.rows.splice(ri, 1);
                            t.rowHeights?.splice(ri, 1);
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {separator("row", ri)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {table.showSubtotal && (
          <p>
            Table subtotal:{" "}
            <MoneyText
              minor={subtotalMinor(table, exponentForCurrency(currency))}
              currency={currency}
            />
          </p>
        )}
      </fieldset>
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
      {importing && (
        <TableImportDialog
          existing={table}
          onImport={onChange}
          close={() => setImporting(false)}
        />
      )}
    </section>
  );
}
