import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Controller,
  useFieldArray,
  useFormState,
  useWatch,
  type UseFormReturn,
} from "react-hook-form";
import {
  AutoGrowTextarea,
  Button,
  ButtonGroup,
  Checkbox,
  ConfirmDialog,
  FormField,
  IconButton,
  InlineAlert,
  Input,
  Popover,
  RHFTextarea,
  RowActions,
  Select,
} from "../../design-system";
import { documentPageMargins } from "../../document-engine/table-layout";
import { useClientSearch, useProjectSearch } from "../../api/record-search";
import { safeMessage } from "../../api/errors";
import type { TaxRate } from "../../api/resource-schemas";
import { useWorkspaceCapabilities } from "../../app/capabilities";
import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail } from "../../auth/permissions";
import type { DocumentForm } from "./schemas";
import { ClientCard } from "./client-card";
import { DocumentTableEditor } from "./table-editor";
import { defaultTable, type CustomTable } from "../../domain/custom-table";
import { discountedLineMinor } from "../../domain/document";
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  Copy,
  Plus,
  Trash2,
  TableProperties,
  FileSpreadsheet,
  Rows,
  Percent,
} from "lucide-react";
import {
  decimalMoney,
  exponentForCurrency,
  formatMoney,
  normalizeCurrency,
  toMinor,
} from "../../domain/money";
import { ItemPicker, QuickItemDialog, type PickedItem } from "../price-book/public";

type LineItem = DocumentForm["items"][number];
type LineCell = "description" | "quantity" | "rate";

/** How long a removed line item can be restored. State only: nothing is sent to the API. */
export const LINE_UNDO_MS = 15000;
const NEW_LINE: LineItem = {
  description: "",
  quantity: "1",
  unitPrice: "0",
  type: "standard",
};

const TAX_CATEGORY_LABELS: Record<string, string> = {
  standard: "Standard tax",
  zero_rated: "Zero-rated",
  exempt: "Exempt",
  reverse_charge: "Reverse charge",
};

function CellError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="document-editor-cell-error">
      {message}
    </p>
  ) : null;
}

