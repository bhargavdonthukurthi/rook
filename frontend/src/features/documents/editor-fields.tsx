import { useFieldArray, type UseFormReturn } from "react-hook-form";
import {
  Button,
  RHFField,
  RHFTextarea,
  RHFSelect,
  RHFCheckbox,
  InlineAlert,
} from "../../design-system";
import { useClients, useProjects } from "../../api/resource-hooks";
import type { TaxRate } from "../../api/resource-schemas";
import { useWorkspace } from "../../app/workspace-context";
import type { DocumentForm } from "./schemas";
import { ClientCard } from "./client-card";
import { Plus, Trash2 } from "lucide-react";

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
      {/* Client and Recipient Details */}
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
        <InlineAlert tone="error">
          Client choices could not load. Enter the recipient manually or retry.
        </InlineAlert>
      )}

      {/* Standard Line Items Section */}
      <section className="bg-card rounded-xl border border-border p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Line Items
          </h2>
          <RHFCheckbox
            control={form.control}
            name="isCustomTable"
            label="Use custom tables"
          />
        </div>

        {!isCustomTable && (
          <fieldset disabled={locked} className="space-y-4">
            <RHFField
              control={form.control}
              name="tableLabel"
              label="Items table label"
              placeholder="e.g. Description of Services & Deliverables"
            />

            <div className="space-y-3">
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
                  <div
                    key={item.id}
                    className="bg-muted/30 rounded-lg border border-border p-3 space-y-3"
                  >
                    <div className="flex items-start gap-2">
                      <div className="flex-1">
                        <RHFField
                          control={form.control}
                          name={`items.${index}.description`}
                          label={`Item ${index + 1} description`}
                          placeholder="Item or service description"
                        />
                      </div>
                      <div className="w-36">
                        <RHFSelect
                          control={form.control}
                          name={`items.${index}.type`}
                          label={`Item ${index + 1} type`}
                          options={[
                            { value: "standard", label: "Qty × Rate" },
                            { value: "flatFee", label: "Flat fee" },
                            {
                              value: "descriptionOnly",
                              label: "Text only",
                            },
                          ]}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                      {itemType === "standard" && (
                        <div className="sm:col-span-4">
                          <RHFField
                            control={form.control}
                            name={`items.${index}.quantity`}
                            label={`Item ${index + 1} quantity`}
                          />
                        </div>
                      )}
                      {itemType !== "descriptionOnly" && (
                        <div className={itemType === "flatFee" ? "sm:col-span-8" : "sm:col-span-4"}>
                          <RHFField
                            control={form.control}
                            name={`items.${index}.unitPrice`}
                            label={`Item ${index + 1} rate`}
                          />
                        </div>
                      )}
                      {itemType !== "descriptionOnly" && (
                        <div className="sm:col-span-3 flex items-center justify-between sm:justify-start sm:gap-2 pb-2">
                          <span className="text-xs text-muted-foreground font-medium">
                            Amount:
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-xs text-foreground">
                            {lineTotal.toFixed(2)}
                          </span>
                        </div>
                      )}
                      <div className="sm:col-span-1 flex justify-end pb-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove item ${index + 1}`}
                          className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive"
                          onClick={() => items.remove(index)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() =>
                items.append({
                  description: "",
                  quantity: "1",
                  unitPrice: "0",
                  type: "standard",
                })
              }
            >
              <Plus className="h-4 w-4" />
              <span>Add line item</span>
            </Button>
          </fieldset>
        )}
      </section>

      {/* Notes Section */}
      <section className="bg-card rounded-xl border border-border p-5 shadow-sm">
        <RHFTextarea
          control={form.control}
          name="notes"
          label="Notes"
          placeholder="Thank you for your business. Please include invoice number on your payment reference."
        />
      </section>
    </div>
  );
}
