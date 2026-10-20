import { useFieldArray, type UseFormReturn } from "react-hook-form";
import {
  Button,
  RHFField,
  RHFTextarea,
  InlineAlert,
} from "../../design-system";
import { useClients, useProjects } from "../../api/resource-hooks";
import type { TaxRate } from "../../api/resource-schemas";
import { useWorkspace } from "../../app/workspace-context";
import type { DocumentForm } from "./schemas";
import { ClientCard } from "./client-card";
import { Plus, Trash2, Layers, TableProperties } from "lucide-react";

export function EditorFields({
  form,
  locked,
  taxes: _taxes,
  initialClientId,
  kind: _kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  initialClientId?: number;
  kind: "quote" | "invoice";
}) {
  const { modules } = useWorkspace();
  const hasClients = modules.includes("clients");
  const hasProjects = modules.includes("projects");
  const clients = useClients(hasClients);
  const projects = useProjects(hasProjects);

  const items = useFieldArray({ control: form.control, name: "items" });
  const isCustomTable = form.watch("isCustomTable");

  return (
    <div className="space-y-6">
      {/* 1. Recipient / Bill To Section */}
      <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs">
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

      {/* 2. Line Items Table Section */}
      <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs space-y-4">
        {/* Section Header with Segmented View Mode Toggle */}
        <div className="flex items-center justify-between flex-wrap gap-3 pb-2 border-b border-border/60">
          <div className="flex items-center gap-2">
            <TableProperties className="h-4 w-4 text-brand" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Line Items & Services
            </h3>
          </div>

          {/* Mode Switcher: Standard Table vs Custom BOQ Table */}
          <div className="inline-flex rounded-lg border border-border bg-surface-subtle/70 p-0.5 text-xs font-medium">
            <button
              type="button"
              disabled={locked}
              onClick={() => form.setValue("isCustomTable", false, { shouldDirty: true })}
              className={`px-3 py-1 rounded-md transition-all cursor-pointer ${
                !isCustomTable
                  ? "bg-surface text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Standard Items
            </button>
            <button
              type="button"
              disabled={locked}
              onClick={() => form.setValue("isCustomTable", true, { shouldDirty: true })}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md transition-all cursor-pointer ${
                isCustomTable
                  ? "bg-surface text-foreground shadow-xs font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Layers className="h-3 w-3" />
              <span>Multi-column BOQ</span>
            </button>
          </div>
        </div>

        {/* Standard Line Items Table */}
        {!isCustomTable && (
          <fieldset disabled={locked} className="space-y-4">
            <div className="w-full sm:w-80">
              <RHFField
                control={form.control}
                name="tableLabel"
                label="Table section label (optional)"
                inputProps={{ placeholder: "e.g. Deliverables & Milestones" }}
              />
            </div>

            {/* Desktop / Tablet Table View */}
            <div className="overflow-x-auto rounded-xl border border-border/80">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-surface-subtle/80 text-muted-foreground uppercase tracking-wider text-[11px] font-semibold border-b border-border/80">
                    <th className="py-2.5 px-3 w-8 text-center">#</th>
                    <th className="py-2.5 px-3">Description</th>
                    <th className="py-2.5 px-3 w-32">Type</th>
                    <th className="py-2.5 px-3 w-20 text-right">Qty</th>
                    <th className="py-2.5 px-3 w-28 text-right">Rate</th>
                    <th className="py-2.5 px-3 w-28 text-right">Amount</th>
                    <th className="py-2.5 px-2 w-10 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {items.fields.map((item, index) => {
                    const itemType = form.watch(`items.${index}.type`);
                    const qty = Number(form.watch(`items.${index}.quantity`)) || 0;
                    const price = Number(form.watch(`items.${index}.unitPrice`)) || 0;
                    const lineTotal =
                      itemType === "descriptionOnly"
                        ? 0
                        : itemType === "flatFee"
                          ? price
                          : qty * price;

                    return (
                      <tr
                        key={item.id}
                        className="group hover:bg-surface-subtle/30 transition-colors"
                      >
                        {/* Index */}
                        <td className="py-2 px-3 text-center text-muted-foreground font-mono">
                          {index + 1}
                        </td>

                        {/* Description */}
                        <td className="py-2 px-3">
                          <input
                            {...form.register(`items.${index}.description`)}
                            disabled={locked}
                            placeholder="Description of item or service..."
                            className="w-full px-2.5 py-1.5 rounded-md border border-transparent hover:border-border focus:border-brand focus:ring-1 focus:ring-brand bg-transparent text-foreground text-xs transition-colors"
                          />
                        </td>

                        {/* Type */}
                        <td className="py-2 px-3">
                          <select
                            {...form.register(`items.${index}.type`)}
                            disabled={locked}
                            aria-label={`Item ${index + 1} type`}
                            className="w-full px-2 py-1.5 rounded-md border border-border/60 bg-surface text-foreground text-xs"
                          >
                            <option value="standard">Qty × Rate</option>
                            <option value="flatFee">Flat fee</option>
                            <option value="descriptionOnly">Text only</option>
                          </select>
                        </td>

                        {/* Quantity */}
                        <td className="py-2 px-3 text-right">
                          {itemType === "standard" ? (
                            <input
                              {...form.register(`items.${index}.quantity`)}
                              disabled={locked}
                              type="number"
                              step="any"
                              aria-label={`Item ${index + 1} quantity`}
                              className="w-full text-right font-mono tabular-nums px-2 py-1.5 rounded-md border border-border/60 bg-surface text-foreground text-xs"
                            />
                          ) : (
                            <span className="text-muted-foreground font-mono">—</span>
                          )}
                        </td>

                        {/* Rate */}
                        <td className="py-2 px-3 text-right">
                          {itemType !== "descriptionOnly" ? (
                            <input
                              {...form.register(`items.${index}.unitPrice`)}
                              disabled={locked}
                              type="number"
                              step="any"
                              aria-label={`Item ${index + 1} rate`}
                              className="w-full text-right font-mono tabular-nums px-2 py-1.5 rounded-md border border-border/60 bg-surface text-foreground text-xs"
                            />
                          ) : (
                            <span className="text-muted-foreground font-mono">—</span>
                          )}
                        </td>

                        {/* Amount */}
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-foreground">
                          {itemType !== "descriptionOnly"
                            ? lineTotal.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })
                            : "—"}
                        </td>

                        {/* Remove Action */}
                        <td className="py-2 px-2 text-center">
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
                className="gap-1.5 text-xs h-8"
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
      </section>

      {/* 3. Notes Section */}
      <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs">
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
