import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Button, Checkbox, FormField, Input } from "./controls";
import { Select } from "./select";
import { InlineAlert } from "./inline-alert";
import { Popover } from "./popover";
import { Dialog } from "./dialogs";
import {
  reconcileListing,
  useListingMobile,
  type ListingColumn,
  type ListingPreferences,
} from "./operational-table-preferences";

export type CustomFieldCreateInput = {
  label: string;
  field_type: "text" | "number" | "date" | "select" | "boolean";
  required: boolean;
  options: string[];
};

export type CustomFieldEditorConfig = {
  /** Human label for the entity derived from the current screen (e.g. "Project"). */
  entityLabel: string;
  /** True when the signed-in user has permission to create definitions for this entity. */
  canCreate: boolean;
  /** Persists the new definition on the backend and returns its table column ID (e.g. "custom:site_zone"). */
  onCreate: (input: CustomFieldCreateInput) => Promise<{
    columnId: string;
    label: string;
  }>;
};

/**
 * User-controlled expandable Advanced filter section.
 * Popover and Dialog both unmount their body on close, so local `expanded` state is seeded
 * once per open session from `initiallyOpen` and never reset by unrelated rerenders or edits.
 */
export function AdvancedFilterSection({
  initiallyOpen,
  children,
}: {
  initiallyOpen: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  return (
    <details
      className="listing-filter-advanced"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>Advanced</summary>
      <div className="listing-filter-fields">{children}</div>
    </details>
  );
}

/** Mount the body only while open, so Escape/outside dismissal discards unapplied choices. */
export function ListingPanel({
  title,
  triggerLabel,
  triggerIcon,
  triggerVariant = "secondary",
  triggerClassName,
  description,
  mobile,
  children,
}: {
  title: string;
  triggerLabel?: string;
  triggerIcon?: ReactNode;
  triggerVariant?: "secondary" | "ghost";
  triggerClassName?: string;
  description?: string;
  mobile?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const detectedMobile = useListingMobile();
  const isMobile = mobile ?? detectedMobile;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLSpanElement>(null);
  const panelId = useId();
  const isColumns = title === "Customize columns" || title === "Table options";
  const label = triggerLabel ?? (title === "Customize columns" ? "Table options" : title);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open && !isMobile && !isColumns) {
      trigger.current?.querySelector("button")?.focus();
    }
    wasOpen.current = open;
  }, [open, isMobile, isColumns]);
  const close = () => {
    setOpen(false);
  };
  if (isMobile || isColumns) {
    return (
      <Dialog
        title={title}
        size={isColumns ? "md" : "sm"}
        description={
          description ??
          (isColumns
            ? "Choose table display options and visible columns."
            : "Refine the records shown.")
        }
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button variant={triggerVariant} className={triggerClassName}>
            {triggerIcon}
            {label}
          </Button>
        }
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
        <span ref={trigger} className={triggerClassName}>
          <Button
            variant={triggerVariant}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={() => setOpen(!open)}
          >
            {triggerIcon}
            {label}
          </Button>
        </span>
      }
    >
      <div id={panelId}>{children(close)}</div>
    </Popover>
  );
}

function mergeCreatedColumnIntoDraft(
  baseColumns: ListingColumn[],
  draft: ListingPreferences,
  columnId: string,
): ListingPreferences {
  const reconciled = reconcileListing(baseColumns, draft);
  const withoutNew = reconciled.columnOrder.filter((id) => id !== columnId);
  const actionsIdx = withoutNew.indexOf("actions");
  const nextOrder = [...withoutNew];
  if (actionsIdx >= 0) nextOrder.splice(actionsIdx, 0, columnId);
  else nextOrder.push(columnId);
  return {
    ...reconciled,
    columnOrder: nextOrder,
    columnVisibility: {
      ...reconciled.columnVisibility,
      [columnId]: true,
    },
  };
}

