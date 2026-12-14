import { useRef, useState, type KeyboardEvent, type ClipboardEvent } from "react";
import type { FieldArrayWithId, UseFormReturn } from "react-hook-form";
import type { z } from "zod";
import { Plus, Trash2 } from "lucide-react";
import {
  Button,
  IconButton,
  InlineAlert,
  Combobox,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { formatHours } from "../../domain/number-format";
import { localCalendarDate } from "../../domain/dates";
import type { Project } from "../../api/resource-schemas";
import { useProjectSearch } from "../../api/record-search";
import { useWorkspace } from "../../app/workspace-context";
import {
  dayNamesFor,
  emptyRow,
  formatShortDate,
  hours,
  isRestDay,
  parseHours,
  sumHours,
  type Standards,
  type WeekRow,
  type weekFormSchema,
  type previewWeek,
} from "./model";

export type WeekFormValues = z.infer<typeof weekFormSchema>;
export type WeekFormFields = FieldArrayWithId<WeekFormValues, "rows", "fieldId">;

export const GENERAL_PROJECT = "General / Overhead";

function ProjectPicker({ label, value, disabled, known, onChange }: {
  label: string; value: number | null | undefined; disabled: boolean;
  known: readonly Pick<Project, "id" | "name">[];
  onChange: (id: number | null, name?: string) => void;
}) {
  const { modules } = useWorkspace();
  const search = useProjectSearch(modules.includes("projects"), value ?? undefined);
  const [typed, setTyped] = useState("");
  const selected = value ? known.find((project) => project.id === value) : undefined;
  const selectedMatches = selected && (!typed.trim() || selected.name.toLowerCase().includes(typed.trim().toLowerCase()));
  const choices = selectedMatches && !search.data.some((project) => project.id === selected.id) ? [selected, ...search.data] : search.data;
  const visible = typed.trim() ? choices.filter((project) => project.name.toLowerCase().includes(typed.trim().toLowerCase())) : choices;
  return <Combobox
    aria-label={label} value={value ? String(value) : null} disabled={disabled}
    options={[...(typed.trim() ? [] : [{ value: "", label: `${GENERAL_PROJECT} (None)` }]), ...visible.map((project) => ({ value: String(project.id), label: project.name }))]}
    onValueChange={(next) => { const id = next ? Number(next) : null; onChange(id, choices.find((project) => project.id === id)?.name); }}
    onQueryChange={(query) => { setTyped(query); search.setQuery(query); }} filterOptions={false} loading={search.isFetching}
    emptyText={search.isError ? "Projects could not be loaded." : "No matching projects."}
    placeholder={`${GENERAL_PROJECT} (None)`} clearable
  />;
}

type CellCoordinate = { row: number; day: number };

const cellSelector = ({ row, day }: CellCoordinate) =>
  `[data-week-cell="${row}-${day}"]`;

/** Sanitizes one pasted spreadsheet cell: trims spaces, currency prefixes, and trailing h/hrs suffixes. */
export function sanitizePastedCell(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/^[₹$€£]\s*/i, "")
    .replace(/\bAED\b\s*/gi, "")
    .replace(/\s*(hrs?|hours?|h)$/i, "")
    .trim();
}

/** Spreadsheet clipboard text -> rows of sanitized cells. A single plain value is not a block and returns undefined. */
export function parseClipboardBlock(text: string): string[][] | undefined {
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!/[\t\n]/.test(normalized)) return undefined;
  return normalized
    .split("\n")
    .map((line) => line.split("\t").map((cell) => sanitizePastedCell(cell)));
}

/**
 * The week-entry grid. Documented specialised region (design-standard §7): the raw `<table>` and the
 * cell `<input>`s stay because the shared DataTable cannot host editable cells with arrow/Enter/paste
 * navigation. Everything else (project select, buttons, alerts) uses the shared components.
 */
