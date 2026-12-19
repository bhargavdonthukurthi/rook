import { useId, useRef, useState, type ReactNode } from "react";
import { Button, Input } from "./controls";
import { Popover } from "./popover";
import { Dialog } from "./dialogs";
import {
  reconcileListing, type ListingColumn, type ListingPreferences,
} from "./operational-table-preferences";

/** Mount the body only while open, so Escape/outside dismissal discards unapplied choices. */
export function ListingPanel({ title, mobile, children }: {
  title: string;
  mobile: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const panelId = useId();
  function close() {
    setOpen(false);
    if (!mobile) trigger.current?.querySelector("button")?.focus();
  }
  if (mobile) {
    return (
      <Dialog
        title={title}
        description={title === "Columns" ? "Choose the fields shown on this device." : "Refine the records shown."}
        open={open}
        onOpenChange={setOpen}
        trigger={<Button variant="secondary">{title}</Button>}
      >
        {open && children(close)}
      </Dialog>
    );
  }
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={title}
      constrainHeight
      className="listing-popover"
      trigger={
        <span ref={trigger}>
          <Button variant="secondary" aria-expanded={open} aria-controls={open ? panelId : undefined}
            onClick={() => setOpen(!open)}>{title}</Button>
        </span>
      }
    >
      <div id={panelId}>{children(close)}</div>
    </Popover>
  );
}

/** Separate from the sort button. Pointer capture also completes a drag outside the header. */
export function ColumnResize({ column, width, onResize }: {
    column: ListingColumn;
    width: number;
    onResize: (width: number) => void;
  }) {
    const start = useRef<{ x: number; width: number; direction: number } | null>(null);
    return (
      <div role="slider" tabIndex={0} className="listing-resize" aria-label={`Resize ${column.label}`}
        aria-valuemin={column.min} aria-valuemax={column.max} aria-valuenow={width} aria-valuetext={`${width} pixels`}
        title={`Drag to resize ${column.label}, or use the arrow keys`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const direction = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
          start.current = { x: event.clientX, width, direction };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onLostPointerCapture={() => { start.current = null; }}
        onPointerUp={(event) => {
          if (start.current) {
            onResize(start.current.width + (event.clientX - start.current.x) * start.current.direction);
            start.current = null;
          }
        }}
        onKeyDown={(event) => {
          const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
          const step = rtl ? -8 : 8;
          const next = event.key === "ArrowRight" ? width + step : event.key === "ArrowLeft" ? width - step
            : event.key === "ArrowUp" ? width + 8 : event.key === "ArrowDown" ? width - 8
            : event.key === "Home" ? column.min : event.key === "End" ? column.max : undefined;
          if (next !== undefined) {
            event.preventDefault();
            onResize(next);
          }
        }}
      />
    );
}

export function ColumnEditor({ columns, current, onApply, close }: {
  columns: ListingColumn[];
  current: ListingPreferences;
  onApply: (value: ListingPreferences) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState(current);
  const [search, setSearch] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const prefs = reconcileListing(columns, draft);
  const byId = new Map(columns.map((column) => [column.id, column]));
  const listed = prefs.columnOrder.filter((id) =>
    byId.get(id)!.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  function move(id: string, delta: number) {
    const order = [...prefs.columnOrder];
    const index = order.indexOf(id);
    order.splice(index, 1);
    order.splice(index + delta, 0, id);
    setDraft({ ...prefs, columnOrder: order });
    setAnnouncement(`${byId.get(id)!.label}, position ${index + delta + 1} of ${order.length}`);
  }
  return (
    <div className="listing-column-editor">
      {columns.length > 6 && (
        <Input type="search" aria-label="Find a column" placeholder="Find a column" value={search}
          onChange={(event) => setSearch(event.target.value)} />
      )}
      <ul className="listing-column-list" aria-label="Available columns">
        {listed.map((id) => {
          const col = byId.get(id)!;
          const index = prefs.columnOrder.indexOf(id);
          return (
            <li key={id}>
              <label>
                <input type="checkbox" checked={prefs.columnVisibility[id]} disabled={col.required}
                  onChange={(event) => setDraft({ ...prefs, columnVisibility: {
                    ...prefs.columnVisibility, [id]: event.target.checked,
                  } })} />
                {col.label}{col.required && <small>Required</small>}
              </label>
              <div className="listing-column-buttons">
                <Button variant="secondary" size="sm" aria-label={`Move ${col.label} earlier`}
                  disabled={index === 0 || !!search} onClick={() => move(id, -1)}>↑</Button>
                <Button variant="secondary" size="sm" aria-label={`Move ${col.label} later`}
                  disabled={index === prefs.columnOrder.length - 1 || !!search} onClick={() => move(id, 1)}>↓</Button>
              </div>
              <label className="listing-column-width">Width
                <input type="range" min={col.min} max={col.max} value={prefs.columnWidths[id]}
                  aria-label={`Width of ${col.label}`} aria-valuetext={`${prefs.columnWidths[id]} pixels`}
                  onChange={(event) => setDraft({ ...prefs, columnWidths: {
                    ...prefs.columnWidths, [id]: Number(event.target.value),
                  } })} />
                <span>{prefs.columnWidths[id]} px</span>
              </label>
            </li>
          );
        })}
      </ul>
      {listed.length === 0 && <p>No matching columns.</p>}
      <span className="sr-only" aria-live="polite">{announcement}</span>
      <div className="listing-column-buttons">
        <Button variant="ghost" onClick={() => {
          setDraft(reconcileListing(columns, null));
          setSearch("");
          setAnnouncement("Default columns restored. Apply to save.");
        }}>Reset defaults</Button>
        <Button onClick={() => { onApply(prefs); close(); }}>Apply</Button>
      </div>
    </div>
  );
}