export function EditorFields({
  form,
  locked,
  documentDetails,
  initialClientId,
  tables = [],
  onTablesChange,
  currencyCode = "USD",
  includeNotes = true,
  kind = "invoice",
  hasSavedCustomTables = false,
  canRestoreOriginalBoq = false,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  documentDetails?: ReactNode;
  taxes?: TaxRate[];
  initialClientId?: number;
  kind?: "quote" | "invoice";
  tables?: CustomTable[];
  onTablesChange?: (tables: CustomTable[]) => void;
  currencyCode?: string;
  includeNotes?: boolean;
  hasSavedCustomTables?: boolean;
  canRestoreOriginalBoq?: boolean;
}) {
  const { organization, role } = useWorkspace();
  const [quickItemRow, setQuickItemRow] = useState<string | null>(null);
  const [pendingPricedItem, setPendingPricedItem] = useState<{ rowKey: string; picked: PickedItem; previousRate: string; previousType: LineItem["type"]; currency: string } | null>(null);
  const capabilities = useWorkspaceCapabilities();
  const hasPriceBook = capabilities.priceBook;
  const hasClients = capabilities.clients;
  const hasProjects = capabilities.projects;
  const documentClientId = Number(useWatch({ control: form.control, name: "clientId" })) || undefined;
  const selectedClientId = documentClientId || initialClientId;
  const selectedProjectId = Number(useWatch({ control: form.control, name: "projectId" })) || undefined;
  const clients = useClientSearch(hasClients, selectedClientId);
  const projects = useProjectSearch(hasProjects, selectedProjectId, documentClientId);

  const items = useFieldArray({ control: form.control, name: "items" });
  const quickItemIndex = quickItemRow === null ? -1 : items.fields.findIndex((item) => item.id === quickItemRow);
  const watchedItems = useWatch({ control: form.control, name: "items" });
  const { errors } = useFormState({ control: form.control, name: "items" });
  const isCustomTable = form.watch("isCustomTable");
  const tableLabel = form.watch("tableLabel") || "";
  const showBoqMode = capabilities.multiColumnBoq || isCustomTable || hasSavedCustomTables;
  const pdfLayout = form.watch("pdfLayout") || "letterhead";
  const printWidth =
    (tables[0]?.orientation === "landscape" ? 841.89 : 595.28) -
    2 * documentPageMargins(pdfLayout).margin;
  const ratesOnly =
    kind === "quote" && form.watch("quotePricingMode") === "rates_only";
  const hiddenColumns = form.watch("hiddenColumns") ?? [];
  const hiddenSet = new Set(hiddenColumns);
  const printedColumnKeys = ["sn", "quantity", "rate", "amount"];
  const hiddenPrintedColumns = hiddenColumns.filter((key) => printedColumnKeys.includes(key));
  // Print visibility must not hide editable values or their validation errors.
  // Quantity, rate and type can still affect the total when omitted from the PDF.
  const showColumn = (key: string) =>
    key === "type" || key === "quantity" || key === "rate" || !hiddenSet.has(key);
  const toggleColumn = (key: string) => {
    const next = hiddenSet.has(key)
      ? hiddenColumns.filter((k) => k !== key)
      : [...hiddenColumns, key];
    form.setValue("hiddenColumns", next, { shouldDirty: true });
  };

  const tableRef = useRef<HTMLTableElement>(null);
  // Runs once after the next render so focus lands on rows that did not exist (or were re-ordered) yet.
  const afterRender = useRef<(() => void) | null>(null);
  useEffect(() => {
    const run = afterRender.current;
    afterRender.current = null;
    run?.();
  });
  const [announcement, setAnnouncement] = useState("");
  const [formatError, setFormatError] = useState("");
  const [removingTable, setRemovingTable] = useState<{ index: number; snapshot: string } | null>(null);
  const [tableOptionsOpen, setTableOptionsOpen] = useState(false);
  const [openTaxRowKey, setOpenTaxRowKey] = useState<string | null>(null);
  const [openDiscountRowKey, setOpenDiscountRowKey] = useState<string | null>(null);
  const [removed, setRemoved] = useState<{
    key: number;
    index: number;
    number: number;
    values: LineItem;
  } | null>(null);
  const undoKey = useRef(0);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), LINE_UNDO_MS);
    return () => clearTimeout(timer);
  }, [removed]);

  const focusDescription = (index: number) => {
    // The searchable price-book picker is controlled rather than registered
    // with RHF, so focus its actual input just like a plain description field.
    afterRender.current = () => {
      tableRef.current
        ?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
          `[data-line-row="${index}"][data-line-cell="description"]`,
        )
        ?.focus();
    };
  };
  const focusRowActions = (key: string) => {
    afterRender.current = () => {
      const focus = () => {
        const row = tableRef.current?.querySelector(`[data-row-key="${key}"]`);
        const trigger = row?.querySelector<HTMLButtonElement>(
          '.row-actions button[aria-haspopup="menu"]:not(:disabled)',
        );
        trigger?.focus();
      };
      // Focus after Radix DropdownMenu finishes closing so focus lands on the moved row's trigger.
      focus();
      requestAnimationFrame(focus);
    };
  };

  function appendLine() {
    focusDescription(items.fields.length);
    items.append({ ...NEW_LINE });
    setAnnouncement(`Item ${items.fields.length + 1} added.`);
  }
  /** A picked price-book item fills the description and link; the price only when it is in the document currency. */
  function applyPickedItem(index: number, picked: PickedItem) {
    const options = { shouldDirty: true, shouldValidate: true } as const;
    form.setValue(`items.${index}.description`, picked.name, options);
    form.setValue(`items.${index}.itemId`, picked.id, { shouldDirty: true });
    const sameCurrency =
      normalizeCurrency(organization.currency) ===
      normalizeCurrency(currencyCode);
    if (
      sameCurrency &&
      form.getValues(`items.${index}.type`) !== "descriptionOnly"
    )
      form.setValue(
        `items.${index}.unitPrice`,
        decimalMoney(picked.price_minor, exponentForCurrency(currencyCode)),
        options,
      );
    setAnnouncement(
      sameCurrency
        ? `Item ${index + 1}: ${picked.name} selected with its price.`
        : `Item ${index + 1}: ${picked.name} selected. Enter the price yourself because this document is not in the price book currency.`,
    );
  }
  function pickItem(index: number, picked: PickedItem) {
    const previousRate = form.getValues(`items.${index}.unitPrice`);
    const previousType = form.getValues(`items.${index}.type`);
    const sameCurrency = normalizeCurrency(organization.currency) === normalizeCurrency(currencyCode);
    if (sameCurrency && previousType !== "descriptionOnly" && previousRate.trim() !== "") {
      const number = Number(previousRate);
      let changed = !Number.isFinite(number);
      if (!changed && number !== 0) {
        try { changed = toMinor(number, exponentForCurrency(currencyCode)) !== picked.price_minor; }
        catch { changed = true; }
      }
      if (changed && items.fields[index]) {
        setPendingPricedItem({ rowKey: items.fields[index].id, picked, previousRate, previousType, currency: currencyCode });
        return;
      }
    }
    applyPickedItem(index, picked);
  }

  function duplicateLine(index: number) {
    focusDescription(index + 1);
    items.insert(index + 1, { ...form.getValues(`items.${index}`) });
    setAnnouncement(`Item ${index + 1} duplicated as item ${index + 2}.`);
  }
  function moveLine(index: number, to: number, fieldKey: string) {
    focusRowActions(fieldKey);
    items.move(index, to);
    setAnnouncement(`Item ${index + 1} moved to position ${to + 1}.`);
  }
  function removeLine(index: number) {
    const values = { ...form.getValues(`items.${index}`) };
    undoKey.current += 1;
    setRemoved({ key: undoKey.current, index, number: index + 1, values });
    focusDescription(Math.max(0, index - 1));
    items.remove(index);
    setAnnouncement("");
  }
  function undoRemove() {
    if (!removed) return;
    const at = Math.min(removed.index, items.fields.length);
    focusDescription(at);
    items.insert(at, removed.values);
    setRemoved(null);
    setAnnouncement(`Item ${removed.number} restored.`);
  }

  /** Spreadsheet-style Enter: next row, same column; Enter in the very last cell appends a row. */
  function onCellKeyDown(
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    index: number,
    cell: LineCell,
  ) {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return;
    event.preventDefault();
    const input = event.currentTarget;
    const cells = Array.from(
      input
        .closest("tr")
        ?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          "[data-line-cell]",
        ) ?? [],
    );
    const lastRow = index === items.fields.length - 1;
    const position = cells.indexOf(input);
    if (lastRow) {
      if (position === cells.length - 1) appendLine();
      else cells[position + 1]?.focus();
      return;
    }
    const next =
      tableRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[data-line-row="${index + 1}"][data-line-cell="${cell}"]`,
      ) ??
      tableRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[data-line-row="${index + 1}"][data-line-cell="description"]`,
      );
    next?.focus();
  }

  return (
    <div className="document-editor-fields">
      <div className="document-editor-top">
        {/* 1. Recipient / Bill To Section comes first for customer-first entry */}
        <section id="document-customer" tabIndex={-1} aria-label="Customer" className="document-editor-recipient document-editor-jump-target">
          <ClientCard
            form={form}
            locked={locked}
            clients={clients.data ?? []}
            projects={projects.data ?? []}
            hasClientsModule={hasClients}
            hasProjectsModule={hasProjects}
            initialClientId={initialClientId}
            onClientQuery={clients.setQuery}
            onProjectQuery={projects.setQuery}
            clientsLoading={clients.isFetching}
            projectsLoading={projects.isFetching}
          />
          {clients.isError && (
            <div className="mt-3">
              <InlineAlert tone="error" action={<Button type="button" variant="secondary" size="sm" onClick={() => void clients.refetch()}>Retry</Button>}>
                {safeMessage(clients.error)} Enter the recipient manually or retry.
              </InlineAlert>
            </div>
          )}
          {projects.isError && (
            <div className="mt-3"><InlineAlert tone="error" action={<Button type="button" variant="secondary" size="sm" onClick={() => void projects.refetch()}>Retry</Button>}>{safeMessage(projects.error)} Retry the search or enter the project name manually.</InlineAlert></div>
          )}
        </section>

        {/* 2. Document details (reference, currency, dates) */}
        {documentDetails}
      </div>

      {/* 2. Line Items Section (Full Width Paper Canvas Table) */}
      <section
        id="document-items"
        tabIndex={-1}
        className="document-editor-items document-editor-jump-target"
        aria-label="Line items and scope"
      >
        {/* Section Header with Segmented Mode Switcher */}
        <div className="document-editor-items-heading">
          <div className="flex items-center gap-2.5">
            <div className="document-editor-section-icon" aria-hidden="true">
              <TableProperties />
            </div>
            <div>
              <h3 className="text-sm font-bold text-foreground">
                Products and services
              </h3>
              <p className="text-xs text-muted-foreground">
                Add the work or products included in this document.
              </p>
            </div>
          </div>

          {/* Consolidated Table options: format, visible columns and section title */}
          <div className="flex flex-wrap items-center gap-2">
            <Popover
              open={tableOptionsOpen}
              onOpenChange={setTableOptionsOpen}
              label="Table options"
              trigger={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={locked}
                  aria-expanded={tableOptionsOpen}
                  onClick={() => setTableOptionsOpen((v) => !v)}
                >
                  <Columns3 aria-hidden="true" />
                  <span>
                    Table options
                    {(() => {
                      const tags: string[] = [];
                      if (isCustomTable) tags.push("BOQ");
                      if (!isCustomTable && hiddenPrintedColumns.length > 0)
                        tags.push(`${hiddenPrintedColumns.length} hidden`);
                      return tags.length > 0 ? ` (${tags.join(", ")})` : "";
                    })()}
                  </span>
                </Button>
              }
            >
              <div className="p-3 space-y-3 min-w-60 text-xs">
                {showBoqMode && (
                  <div className="space-y-1.5">
                    <p className="font-semibold text-foreground">Table format</p>
                    <ButtonGroup label="Table format">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-pressed={!isCustomTable}
                        disabled={locked}
                        onClick={() =>
                          { setFormatError(""); form.setValue("isCustomTable", false, { shouldDirty: true }); }
                        }
                      >
                        <Rows aria-hidden="true" />
                        <span>Simple</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-pressed={isCustomTable}
                        disabled={locked || (!capabilities.multiColumnBoq && !canRestoreOriginalBoq && !isCustomTable)}
                        onClick={() => void (async () => {
                          if (isCustomTable) return;
                          if (!(await form.trigger("items", { shouldFocus: true }))) {
                            setFormatError("Complete the highlighted item fields before switching formats, so your entries are preserved.");
                            return;
                          }
                          setFormatError("");
                          form.setValue("isCustomTable", true, { shouldDirty: true });
                        })()}
                      >
                        <FileSpreadsheet aria-hidden="true" />
                        <span>BOQ</span>
                      </Button>
                    </ButtonGroup>
                  </div>
                )}

                {!isCustomTable && (
                  <>
                    <FormField
                      label="Section title"
                      hint="Optional printed heading above the line items."
                    >
                      <Input
                        {...form.register("tableLabel")}
                        disabled={locked}
                        type="text"
                        placeholder="e.g. Scope of Work"
                      />
                    </FormField>

                    <div className="space-y-1.5 pt-2 border-t border-border">
                      <p className="font-semibold text-foreground">
                        Printed columns
                      </p>
                      <p className="text-muted-foreground">Editable fields remain in the editor even when hidden on the PDF.</p>
                      {(
                        [
                          ["sn", "# (Line number)"],
                          ["quantity", "Quantity"],
                          ["rate", "Rate"],
                          ...(!ratesOnly ? [["amount", "Amount"]] : []),
                        ] as const
                      ).map(([colKey, colLabel]) => (
                        <Checkbox
                          key={colKey}
                          checked={!hiddenSet.has(colKey)}
                          disabled={locked}
                          label={colLabel}
                          onCheckedChange={() => toggleColumn(colKey)}
                        />
                      ))}
                      {hiddenPrintedColumns.length > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={locked}
                          onClick={() =>
                            form.setValue("hiddenColumns", hiddenColumns.filter((key) => !printedColumnKeys.includes(key)), {
                              shouldDirty: true,
                            })
                          }
                        >
                          Show all columns
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </Popover>
          </div>
        </div>
        {showBoqMode && <p className="field-hint">Only the selected table format is included in totals and the PDF. Your entries in the other format remain available if you switch back.</p>}
        {showBoqMode && !capabilities.multiColumnBoq && <InlineAlert tone="warning">This document contains a contractor table. After saving in simple format, restoring the table requires the contractor billing capability.</InlineAlert>}
        {formatError && <InlineAlert tone="warning">{formatError}</InlineAlert>}

        {/* MODE A: Standard Line Items Table */}
        {!isCustomTable && hiddenPrintedColumns.length > 0 && (
          <p className="field-hint">Some columns are hidden on the PDF. Editable fields stay visible here because they can affect the total.</p>
        )}
        {!isCustomTable && (
          <fieldset
            disabled={locked}
            className="space-y-3 min-w-0 max-w-full [min-inline-size:0]"
          >
            {tableLabel.trim() && (
              <p className="text-xs font-medium text-muted-foreground">
                Section title: <span className="text-foreground">{tableLabel.trim()}</span>
              </p>
            )}

            {/* High-density line-item grid with per-row actions and visible errors. */}
            <div className="document-editor-grid-scroll overflow-x-auto">
              {/* design-standard §7 exemption: document line-item grid */}
              {/* eslint-disable-next-line local/feature-policy */}
              <table
                ref={tableRef}
                className="document-editor-standard-table w-full text-left border-collapse border border-border/80 text-xs table-fixed"
              >
                <caption className="sr-only">Line items</caption>
                <thead>
                  <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-xs font-semibold">
                    {showColumn("sn") && (
                      <th
                        scope="col"
                        className="py-2.5 px-2 w-10 text-center border border-border/80 font-mono text-xs"
                      >
                        #
                      </th>
                    )}
                    <th
                      scope="col"
                      className="py-2.5 px-3 border border-border/80"
                    >
                      ITEM DESCRIPTION
                    </th>
                    {showColumn("type") && (
                      <th
                        scope="col"
                        className="py-2.5 px-2 w-32 border border-border/80"
                      >
                        TYPE
                      </th>
                    )}
                    {showColumn("quantity") && (
                      <th
                        scope="col"
                        className="py-2.5 px-2 w-24 text-right border border-border/80"
                      >
                        QUANTITY
                      </th>
                    )}
                    {showColumn("rate") && (
                      <th
                        scope="col"
                        className="py-2.5 px-2 w-28 text-right border border-border/80"
                      >
                        RATE
                      </th>
                    )}
                    {!ratesOnly && showColumn("amount") && (
                      <th
                        scope="col"
                        className="py-2.5 px-2 w-28 text-right border border-border/80"
                      >
                        AMOUNT
                      </th>
                    )}
                    <th
                      scope="col"
                      className="document-editor-col-actions py-2.5 px-2 text-center border border-border/80 uppercase"
                    >
                      ACTIONS
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/80">
                  {items.fields.map((item, index) => {
                    const row = watchedItems?.[index];
                    const itemType = row?.type ?? item.type;
                    const quantityText = row?.quantity ?? "";
                    const priceText = row?.unitPrice ?? "";
                    const qty = Number(quantityText);
                    const price = Number(priceText);
                    const validPrice = priceText.trim() !== "" && Number.isFinite(price);
                    const validQuantity = quantityText.trim() !== "" && Number.isFinite(qty);
                    const discountText = row?.discountPercent ?? "";
                    const discount = discountText === "" ? 0 : Number(discountText);
                    const validDiscount = Number.isFinite(discount) && discount >= 0 && discount <= 100;
                    let lineAmount = "—";
                    if (itemType !== "descriptionOnly" && validPrice && validDiscount && (itemType === "flatFee" || validQuantity)) {
                      try {
                        lineAmount = formatMoney(
                          discountedLineMinor({ type: itemType, quantity: qty, unitPrice: price, discountPercent: discount }, exponentForCurrency(currencyCode)),
                          currencyCode,
                        );
                      } catch {
                        lineAmount = "Amount unavailable";
                      }
                    }
                    const rowErrors = errors.items?.[index];
                    const number = index + 1;
                    const errorId = (cell: string) =>
                      `line-${item.id}-${cell}-error`;
                    const invalid = (cell: keyof LineItem) =>
                      rowErrors?.[cell]?.message ? true : undefined;
                    const describedBy = (cell: keyof LineItem) =>
                      rowErrors?.[cell]?.message ? errorId(cell) : undefined;

                    return (
                      <tr
                        key={item.id}
                        data-row-key={item.id}
                        className="group hover:bg-surface-subtle/30 transition-colors"
                      >
                        {/* Index # */}
                        {showColumn("sn") && (
                          <td data-mobile-cell="number" className="py-2 px-2 text-center text-muted-foreground font-mono text-xs border border-border/80 select-none">
                            {number}
                          </td>
                        )}

                        {/* Description */}
                        <td data-mobile-cell="description" data-mobile-label="Description" className="py-1 px-1 border border-border/80 align-top">
                          {hasPriceBook ? (
                            <><ItemPicker
                              multiline
                              rowKey={item.id}
                              clientId={documentClientId ?? null}
                              label={`Item ${number} description`}
                              value={row?.description ?? ""}
                              disabled={locked}
                              onTextChange={(text) => {
                                form.setValue(
                                  `items.${index}.description`,
                                  text,
                                  { shouldDirty: true, shouldValidate: true },
                                );
                                // Typing over a picked line turns it back into free text.
                                if (form.getValues(`items.${index}.itemId`))
                                  form.setValue(
                                    `items.${index}.itemId`,
                                    undefined,
                                    { shouldDirty: true },
                                  );
                              }}
                              onPick={(picked) => pickItem(index, picked)}
                              inputProps={{
                                name: `items.${index}.description`,
                                "data-line-cell": "description",
                                "data-line-row": index,
                                "aria-invalid": invalid("description"),
                                "aria-describedby": describedBy("description"),
                                placeholder:
                                  "Description of item or service...",
                                className: "document-editor-cell-input",
                                onKeyDown: (event) =>
                                  onCellKeyDown(event, index, "description"),
                              }}
                            />{!locked && canEditNonRetail(role) && !!row?.description.trim() && !row.itemId && <Button type="button" variant="ghost" size="sm" onClick={() => setQuickItemRow(item.id)}>Save as product or service</Button>}</>
                          ) : (
                            <AutoGrowTextarea
                              {...form.register(`items.${index}.description`)}
                              disabled={locked}
                              value={row?.description ?? ""}
                              data-line-cell="description"
                              data-line-row={index}
                              aria-label={`Item ${number} description`}
                              aria-invalid={invalid("description")}
                              aria-describedby={describedBy("description")}
                              placeholder="Description of item or service..."
                              className="document-editor-cell-input"
                              onKeyDown={(event) =>
                                onCellKeyDown(event, index, "description")
                              }
                            />
                          )}
                          <CellError
                            id={errorId("description")}
                            message={rowErrors?.description?.message}
                          />
                        </td>

                        {/* Pricing type (per-line tax override lives in Row options) */}
                        {showColumn("type") && (
                          <td data-mobile-cell="type" data-mobile-label="Type" className="py-1 px-1 border border-border/80 align-top space-y-1">
                            <Controller
                              control={form.control}
                              name={`items.${index}.type`}
                              render={({ field }) => (
                                <Select
                                  name={field.name}
                                  value={field.value ?? "standard"}
                                  disabled={locked}
                                  aria-label={`Item ${number} type`}
                                  aria-invalid={invalid("type")}
                                  aria-describedby={describedBy("type")}
                                  className="document-editor-cell-input"
                                  onBlur={field.onBlur}
                                  onChange={(event) =>
                                    field.onChange(event.target.value)
                                  }
                                >
                                  <option value="standard">Qty × Rate</option>
                                  <option value="flatFee">Flat fee</option>
                                  <option value="descriptionOnly">
                                    Text only
                                  </option>
                                </Select>
                              )}
                            />
                            {itemType !== "descriptionOnly" &&
                              row?.taxCategory &&
                              row.taxCategory !== "standard" && (
                                <span className="inline-block bg-surface-subtle px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                                  {TAX_CATEGORY_LABELS[row.taxCategory] ??
                                    row.taxCategory}
                                </span>
                              )}
                            <CellError
                              id={errorId("type")}
                              message={rowErrors?.type?.message}
                            />
                          </td>
                        )}

                        {/* Quantity */}
                        {showColumn("quantity") && (
                          <td data-mobile-cell="quantity" data-mobile-label="Quantity" className="py-1 px-1 text-right border border-border/80 align-top">
                            {itemType === "standard" ? (
                              <>
                                <Input
                                  {...form.register(`items.${index}.quantity`)}
                                  disabled={locked}
                                  inputMode="decimal"
                                  data-line-cell="quantity"
                                  data-line-row={index}
                                  aria-label={`Item ${number} quantity`}
                                  aria-invalid={invalid("quantity")}
                                  aria-describedby={describedBy("quantity")}
                                  className="document-editor-cell-input document-editor-cell-number"
                                  onKeyDown={(event) =>
                                    onCellKeyDown(event, index, "quantity")
                                  }
                                />
                                <CellError
                                  id={errorId("quantity")}
                                  message={rowErrors?.quantity?.message}
                                />
                              </>
                            ) : (
                              <span className="text-muted-foreground font-mono pr-2">
                                —
                              </span>
                            )}
                          </td>
                        )}

                        {/* Rate */}
                        {showColumn("rate") && (
                          <td data-mobile-cell="rate" data-mobile-label="Rate" className="py-1 px-1 text-right border border-border/80 align-top">
                            {itemType !== "descriptionOnly" ? (
                              <>
                                <Input
                                  {...form.register(`items.${index}.unitPrice`)}
                                  disabled={locked}
                                  inputMode="decimal"
                                  data-line-cell="rate"
                                  data-line-row={index}
                                  aria-label={`Item ${number} rate`}
                                  aria-invalid={invalid("unitPrice")}
                                  aria-describedby={describedBy("unitPrice")}
                                  className="document-editor-cell-input document-editor-cell-number"
                                  onKeyDown={(event) =>
                                    onCellKeyDown(event, index, "rate")
                                  }
                                />
                                <CellError
                                  id={errorId("unitPrice")}
                                  message={rowErrors?.unitPrice?.message}
                                />
                              </>
                            ) : (
                              <span className="text-muted-foreground font-mono pr-2">
                                —
                              </span>
                            )}
                          </td>
                        )}

                        {/* Amount */}
                        {!ratesOnly && showColumn("amount") && (
                          <td data-mobile-cell="amount" data-mobile-label="Amount" className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-foreground border border-border/80 align-top">
                            {lineAmount}
                          </td>
                        )}

                        {/* Row actions: remove visible; tax details, reorder & duplicate in controls */}
                        <td data-mobile-cell="actions" className="py-1 px-1 border border-border/80 align-top">
                          <div className="document-editor-row-actions">
                            {((itemType !== "descriptionOnly" && (!ratesOnly || discountText !== "")) || Boolean(rowErrors?.discountPercent?.message)) && (
                              <Popover
                                label={`Item ${number} discount`}
                                open={openDiscountRowKey === item.id}
                                onOpenChange={(next) => setOpenDiscountRowKey(next ? item.id : null)}
                                trigger={<Button id={`item-discount-trigger-${index}`} type="button" variant="ghost" size="sm" disabled={locked} aria-expanded={openDiscountRowKey === item.id} onClick={() => setOpenDiscountRowKey((current) => current === item.id ? null : item.id)} aria-label={`Item ${number} discount${discount > 0 ? `, ${discount}%` : ""}`}><Percent aria-hidden="true" />{discount > 0 ? `${discount}%` : "Discount"}</Button>}
                              >
                                <div className="p-3 space-y-2 min-w-48">
                                  <FormField label={`Item ${number} discount (%)`}>
                                    <Input {...form.register(`items.${index}.discountPercent`)} inputMode="decimal" aria-label={`Item ${number} discount percent`} aria-invalid={invalid("discountPercent")} aria-describedby={describedBy("discountPercent")} disabled={locked} placeholder="0" />
                                  </FormField>
                                  <CellError id={errorId("discountPercent")} message={rowErrors?.discountPercent?.message} />
                                  <p className="text-xs text-muted-foreground">Applied before document discounts and tax.</p>
                                </div>
                              </Popover>
                            )}
                            {rowErrors?.discountPercent?.message && <span className="text-xs text-destructive">Check the item discount.</span>}
                            {(itemType !== "descriptionOnly" || Boolean(rowErrors?.taxRate?.message)) && (
                              <Popover
                                open={openTaxRowKey === item.id}
                                onOpenChange={(next) =>
                                  setOpenTaxRowKey(next ? item.id : null)
                                }
                                label={`Item ${number} tax options`}
                                trigger={
                                  <Button
                                    id={`item-tax-trigger-${index}`}
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={locked}
                                    aria-label={`Item ${number} tax options`}
                                    aria-expanded={openTaxRowKey === item.id}
                                    onClick={() =>
                                      setOpenTaxRowKey((cur) =>
                                        cur === item.id ? null : item.id,
                                      )
                                    }
                                    className="px-1.5 text-xs"
                                  >
                                    Tax{row?.taxCategory && row.taxCategory !== "standard" ? ` · ${TAX_CATEGORY_LABELS[row.taxCategory]}` : row?.taxRate !== undefined && row.taxRate !== "" ? ` · ${row.taxRate}%` : ""}
                                  </Button>
                                }
                              >
                                <div className="p-2 space-y-1.5 min-w-44 text-xs">
                                  <FormField label="Tax category">
                                    <Controller
                                      control={form.control}
                                      name={`items.${index}.taxCategory`}
                                      render={({ field }) => (
                                        <Select
                                          name={field.name}
                                          value={field.value ?? "standard"}
                                          disabled={locked}
                                          aria-label={`Item ${number} tax category`}
                                          onChange={(event) =>
                                            field.onChange(event.target.value)
                                          }
                                        >
                                          <option value="standard">Standard tax</option>
                                          <option value="zero_rated">Zero-rated</option>
                                          <option value="exempt">Exempt</option>
                                          <option value="reverse_charge">Reverse charge</option>
                                        </Select>
                                      )}
                                    />
                                  </FormField>
                                  <FormField label="Tax rate override (%)">
                                    <Input
                                      {...form.register(`items.${index}.taxRate`)}
                                      inputMode="decimal"
                                      aria-label={`Item ${number} tax rate override`}
                                      aria-invalid={invalid("taxRate")}
                                      aria-describedby={describedBy("taxRate")}
                                      disabled={locked}
                                      placeholder="Document rate"
                                    />
                                  </FormField>
                                  <CellError id={errorId("taxRate")} message={rowErrors?.taxRate?.message} />
                                  <p className="text-muted-foreground">Leave blank to use the document rate. Zero-rated, exempt and reverse-charge items use 0% regardless of this value.</p>
                                </div>
                              </Popover>
                            )}
                            {rowErrors?.taxRate?.message && <span className="text-xs text-destructive">Check the item tax rate.</span>}
                            <IconButton
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              label={`Remove item ${number}`}
                              disabled={locked || items.fields.length <= 1}
                              onClick={() => removeLine(index)}
                            >
                              <Trash2 aria-hidden="true" />
                            </IconButton>
                            <RowActions
                              subject={`Item ${number}`}
                              items={[
                                {
                                  label: "Move up",
                                  icon: <ArrowUp aria-hidden="true" />,
                                  disabled: locked || index === 0,
                                  onSelect: () =>
                                    moveLine(index, index - 1, item.id),
                                },
                                {
                                  label: "Move down",
                                  icon: <ArrowDown aria-hidden="true" />,
                                  disabled:
                                    locked || index === items.fields.length - 1,
                                  onSelect: () =>
                                    moveLine(index, index + 1, item.id),
                                },
                                {
                                  label: "Duplicate",
                                  icon: <Copy aria-hidden="true" />,
                                  disabled: locked,
                                  onSelect: () => duplicateLine(index),
                                },
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="field-hint">With the item menu closed, press Enter to move between fields. In a description, Shift+Enter adds a new line.</p>

            {/* Add Item Trigger + undo for the last removal */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={appendLine}
              >
                <Plus aria-hidden="true" />
                <span>Add line item</span>
              </Button>
              <div
                role="status"
                aria-live="polite"
                className="document-editor-undo"
              >
                {removed && (
                  <>
                    <span>Item {removed.number} removed. Undo is available for 15 seconds or until another item is removed.</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={undoRemove}
                    >
                      Undo
                    </Button>
                  </>
                )}
              </div>
              <div role="status" aria-live="polite" className="sr-only">
                {announcement}
              </div>
            </div>
          </fieldset>
        )}

        {/* MODE B: Custom Multi-Column BOQ Tables */}
        {isCustomTable && (
          <div className="field-stack min-w-0 max-w-full">
            {tables.map((table, i) => (
              <div
                key={i}
                role="region"
                aria-label={`Table ${i + 1}`}
                className="space-y-3 min-w-0 max-w-full"
              >
                <DocumentTableEditor
                  table={table}
                  printWidth={printWidth}
                  currency={currencyCode}
                  disabled={locked}
                  isLast={i === tables.length - 1}
                  onChange={(t) =>
                    onTablesChange?.(
                      tables.map((old, n) => (n === i ? t : old)),
                    )
                  }
                />
                {tables.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={locked}
                    onClick={() => setRemovingTable({ index: i, snapshot: JSON.stringify(table) })}
                    className="text-destructive"
                  >
                    Remove table {i + 1}
                  </Button>
                )}
              </div>
            ))}

            {onTablesChange && (
              <div className="pt-2 border-t border-border/60">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={locked}
                  onClick={() => onTablesChange([...tables, defaultTable()])}
                >
                  <Plus aria-hidden="true" />
                  <span>Add another table</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </section>
      {pendingPricedItem && <ConfirmDialog
        open
        title="Replace the entered rate?"
        description={`Selecting ${pendingPricedItem.picked.name} will replace the entered rate with ${formatMoney(pendingPricedItem.picked.price_minor, pendingPricedItem.currency)}.`}
        confirmLabel="Use item rate"
        destructive={false}
        onOpenChange={(nextOpen) => { if (!nextOpen) setPendingPricedItem(null); }}
        onConfirm={() => {
          const index = items.fields.findIndex((field) => field.id === pendingPricedItem.rowKey);
          if (locked || index < 0 || currencyCode !== pendingPricedItem.currency ||
              form.getValues(`items.${index}.unitPrice`) !== pendingPricedItem.previousRate ||
              form.getValues(`items.${index}.type`) !== pendingPricedItem.previousType) {
            throw new Error("The line changed. Review it before selecting the item again.");
          }
          applyPickedItem(index, pendingPricedItem.picked);
          setPendingPricedItem(null);
        }}
      />}
      {removingTable && <ConfirmDialog
        open
        title={`Remove table ${removingTable.index + 1}?`}
        description="This removes the table and all its rows and columns from the document."
        confirmLabel="Remove table"
        onOpenChange={(nextOpen) => { if (!nextOpen) setRemovingTable(null); }}
        onConfirm={() => {
          if (locked || !onTablesChange || tables.length <= 1 ||
              JSON.stringify(tables[removingTable.index]) !== removingTable.snapshot) {
            throw new Error("The table changed. Review it before removing it.");
          }
          onTablesChange(tables.filter((_, index) => index !== removingTable.index));
          setRemovingTable(null);
        }}
      />}
      {quickItemIndex >= 0 && <QuickItemDialog
        name={form.getValues(`items.${quickItemIndex}.description`)}
        priceMinor={(() => {
          const price = Number(form.getValues(`items.${quickItemIndex}.unitPrice`));
          return normalizeCurrency(organization.currency) === normalizeCurrency(currencyCode) && Number.isFinite(price) && price >= 0 && price <= 1_000_000_000
            ? toMinor(price, exponentForCurrency(organization.currency)) : null;
        })()}
        close={() => setQuickItemRow(null)}
        onSaved={(item) => {
          const index = items.fields.findIndex((field) => field.id === quickItemRow);
          if (index < 0) return;
          pickItem(index, { id: item.id, name: item.name, sku: item.sku, barcode: item.barcode, unit: item.unit, price_minor: item.price_minor, price_source: null, price_list_id: null, track_stock: item.track_stock, stock_on_hand_milli: item.stock_on_hand_milli, tax_rate: item.tax_rate, meta_json: item.meta_json });
        }}
      />}

      {/* 3. Customer Notes Section (Optional fallback if not in footer) */}
      {includeNotes && (
        <section className="document-editor-notes">
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Notes"
            hint="Customer notes, instructions, and wire reference details"
            inputProps={{
              rows: 3,
              placeholder:
                "Thank you for your business. Please include the invoice number in your payment reference.",
            }}
          />
        </section>
      )}
    </div>
  );
}