export function WeekGrid({
  form,
  fields,
  rows,
  days,
  standards,
  projects,
  preview,
  locked,
  inputsLocked,
  restrictedCell,
  restrictedRow,
  onAddRow,
  onAppendRows,
  onRemoveRow,
}: {
  form: UseFormReturn<WeekFormValues>;
  fields: readonly WeekFormFields[];
  rows: readonly WeekRow[];
  days: readonly string[];
  standards: Standards;
  projects: readonly Pick<Project, "id" | "name">[];
  preview: ReturnType<typeof previewWeek>;
  /** Structural edits (project, add/remove row) are blocked. */
  locked: boolean;
  /** Hour cells are blocked (a superset of `locked`). */
  inputsLocked: boolean;
  restrictedCell: (row: number, day: number) => boolean;
  restrictedRow: (row: number) => boolean;
  onAddRow: () => void;
  onAppendRows: (rows: WeekRow[]) => void;
  onRemoveRow: (row: number) => void;
}) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [knownProjectNames, setKnownProjectNames] = useState<Record<number, string>>({});
  const [pasteMessage, setPasteMessage] = useState("");
  const [pasteWarning, setPasteWarning] = useState("");
  const [lastRestPaste, setLastRestPaste] = useState<
    { row: number; day: number; value: string }[]
  >([]);
  const today = localCalendarDate(new Date());
  const weekDayNames = dayNamesFor(standards);
  const maxDaily = Math.min(24, standards.maxDaily ?? 24);

  const projectName = (projectId: number | null | undefined) =>
    projectId == null
      ? GENERAL_PROJECT
      : (projects.find((p) => p.id === projectId)?.name ?? knownProjectNames[projectId] ??
        `Project #${projectId}`);
  const names = rows.map((row) => projectName(row.projectId));
  /** Accessible name of a row: the project, plus "row N" only when two rows share a project. */
  const rowLabel = (r: number) =>
    names.filter((name) => name === names[r]).length > 1
      ? `${names[r]} (row ${r + 1})`
      : (names[r] ?? `Row ${r + 1}`);

  const enabledCell = (r: number, d: number) => {
    const cell = tableRef.current?.querySelector<HTMLInputElement>(
      cellSelector({ row: r, day: d }),
    );
    return cell && !cell.disabled ? cell : undefined;
  };
  /** Moves focus to the nearest enabled cell in a direction, skipping locked cells. */
  const move = (r: number, d: number, dr: number, dd: number) => {
    let row = r + dr;
    let day = d + dd;
    while (row >= 0 && row < fields.length && day >= 0 && day < 7) {
      const cell = enabledCell(row, day);
      if (cell) {
        cell.focus();
        cell.select();
        return true;
      }
      row += dr;
      day += dd;
    }
    return false;
  };

  const onCellKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    r: number,
    d: number,
  ) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const input = event.currentTarget;
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const length = input.value.length;
    const wholeSelected = start === 0 && end === length;
    // Horizontal keys move cells only when they cannot move the text caret.
    const atStart = (start === 0 && end === 0) || wholeSelected;
    const atEnd = (start === length && end === length) || wholeSelected;
    let handled = false;
    switch (event.key) {
      case "ArrowDown":
        handled = true;
        move(r, d, 1, 0);
        break;
      case "ArrowUp":
        handled = true;
        move(r, d, -1, 0);
        break;
      case "Enter":
        // Enter must never submit the form from a cell; it walks down the column (Shift+Enter up).
        handled = true;
        move(r, d, event.shiftKey ? -1 : 1, 0);
        break;
      case "ArrowLeft":
        if (atStart) {
          handled = true;
          move(r, d, 0, -1);
        }
        break;
      case "ArrowRight":
        if (atEnd) {
          handled = true;
          move(r, d, 0, 1);
        }
        break;
      case "Home":
        if (atStart) {
          handled = true;
          move(r, -1, 0, 1);
        }
        break;
      case "End":
        if (atEnd) {
          handled = true;
          move(r, 7, 0, -1);
        }
        break;
    }
    if (handled) event.preventDefault();
  };

  const onCellPaste = (
    event: ClipboardEvent<HTMLInputElement>,
    r: number,
    d: number,
  ) => {
    const block = parseClipboardBlock(event.clipboardData.getData("text"));
    if (!block) return;
    event.preventDefault();
    let filled = 0;
    let skipped = 0;
    let overCapCount = 0;
    const restCells: { row: number; day: number; value: string }[] = [];
    const overflow: WeekRow[] = [];
    block.forEach((cells, i) => {
      const target = r + i;
      const newRow = target >= fields.length ? emptyRow() : undefined;
      cells.forEach((cell, j) => {
        const day = d + j;
        if (day > 6) {
          skipped += 1;
          return;
        }
        const parsed = parseHours(cell);
        if (parsed !== null && parsed > maxDaily) {
          overCapCount += 1;
        }
        if (newRow) {
          newRow.hours[day] = cell;
          filled += 1;
          if (parsed && parsed > 0 && isRestDay(day, standards)) {
            restCells.push({ row: target, day, value: cell });
          }
        } else if (inputsLocked || restrictedCell(target, day)) {
          skipped += 1;
        } else {
          form.setValue(`rows.${target}.hours.${day}`, cell, {
            shouldDirty: true,
            shouldValidate: true,
          });
          filled += 1;
          if (parsed && parsed > 0 && isRestDay(day, standards)) {
            restCells.push({ row: target, day, value: cell });
          }
        }
      });
      if (newRow) overflow.push(newRow);
    });
    if (overflow.length > 0) onAppendRows(overflow);
    setLastRestPaste(restCells);
    setPasteMessage(
      `Pasted ${filled} ${filled === 1 ? "cell" : "cells"}${
        overflow.length > 0
          ? `, adding ${overflow.length} ${overflow.length === 1 ? "row" : "rows"}`
          : ""
      }${overCapCount > 0 ? `; ${overCapCount} ${overCapCount === 1 ? "cell exceeds" : "cells exceed"} the ${maxDaily}h daily limit` : ""}${skipped > 0 ? `; ${skipped} locked or out-of-range ${skipped === 1 ? "cell was" : "cells were"} skipped` : ""}.`,
    );
    setPasteWarning(
      restCells.length > 0
        ? `Pasting into non-working rest days (${restCells.length} ${restCells.length === 1 ? "cell" : "cells"}). Keep these entries or clear rest days.`
        : "",
    );
  };

  const invalid: { key: string; text: string }[] = [];
  const rowErrors = form.formState.errors.rows;
  if (Array.isArray(rowErrors))
    rowErrors.forEach((rowError, r) => {
      const cells: unknown = rowError?.hours;
      if (!Array.isArray(cells)) return;
      cells.forEach((cell: { message?: string } | undefined, d) => {
        if (cell?.message)
          invalid.push({
            key: `${r}-${d}`,
            text: `${rowLabel(r)}, ${weekDayNames[d]}: ${cell.message} Enter hours like 7.5 or 7:30.`,
          });
      });
    });

  return (
    <>
      <div className="week-grid-scroll">
        {/* design-standard §7 exemption: week-entry grid */}
        {/* eslint-disable-next-line local/feature-policy */}
        <table className="week-grid" ref={tableRef}>
          <caption className="sr-only">
            Hours by project and day. Arrow keys and Enter move between cells.
            Paste a block of cells from a spreadsheet to fill several days at
            once.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="week-grid-project">
                Project
              </th>
              {days.map((date, d) => (
                <th
                  key={date}
                  scope="col"
                  aria-current={date === today ? "date" : undefined}
                  className={cn(
                    "week-grid-day",
                    isRestDay(d, standards) && "week-grid-rest",
                    date === today && "week-grid-today",
                  )}
                >
                  <span>{weekDayNames[d]}</span>
                  <span className="week-grid-date">{formatShortDate(date)}</span>
                  {isRestDay(d, standards) && (
                    <span className="sr-only"> (rest day)</span>
                  )}
                </th>
              ))}
              <th scope="col" className="week-grid-total">
                Total
              </th>
              <th scope="col" className="week-grid-actions">
                <span className="sr-only">Row actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field, r) => {
              const rowTotal = sumHours(days.map((_, d) => hours(rows[r]?.hours[d])));
              const rowRestricted = restrictedRow(r);
              return (
                <tr key={field.fieldId}>
                  <th scope="row" className="week-grid-project">
                    <ProjectPicker
                      label={`Project for ${rowLabel(r)}`}
                      value={rows[r]?.projectId}
                      disabled={rowRestricted || locked}
                      known={projects}
                      onChange={(id, name) => {
                        if (id && name) setKnownProjectNames((previous) => ({ ...previous, [id]: name }));
                        form.setValue(`rows.${r}.projectId`, id, { shouldDirty: true });
                      }}
                    />
                  </th>
                  {days.map((date, d) => {
                    const rest = isRestDay(d, standards);
                    const cellRestricted = restrictedCell(r, d);
                    const cellHours = hours(rows[r]?.hours[d]);
                    const dayExceedsCap =
                      maxDaily < 24 && preview.days[d]! > maxDaily;
                    const invalidCell =
                      !!form.formState.errors.rows?.[r]?.hours?.[d] ||
                      (dayExceedsCap && cellHours > 0);
                    const reg = form.register(`rows.${r}.hours.${d}`);
                    return (
                      <td key={date} className={cn(rest && "week-grid-rest")}>
                        {/* design-standard §7 exemption: week-entry grid */}
                        {/* eslint-disable-next-line local/feature-policy */}
                        <input
                          {...reg}
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          data-week-cell={`${r}-${d}`}
                          aria-label={`${rowLabel(r)} ${weekDayNames[d]} hours`}
                          aria-invalid={invalidCell || undefined}
                          aria-describedby={
                            invalidCell ? "week-grid-errors" : undefined
                          }
                          placeholder="—"
                          disabled={cellRestricted || inputsLocked}
                          className="input week-cell"
                          onKeyDown={(event) => onCellKeyDown(event, r, d)}
                          onPaste={(event) => onCellPaste(event, r, d)}
                        />
                      </td>
                    );
                  })}
                  <td className="week-grid-total">
                    {rowTotal > 0 ? formatHours(rowTotal) : "—"}
                  </td>
                  <td className="week-grid-actions">
                    {fields.length > 1 && !rowRestricted && (
                      <IconButton
                        label={`Remove ${rowLabel(r)} row`}
                        variant="ghost"
                        disabled={locked}
                        onClick={() => onRemoveRow(r)}
                      >
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="week-grid-project">
                Daily totals
              </th>
              {preview.days.map((total, d) => (
                <td
                  key={days[d]}
                  className={cn(isRestDay(d, standards) && "week-grid-rest")}
                >
                  {total > 0 ? formatHours(total) : "—"}
                </td>
              ))}
              <td className="week-grid-total">{formatHours(preview.total)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <Button variant="ghost" disabled={locked} onClick={onAddRow}>
        <Plus aria-hidden="true" />
        Add project row
      </Button>
      {pasteMessage && (
        <p role="status" className="field-hint">
          {pasteMessage}
        </p>
      )}
      {pasteWarning && lastRestPaste.length > 0 && (
        <InlineAlert
          tone="warning"
          title="Rest-day paste detected"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                for (const item of lastRestPaste) {
                  form.setValue(`rows.${item.row}.hours.${item.day}`, "", {
                    shouldDirty: true,
                    shouldValidate: true,
                  });
                }
                setLastRestPaste([]);
                setPasteWarning("");
              }}
            >
              Skip rest days
            </Button>
          }
        >
          {pasteWarning}
        </InlineAlert>
      )}
      {invalid.length > 0 && (
        <div id="week-grid-errors">
          <InlineAlert tone="error" title="Check the highlighted hours">
            <ul className="week-grid-error-list">
              {invalid.map((item) => (
                <li key={item.key}>{item.text}</li>
              ))}
            </ul>
          </InlineAlert>
        </div>
      )}
    </>
  );
}
