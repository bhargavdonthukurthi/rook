import { useMemo, useState, type PointerEventHandler } from "react";
import { useDraggable } from "@dnd-kit/core";
import { Columns2, Scissors, X, type LucideIcon } from "lucide-react";
import { Button, FormField, Input } from "../../../../design-system";
import { paletteGroups } from "./block-catalog";
import { TWO_COLUMN_ITEM, paletteId, type PaletteItem } from "./studio-dnd";
import type { TemplateCapabilityContext } from "../template-model";

function PaletteButton({
  item,
  label,
  description,
  icon: Icon,
  disabled,
  onAdd,
}: {
  item: PaletteItem;
  label: string;
  description: string;
  icon: LucideIcon;
  disabled?: boolean;
  onAdd: (item: PaletteItem) => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: paletteId(item),
    data: { kind: "palette", item },
    disabled,
  });
  return (
    <Button
      {...attributes}
      ref={setNodeRef}
      // Pointer drags only: Enter and Space on the button add the block, they do not lift it.
      onPointerDown={
        listeners?.onPointerDown as
          PointerEventHandler<HTMLButtonElement> | undefined
      }
      variant="secondary"
      className="studio-palette-item"
      data-dragging={isDragging || undefined}
      disabled={disabled}
      onClick={() => onAdd(item)}
    >
      <span className="studio-palette-icon" aria-hidden="true">
        <Icon />
      </span>
      <span className="studio-palette-text">
        <span className="studio-palette-label">{label}</span>
        <span className="studio-palette-desc">{description}</span>
      </span>
    </Button>
  );
}

/**
 * The Add tab: every block type, grouped. Click a block to add it (at the open "+" handle, else after the selected row,
 * else at the end) or drag it onto the sheet.
 */
export function AddPanel({
  readOnly,
  insertAt,
  rowCount,
  hasSelectedRow,
  schemaKind,
  capabilityContext,
  onAdd,
  onPageBreak,
  onCancelInsert,
}: {
  readOnly: boolean;
  /** Row position chosen with a "+" handle on the sheet, if one is open. */
  insertAt: number | null;
  rowCount: number;
  hasSelectedRow: boolean;
  schemaKind?: string;
  capabilityContext?: TemplateCapabilityContext;
  onAdd: (item: PaletteItem) => void;
  onPageBreak: () => void;
  onCancelInsert: () => void;
}) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return paletteGroups(schemaKind, capabilityContext)
      .map((section) => ({
        ...section,
        entries: section.entries.filter(
          (entry) =>
            !needle ||
            `${entry.label} ${entry.description}`
              .toLowerCase()
              .includes(needle),
        ),
      }))
      .filter((section) => section.entries.length > 0);
  }, [query, schemaKind, capabilityContext]);
  const needle = query.trim().toLowerCase();
  const showLayoutItems =
    !needle || "2-column row columns side by side page break".includes(needle);

  return (
    <div className="studio-panel" data-testid="add-panel">
      {insertAt !== null && (
        <div className="studio-insert-note" role="status">
          <span>
            {insertAt >= rowCount
              ? "Adding at the end of the page."
              : `Adding before row ${insertAt + 1}.`}{" "}
            Choose a block.
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={onCancelInsert}
            aria-label="Cancel adding at this position"
          >
            <X aria-hidden="true" />
            Cancel
          </Button>
        </div>
      )}
      <FormField
        label="Search blocks"
        hint="Press Enter to add the first match."
      >
        <Input
          type="search"
          value={query}
          placeholder="Table, signature, totals"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // Enter adds the first match; it never saves the template (the form around the studio would).
            event.preventDefault();
            const first = groups[0]?.entries[0];
            if (first && !readOnly && needle)
              onAdd({ kind: "block", type: first.type });
          }}
        />
      </FormField>
      {groups.map((section) => (
        <section
          key={section.group}
          className="studio-section"
          aria-label={section.group}
        >
          <h2 className="studio-section-title">{section.group}</h2>
          <div className="studio-palette-grid">
            {section.entries.map((entry) => (
              <PaletteButton
                key={entry.type}
                item={{ kind: "block", type: entry.type }}
                label={entry.label}
                description={entry.description}
                icon={entry.icon}
                disabled={readOnly}
                onAdd={onAdd}
              />
            ))}
          </div>
        </section>
      ))}
      {showLayoutItems && (
        <section className="studio-section" aria-label="Page structure">
          <h2 className="studio-section-title">Page structure</h2>
          <div className="studio-palette-grid">
            <PaletteButton
              item={TWO_COLUMN_ITEM}
              label="2-column row"
              description="Two blocks side by side"
              icon={Columns2}
              disabled={readOnly}
              onAdd={onAdd}
            />
            <Button
              variant="secondary"
              className="studio-palette-item"
              disabled={readOnly || !hasSelectedRow}
              onClick={onPageBreak}
            >
              <span className="studio-palette-icon" aria-hidden="true">
                <Scissors />
              </span>
              <span className="studio-palette-text">
                <span className="studio-palette-label">Page break</span>
                <span className="studio-palette-desc">
                  {hasSelectedRow
                    ? "Start a new page at the selected row (click again to remove)"
                    : "Select a row first"}
                </span>
              </span>
            </Button>
          </div>
        </section>
      )}
      {groups.length === 0 && !showLayoutItems && (
        <p className="field-hint">No block matches "{query}".</p>
      )}
    </div>
  );
}
