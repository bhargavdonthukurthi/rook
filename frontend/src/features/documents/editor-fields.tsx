import { useFieldArray, type UseFormReturn } from "react-hook-form";
import {
  Button,
  RHFTextarea,
  InlineAlert,
} from "../../design-system";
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
} from "lucide-react";

export function EditorFields({
  form,
  locked,
  taxes: _taxes,
  initialClientId,
  kind: _kind,
  tables = [],
  onTablesChange,
  currencyCode = "USD",
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  initialClientId?: number;
  kind: "quote" | "invoice";
  tables?: CustomTable[];
  onTablesChange?: (tables: CustomTable[]) => void;
  currencyCode?: string;
}) {
  const { modules } = useWorkspace();
  const hasClients = modules.includes("clients");
  const hasProjects = modules.includes("projects");
  const clients = useClients(hasClients);
  const projects = useProjects(hasProjects);

  const items = useFieldArray({ control: form.control, name: "items" });
  const isCustomTable = form.watch("isCustomTable");

  return (
    <div className="space-y-6 min-w-0 max-w-full">
      {/* 1. Recipient / Bill To Section */}
      <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs min-w-0 max-w-full">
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
              Client choices could not load. Enter the recipient manually or retry.
            </InlineAlert>
          </div>
        )}
      </section>

      {/* 2. Line Items Section (Hero Card Matching Image 1) */}
      <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs space-y-5 min-w-0 max-w-full">
        {/* Section Header with Segmented Mode Switcher */}
        <div className="flex items-center justify-between flex-wrap gap-4 pb-3 border-b border-border/80">
          <div>
            <div className="flex items-center gap-2">
              <TableProperties className="h-4 w-4 text-brand" />
              <h3 className="text-base font-bold text-foreground">Line items</h3>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 ml-6">
              {isCustomTable
                ? "Custom Multi-Column Table"
                : "Standard Line Items"}
            </p>
          </div>

          {/* Mode Switcher: Standard Table vs Custom BOQ Table */}
          <div className="inline-flex rounded-lg border border-border bg-surface-subtle/80 p-0.5 text-xs font-semibold">
            <button
              type="button"
              disabled={locked}
              onClick={() =>
                form.setValue("isCustomTable", false, { shouldDirty: true })
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all cursor-pointer ${
                !isCustomTable
                  ? "bg-surface text-foreground shadow-xs font-bold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>Standard</span>
            </button>
            <button
              type="button"
              disabled={locked}
              onClick={() =>
                form.setValue("isCustomTable", true, { shouldDirty: true })
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all cursor-pointer ${
                isCustomTable
                  ? "bg-surface text-foreground shadow-xs font-bold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>Custom Table</span>
            </button>
          </div>
        </div>

        {/* MODE A: Standard Line Items Table */}
        {!isCustomTable && (
          <fieldset disabled={locked} className="space-y-4 min-w-0 max-w-full [min-inline-size:0]">
            {/* Toolbar: Section / Title Input Matching Image 1 */}
            <div className="relative w-full">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted-foreground">
                <LayoutGrid className="h-4 w-4" />
              </div>
              <input
                {...form.register("tableLabel")}
                disabled={locked}
                type="text"
                placeholder="Line if required (e.g. Scope of Work, Deliverables, Phase #1)"
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border/80 bg-surface text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-brand focus:border-brand transition-colors h-9 font-medium"
              />
            </div>

            {/* High-Density Spreadsheet Table (Image 0 Duck UI Crisp 1px Grid) */}
            <div className="overflow-x-auto rounded-xl border border-border/80 shadow-2xs bg-surface">
              <table className="w-full text-left border-collapse border border-border/80 text-xs table-fixed">
                <thead>
                  <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-[11px] font-semibold">
                    <th className="py-2.5 px-2 w-10 text-center border border-border/80 font-mono text-[11px]">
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
                    <th className="py-2.5 px-2 w-28 text-right border border-border/80">
                      AMOUNT
                    </th>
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
                    const lineTotal =
                      itemType === "descriptionOnly"
                        ? 0
                        : itemType === "flatFee"
                          ? price
                          : qty * price;

                    return (
                      <tr
                        key={item.id}
                        className="group hover:bg-surface-subtle/20 transition-colors"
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
                            placeholder="Description of item or service..."
                            className="w-full px-2.5 py-1.5 rounded bg-transparent border-0 focus:ring-1 focus:ring-brand focus:bg-surface text-foreground text-xs transition-colors outline-none placeholder:text-muted-foreground"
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
                              type="number"
                              step="any"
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
                              type="number"
                              step="any"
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
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-foreground border border-border/80">
                          {itemType !== "descriptionOnly"
                            ? lineTotal.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })
                            : "—"}
                        </td>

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
                className="gap-1.5 text-xs h-8 cursor-pointer"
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
              <div key={i} className="space-y-3 min-w-0 max-w-full">
                <DocumentTableEditor
                  table={table}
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
                  variant="secondary"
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

      {/* 3. Customer Notes Section */}
      <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs min-w-0 max-w-full">
        <RHFTextarea
          control={form.control}
          name="notes"
          label="Customer Notes & Instructions"
          inputProps={{
            rows: 3,
            placeholder:
              "Thank you for your business. Please include the invoice number in your payment reference.",
          }}
        />
      </section>
    </div>
  );
}
