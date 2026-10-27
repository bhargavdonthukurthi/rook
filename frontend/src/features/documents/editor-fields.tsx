import { documentPageMargins } from "../../document-engine/table-layout";
import type { ReactNode } from "react";
import { useFieldArray, type UseFormReturn } from "react-hook-form";
import { Button, RHFTextarea, InlineAlert, cn } from "../../design-system";
import { useClients, useProjects } from "../../api/resource-hooks";
import type { TaxRate } from "../../api/resource-schemas";
import { useWorkspace } from "../../app/workspace-context";
import type { DocumentForm } from "./schemas";
import { ClientCard } from "./client-card";
import { DocumentTableEditor } from "./table-editor";
import { defaultTable, type CustomTable } from "../../domain/custom-table";
import {
  Plus,
  Trash2,
  TableProperties,
  LayoutGrid,
  FileSpreadsheet,
  Rows,
} from "lucide-react";
import {
  exponentForCurrency,
  formatMoney,
  lineTotalMinor,
} from "../../domain/money";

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
}) {
  const { modules } = useWorkspace();
  const hasClients = modules.includes("clients");
  const hasProjects = modules.includes("projects");
  const clients = useClients(hasClients);
  const projects = useProjects(hasProjects);

  const items = useFieldArray({ control: form.control, name: "items" });
  const isCustomTable = form.watch("isCustomTable");
  const pdfLayout = form.watch("pdfLayout") || "letterhead";
  const printWidth =
    (tables[0]?.orientation === "landscape" ? 841.89 : 595.28) -
    2 * documentPageMargins(pdfLayout).margin;
  const ratesOnly =
    kind === "quote" && form.watch("quotePricingMode") === "rates_only";

  return (
    <div className="document-editor-fields space-y-6">
      <div className="document-editor-top">
        {/* 1. Recipient / Bill To Section */}
        <section className="document-editor-recipient">
          <ClientCard
            form={form}
            locked={locked}
            clients={clients.data ?? []}
            projects={projects.data ?? []}
            hasClientsModule={hasClients}
            hasProjectsModule={hasProjects}
            initialClientId={initialClientId}
          />
          {clients.isError && (
            <div className="mt-3">
              <InlineAlert tone="error">
                Client choices could not load. Enter the recipient manually or
                retry.
              </InlineAlert>
            </div>
          )}
        </section>

        {documentDetails}
      </div>

      {/* 2. Line Items Section (Full Width Paper Canvas Table) */}
      <section
        className="document-editor-items"
        aria-label="Line items and scope"
      >
        {/* Section Header with Segmented Mode Switcher */}
        <div className="document-editor-items-heading">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0 border border-brand/20">
              <TableProperties className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-foreground">
                Line items & Scope
              </h3>
              <p className="text-xs text-muted-foreground">
                Add products, services, or custom bill-of-quantities schedules
              </p>
            </div>
          </div>

          {/* Mode Switcher: Segmented Tabs + PDF Options */}
          <div className="flex items-center gap-3 flex-wrap">
            <label className="sr-only">
              <input
                type="checkbox"
                checked={isCustomTable}
                disabled={locked}
                onChange={(e) =>
                  form.setValue("isCustomTable", e.target.checked, {
                    shouldDirty: true,
                  })
                }
              />
              Use custom tables
            </label>
            {/* Segmented Tab Pill */}
            <div
              className="inline-flex p-1 rounded-xl bg-surface-subtle border border-border/80 shadow-2xs"
              role="group"
              aria-label="Table format"
            >
              <button
                type="button"
                aria-pressed={!isCustomTable}
                disabled={locked}
                onClick={() =>
                  form.setValue("isCustomTable", false, { shouldDirty: true })
                }
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
                  !isCustomTable
                    ? "bg-surface text-foreground shadow-2xs border border-border/70"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Rows className="h-3.5 w-3.5" />
                <span>Simple Items</span>
              </button>
              <button
                type="button"
                aria-pressed={isCustomTable}
                disabled={locked}
                onClick={() =>
                  form.setValue("isCustomTable", true, { shouldDirty: true })
                }
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
                  isCustomTable
                    ? "bg-surface text-foreground shadow-2xs border border-border/70"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>Multi-Column BOQ</span>
              </button>
            </div>
          </div>
        </div>

        {/* MODE A: Standard Line Items Table */}
        {!isCustomTable && (
          <fieldset
            disabled={locked}
            className="space-y-4 min-w-0 max-w-full [min-inline-size:0]"
          >
            {/* Toolbar: Section / Title Input */}
            <div className="relative w-full">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted-foreground">
                <LayoutGrid className="h-4 w-4" />
              </div>
              <input
                {...form.register("tableLabel")}
                disabled={locked}
                type="text"
                placeholder="Section title if required (e.g. Scope of Work, Deliverables, Phase #1)"
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border/80 bg-surface text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-brand focus:border-brand transition-colors h-9 font-medium"
              />
            </div>

            {/* High-Density Spreadsheet Table (Crisp 1px Grid with smooth row interaction) */}
            <div className="overflow-x-auto rounded-xl border border-border/80 shadow-2xs bg-surface">
              <table className="document-editor-standard-table w-full text-left border-collapse border border-border/80 text-xs table-fixed">
                <thead>
                  <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-xs font-semibold">
                    <th className="py-2.5 px-2 w-10 text-center border border-border/80 font-mono text-xs">
                      #
                    </th>
                    <th className="py-2.5 px-3 border border-border/80">
                      ITEM DESCRIPTION
                    </th>
                    <th className="py-2.5 px-2 w-32 border border-border/80">
                      TYPE
                    </th>
                    <th className="py-2.5 px-2 w-20 text-right border border-border/80">
                      QUANTITY
                    </th>
                    <th className="py-2.5 px-2 w-28 text-right border border-border/80">
                      RATE
                    </th>
                    {!ratesOnly && (
                      <th className="py-2.5 px-2 w-28 text-right border border-border/80">
                        AMOUNT
                      </th>
                    )}
                    <th className="py-2.5 px-2 w-16 text-center border border-border/80 uppercase">
                      ACTION
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/80">
                  {items.fields.map((item, index) => {
                    const itemType = form.watch(`items.${index}.type`);
                    const qty =
                      Number(form.watch(`items.${index}.quantity`)) || 0;
                    const price =
                      Number(form.watch(`items.${index}.unitPrice`)) || 0;
                    let lineAmount = "—";
                    if (itemType !== "descriptionOnly") {
                      try {
                        lineAmount = formatMoney(
                          lineTotalMinor(
                            itemType,
                            qty,
                            price,
                            exponentForCurrency(currencyCode),
                          ),
                          currencyCode,
                        );
                      } catch {
                        lineAmount = "Amount unavailable";
                      }
                    }

                    return (
                      <tr
                        key={item.id}
                        className="group hover:bg-surface-subtle/30 transition-colors"
                      >
                        {/* Index # */}
                        <td className="py-2 px-2 text-center text-muted-foreground font-mono text-xs border border-border/80 select-none">
                          {index + 1}
                        </td>

                        {/* Description */}
                        <td className="py-1 px-1 border border-border/80">
                          <input
                            {...form.register(`items.${index}.description`)}
                            disabled={locked}
                            aria-label={`Item ${index + 1} description`}
                            placeholder="Description of item or service..."
                            className="w-full px-2.5 py-1.5 rounded bg-transparent border-0 focus:ring-1 focus:ring-brand focus:bg-surface text-foreground text-xs transition-colors outline-none placeholder:text-muted-foreground font-normal"
                          />
                        </td>

                        {/* Type */}
                        <td className="py-1 px-1 border border-border/80">
                          <select
                            {...form.register(`items.${index}.type`)}
                            disabled={locked}
                            aria-label={`Item ${index + 1} type`}
                            className="w-full px-2 py-1.5 rounded bg-transparent border-0 focus:ring-1 focus:ring-brand focus:bg-surface text-foreground text-xs cursor-pointer outline-none"
                          >
                            <option value="standard">Qty × Rate</option>
                            <option value="flatFee">Flat fee</option>
                            <option value="descriptionOnly">Text only</option>
                          </select>
                        </td>

                        {/* Quantity */}
                        <td className="py-1 px-1 text-right border border-border/80">
                          {itemType === "standard" ? (
                            <input
                              {...form.register(`items.${index}.quantity`)}
                              disabled={locked}
                              inputMode="decimal"
                              aria-label={`Item ${index + 1} quantity`}
                              className="w-full text-right font-mono tabular-nums px-2 py-1.5 rounded bg-transparent border-0 focus:ring-1 focus:ring-brand focus:bg-surface text-foreground text-xs outline-none"
                            />
                          ) : (
                            <span className="text-muted-foreground font-mono pr-2">
                              —
                            </span>
                          )}
                        </td>

                        {/* Rate */}
                        <td className="py-1 px-1 text-right border border-border/80">
                          {itemType !== "descriptionOnly" ? (
                            <input
                              {...form.register(`items.${index}.unitPrice`)}
                              disabled={locked}
                              inputMode="decimal"
                              aria-label={`Item ${index + 1} rate`}
                              className="w-full text-right font-mono tabular-nums px-2 py-1.5 rounded bg-transparent border-0 focus:ring-1 focus:ring-brand focus:bg-surface text-foreground text-xs outline-none"
                            />
                          ) : (
                            <span className="text-muted-foreground font-mono pr-2">
                              —
                            </span>
                          )}
                        </td>

                        {/* Amount */}
                        {!ratesOnly && (
                          <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-foreground border border-border/80">
                            {lineAmount}
                          </td>
                        )}

                        {/* Remove Action */}
                        <td className="py-1 px-1 text-center border border-border/80">
                          <button
                            type="button"
                            disabled={locked || items.fields.length <= 1}
                            aria-label={`Remove item ${index + 1}`}
                            onClick={() => items.remove(index)}
                            className="h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-20 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Add Item Trigger */}
            <div className="flex items-center justify-between pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="gap-1.5 text-xs h-8 cursor-pointer shadow-2xs"
                onClick={() =>
                  items.append({
                    description: "",
                    quantity: "1",
                    unitPrice: "0",
                    type: "standard",
                  })
                }
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add line item</span>
              </Button>
            </div>
          </fieldset>
        )}

        {/* MODE B: Custom Multi-Column BOQ Tables */}
        {isCustomTable && (
          <div className="space-y-6 min-w-0 max-w-full">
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
                    onClick={() =>
                      onTablesChange?.(tables.filter((_, n) => n !== i))
                    }
                    className="text-xs text-destructive hover:bg-destructive/10"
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
                  className="gap-1.5 text-xs h-8 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add another table</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </section>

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