export function ColumnEditor({
  columns,
  current,
  onApply,
  close,
  customFields,
}: {
  columns: ListingColumn[];
  current: ListingPreferences;
  onApply: (value: ListingPreferences) => void;
  close: () => void;
  customFields?: CustomFieldEditorConfig;
}) {
  const [draft, setDraft] = useState<ListingPreferences>(current);
  const [createdPendingCols, setCreatedPendingCols] = useState<
    Array<{ id: string; label: string }>
  >([]);
  const [search, setSearch] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [mode, setMode] = useState<"columns" | "create">("columns");
  const [savedFieldNotice, setSavedFieldNotice] = useState<string | null>(null);

  // Create custom field form state (kept intact on save error)
  const [cfLabel, setCfLabel] = useState("");
  const [cfType, setCfType] = useState<CustomFieldCreateInput["field_type"]>("text");
  const [cfRequired, setCfRequired] = useState(false);
  const [cfOptions, setCfOptions] = useState("");
  const [cfBusy, setCfBusy] = useState(false);
  const [cfError, setCfError] = useState<string | null>(null);

  // Include newly created fields immediately even before the refreshed query finishes,
  // avoiding duplicates once `columns` updates with the server-returned definition.
  const effectiveColumns = (() => {
    const existingIds = new Set(columns.map((c) => c.id));
    const extras: ListingColumn[] = createdPendingCols
      .filter((item) => !existingIds.has(item.id))
      .map((item) => ({
        id: item.id,
        label: item.label,
        required: false,
        visible: true,
        internal: false,
        kind: "text",
        width: 120,
        min: 80,
        max: 960,
      }));
    if (extras.length === 0) return columns;
    const actionsIdx = columns.findIndex((c) => c.id === "actions");
    if (actionsIdx >= 0) {
      return [
        ...columns.slice(0, actionsIdx),
        ...extras,
        ...columns.slice(actionsIdx),
      ];
    }
    return [...columns, ...extras];
  })();

  const prefs = reconcileListing(effectiveColumns, draft);
  // Selection and actions are structural columns; only authorized business fields are editable.
  const businessColumns = effectiveColumns.filter((column) => !column.internal);
  const byId = new Map(businessColumns.map((column) => [column.id, column]));
  const businessOrder = prefs.columnOrder.filter((id) => byId.has(id));
  const visibleCount = businessOrder.filter(
    (id) => prefs.columnVisibility[id],
  ).length;
  const listed = businessOrder.filter((id) =>
    byId
      .get(id)!
      .label.toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );

  function move(id: string, delta: number) {
    const index = businessOrder.indexOf(id);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= businessOrder.length) return;
    const order = [...prefs.columnOrder];
    const from = order.indexOf(id);
    const destination = businessOrder[nextIndex];
    if (!destination) return;
    const to = order.indexOf(destination);
    if (from < 0 || to < 0) return;
    order.splice(from, 1);
    order.splice(to, 0, id);
    setDraft({ ...prefs, columnOrder: order });
    setAnnouncement(
      `${byId.get(id)!.label}, position ${nextIndex + 1} of ${businessOrder.length}`,
    );
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLDivElement>, id: string) {
    if (search) return;
    if (!(event.altKey || event.ctrlKey || event.metaKey)) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      move(id, -1);
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(id, 1);
    }
  }

  async function submitCustomField(event: FormEvent) {
    event.preventDefault();
    if (!customFields || cfBusy) return;
    const label = cfLabel.trim();
    if (!label) {
      setCfError("Enter a field label.");
      return;
    }
    const parsedOptions =
      cfType === "select"
        ? cfOptions
            .split(/\r?\n|,/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    if (cfType === "select" && parsedOptions.length === 0) {
      setCfError("Add at least one option for a dropdown field.");
      return;
    }
    setCfBusy(true);
    setCfError(null);
    try {
      const created = await customFields.onCreate({
        label,
        field_type: cfType,
        required: cfRequired,
        options: parsedOptions,
      });
      setCreatedPendingCols((prev) =>
        prev.some((c) => c.id === created.columnId)
          ? prev
          : [...prev, { id: created.columnId, label: created.label }],
      );
      setDraft((prev) =>
        mergeCreatedColumnIntoDraft(
          [
            ...effectiveColumns,
            ...(effectiveColumns.some((c) => c.id === created.columnId)
              ? []
              : [
                  {
                    id: created.columnId,
                    label: created.label,
                    required: false,
                    visible: true,
                    internal: false,
                    kind: "text" as const,
                    width: 120,
                    min: 80,
                    max: 960,
                  },
                ]),
          ],
          prev,
          created.columnId,
        ),
      );
      setCfLabel("");
      setCfType("text");
      setCfRequired(false);
      setCfOptions("");
      setSearch("");
      setSavedFieldNotice(
        `Saved "${created.label}" to this organization. Click Apply to save column layout; Cancel discards column changes only.`,
      );
      setAnnouncement(`Created custom field ${created.label} and selected it.`);
      setMode("columns");
    } catch (err) {
      setCfError(
        err instanceof Error && err.message.trim()
          ? err.message
          : "Could not create custom field. Your entries have been kept.",
      );
    } finally {
      setCfBusy(false);
    }
  }

  if (mode === "create" && customFields) {
    return (
      <form className="listing-column-editor" onSubmit={(e) => void submitCustomField(e)}>
        <p className="listing-column-hint">
          Add a custom field for <strong>{customFields.entityLabel}</strong> records.
          Existing records initially have no value.
        </p>
        {cfError && <InlineAlert tone="error">{cfError}</InlineAlert>}
        <FormField label="Field label" required>
          <Input
            value={cfLabel}
            onChange={(e) => setCfLabel(e.target.value)}
            placeholder="e.g. Site zone"
            disabled={cfBusy}
            maxLength={80}
          />
        </FormField>
        <FormField label="Field type">
          <Select
            value={cfType}
            onChange={(e) =>
              setCfType(e.target.value as CustomFieldCreateInput["field_type"])
            }
            disabled={cfBusy}
          >
            <option value="text">Text</option>
            <option value="number">Number</option>
            <option value="date">Date</option>
            <option value="select">Dropdown</option>
            <option value="boolean">Yes / No</option>
          </Select>
        </FormField>
        {cfType === "select" && (
          <FormField
            label="Dropdown options"
            hint="Enter options separated by commas or new lines."
          >
            <Input
              value={cfOptions}
              onChange={(e) => setCfOptions(e.target.value)}
              placeholder="e.g. North, South, East, West"
              disabled={cfBusy}
            />
          </FormField>
        )}
        <Checkbox
          label="Required on new records"
          checked={cfRequired}
          disabled={cfBusy}
          onCheckedChange={(checked) => setCfRequired(checked)}
        />
        <p className="listing-column-hint">
          Required fields apply to new records and prevent clearing existing values;
          unrelated edits to existing records are not blocked.
        </p>
        <div className="listing-column-footer">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={cfBusy}
            onClick={() => {
              setCfError(null);
              setMode("columns");
            }}
          >
            Back to columns
          </Button>
          <Button type="submit" size="sm" pending={cfBusy}>
            Create field
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="listing-column-editor">
      <div className="listing-column-toolbar">
        <span className="listing-column-count" aria-live="polite">
          {visibleCount} of {businessOrder.length} columns visible
        </span>
        {customFields?.canCreate && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setCfError(null);
              setMode("create");
            }}
          >
            + Create custom field
          </Button>
        )}
      </div>
      {savedFieldNotice && (
        <InlineAlert tone="info">{savedFieldNotice}</InlineAlert>
      )}
      <Input
        type="search"
        aria-label="Find a field"
        placeholder="Find a field"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="listing-column-scroll">
        <ul className="listing-column-list" aria-label="Available fields">
          {listed.map((id) => {
            const col = byId.get(id)!;
            const index = businessOrder.indexOf(id);
            return (
              <li
                key={id}
                className="listing-column-item"
              >
                {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
                <div
                  className="listing-column-choice"
                  role="group"
                  aria-label={col.label}
                  onKeyDown={(event) => onRowKeyDown(event, id)}
                >
                  <Checkbox
                    label={col.label}
                    checked={prefs.columnVisibility[id] ?? col.visible}
                    disabled={col.required}
                    onCheckedChange={(checked) =>
                      setDraft({
                        ...prefs,
                        columnVisibility: {
                          ...prefs.columnVisibility,
                          [id]: checked,
                        },
                      })
                    }
                  />
                  {col.required && (
                    <span className="listing-column-required">Required</span>
                  )}
                </div>
                <div
                  className="listing-column-buttons"
                  aria-label={`Reorder ${col.label}`}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={`Move ${col.label} up`}
                    disabled={index === 0 || !!search}
                    onClick={() => move(id, -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={`Move ${col.label} down`}
                    disabled={index === businessOrder.length - 1 || !!search}
                    onClick={() => move(id, 1)}
                  >
                    ↓
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        {listed.length === 0 && (
          <p className="listing-column-empty">No matching fields.</p>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      <div className="listing-column-footer">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setDraft(reconcileListing(effectiveColumns, null));
            setSearch("");
            setAnnouncement("Default fields restored. Apply to save.");
          }}
        >
          Reset to defaults
        </Button>
        <div className="listing-column-footer-actions">
          <Button type="button" variant="secondary" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onApply(prefs);
              close();
            }}
          >
            Apply
          </Button>
        </div>
      </div>
    </div>
  );
}
