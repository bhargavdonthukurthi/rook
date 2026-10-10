import { useFieldArray, type UseFormReturn } from "react-hook-form";
import { useEffect } from "react";
import {
  Button,
  RHFField,
  RHFTextarea,
  RHFSelect,
  RHFCheckbox,
  RHFBankDetails,
  InlineAlert,
} from "../../design-system";
import { FormSection } from "../../layouts";
import { useClients, useProjects } from "../../api/resource-hooks";
import type { TaxRate } from "../../api/resource-schemas";
import { useWorkspace } from "../../app/workspace-context";
import { clientDisplayName } from "../clients/schemas";
import { suggestedTerms, addDays } from "./model";
import type { DocumentForm } from "./schemas";
export function EditorFields({
  form,
  locked,
  taxes,
  initialClientId,
  kind,
}: {
  form: UseFormReturn<DocumentForm>;
  locked: boolean;
  taxes: TaxRate[];
  initialClientId?: number;
  kind: "quote" | "invoice";
}) {
  const { modules } = useWorkspace();
  const clients = useClients(modules.includes("clients"));
  const projects = useProjects(modules.includes("projects"));
  const currentIssue = form.watch("issueDate"),
    currentDue = form.watch("dueDate");
  const days = Math.round(
    (Date.parse(currentDue) - Date.parse(currentIssue)) / 86400000,
  );
  const presetDays = (kind === "invoice"
    ? [0, 7, 15, 30]
    : [7, 15, 30, 60]
  ).includes(days)
    ? days
    : null;
  const items = useFieldArray({ control: form.control, name: "items" });
  const extras = useFieldArray({ control: form.control, name: "customFields" });
  function chooseClient(id: string) {
    form.setValue("clientId", id, { shouldDirty: true });
    const c = clients.data?.find((c) => String(c.id) === id);
    if (c) {
      form.setValue("clientName", c.name, { shouldDirty: true });
      form.setValue("clientDisplayName", clientDisplayName(c), {
        shouldDirty: true,
      });
      form.setValue("clientEmail", c.email, { shouldDirty: true });
      form.setValue("clientAddress", c.address, { shouldDirty: true });
      if (typeof c.meta_json.salutation === "string")
        form.setValue("salutation", c.meta_json.salutation, {
          shouldDirty: true,
        });
    }
  }
  useEffect(() => {
    if (initialClientId && clients.data && form.getValues("clientId") === "") {
      const c = clients.data.find((c) => c.id === initialClientId);
      if (c) {
        form.setValue("clientId", String(c.id));
        form.setValue("clientName", c.name);
        form.setValue("clientDisplayName", clientDisplayName(c));
        if (typeof c.meta_json.salutation === "string")
          form.setValue("salutation", c.meta_json.salutation);
        form.setValue("clientEmail", c.email);
        form.setValue("clientAddress", c.address);
      }
    }
  }, [clients.data, initialClientId, form]);
  return (
    <>
      <FormSection title="Recipient and document">
        <fieldset disabled={locked} className="field-stack">
          {modules.includes("clients") && (
            <RHFSelect
              control={form.control}
              name="clientId"
              label="Saved client"
              onValueChange={chooseClient}
              options={[
                { value: "", label: "Enter details manually" },
                ...(clients.data?.map((c) => ({
                  value: String(c.id),
                  label: c.name,
                })) ?? []),
              ]}
            />
          )}
          {clients.isError && (
            <InlineAlert tone="error">
              Client choices could not load. Enter the recipient manually or
              retry.
            </InlineAlert>
          )}
          <Button
            variant="ghost"
            disabled={locked}
            onClick={() => chooseClient(form.getValues("clientId"))}
          >
            Apply selected client details
          </Button>
          <RHFField
            control={form.control}
            name="clientName"
            label="Client name"
            required
          />
          <RHFField
            control={form.control}
            name="clientEmail"
            label="Client email"
          />
          <RHFTextarea
            control={form.control}
            name="clientAddress"
            label="Client address"
          />
          <RHFField
            control={form.control}
            name="salutation"
            label="Salutation"
          />
          <RHFField
            control={form.control}
            name="reference"
            label="Reference"
            hint="Leave blank for server numbering."
          />
          {modules.includes("projects") && (
            <RHFSelect
              control={form.control}
              name="projectId"
              label="Saved project"
              onValueChange={(id) => {
                const project = projects.data?.find((p) => String(p.id) === id);
                if (project)
                  form.setValue("project", project.name, { shouldDirty: true });
              }}
              options={[
                { value: "", label: "No linked project" },
                ...(projects.data?.map((p) => ({
                  value: String(p.id),
                  label: p.name,
                })) ?? []),
              ]}
            />
          )}
          <Button
            variant="ghost"
            onClick={() => {
              const p = projects.data?.find(
                (p) => String(p.id) === form.getValues("projectId"),
              );
              if (p) form.setValue("project", p.name, { shouldDirty: true });
            }}
          >
            Apply selected project name
          </Button>
          <RHFField
            control={form.control}
            name="project"
            label="Project name"
          />
          <RHFField
            control={form.control}
            name="issueDate"
            label="Issue date"
            onValueChange={(value) => {
              if (presetDays !== null && Number.isFinite(Date.parse(value)))
                form.setValue("dueDate", addDays(value, presetDays), {
                  shouldDirty: true,
                });
            }}
            inputProps={{ type: "date" }}
          />
          <RHFField
            control={form.control}
            name="currencyCode"
            label="Transaction currency"
          />
        </fieldset>
        <div className="field-stack">
          <RHFField
            control={form.control}
            name="dueDate"
            label="Due / validity date"
            inputProps={{ type: "date" }}
          />
          <div className="page-actions">
            {(kind === "invoice" ? [0, 7, 15, 30] : [7, 15, 30, 60]).map(
              (days) => (
                <Button
                  key={days}
                  variant="ghost"
                  onClick={() => {
                    form.setValue(
                      "dueDate",
                      addDays(form.getValues("issueDate"), days),
                      { shouldDirty: true },
                    );
                    if (kind === "invoice")
                      form.setValue(
                        "paymentTerms",
                        suggestedTerms(
                          days,
                          Number(form.getValues("retentionPercent")),
                        ),
                        { shouldDirty: true },
                      );
                  }}
                >
                  {days === 0 ? "Due on receipt" : `${days} days`}
                </Button>
              ),
            )}
          </div>
          <RHFField control={form.control} name="subject" label="Subject" />
        </div>
      </FormSection>
      <FormSection title="Line items">
        <fieldset disabled={locked} className="field-stack">
          <RHFCheckbox
            control={form.control}
            name="isCustomTable"
            label="Use custom tables"
            hint="Switching keeps both modes on this device. Only the selected mode is saved."
          />
          {!form.watch("isCustomTable") && (
            <>
              <RHFField
                control={form.control}
                name="tableLabel"
                label="Items table label"
              />
              {items.fields.map((item, index) => (
                <section
                  key={item.id}
                  aria-label={`Item ${index + 1}`}
                  className="detail-panel"
                >
                  <RHFField
                    control={form.control}
                    name={`items.${index}.description`}
                    label={`Item ${index + 1} description`}
                  />
                  <RHFSelect
                    control={form.control}
                    name={`items.${index}.type`}
                    label={`Item ${index + 1} type`}
                    options={[
                      { value: "standard", label: "Quantity × rate" },
                      { value: "flatFee", label: "Flat fee" },
                      { value: "descriptionOnly", label: "Description only" },
                    ]}
                  />
                  <RHFField
                    control={form.control}
                    name={`items.${index}.quantity`}
                    label={`Item ${index + 1} quantity`}
                  />
                  <RHFField
                    control={form.control}
                    name={`items.${index}.unitPrice`}
                    label={`Item ${index + 1} rate`}
                  />
                  <Button variant="ghost" onClick={() => items.remove(index)}>
                    Remove item {index + 1}
                  </Button>
                </section>
              ))}
              <Button
                variant="secondary"
                onClick={() =>
                  items.append({
                    description: "",
                    quantity: "1",
                    unitPrice: "0",
                    type: "standard",
                  })
                }
              >
                Add line item
              </Button>
            </>
          )}
        </fieldset>
      </FormSection>
      <FormSection title="Taxes and adjustments">
        <fieldset disabled={locked} className="field-stack">
          <RHFField
            control={form.control}
            name="taxPercent"
            label="Tax percent"
          />
          <div className="page-actions">
            <Button
              variant="ghost"
              onClick={() =>
                form.setValue("taxPercent", "0", { shouldDirty: true })
              }
            >
              No tax
            </Button>
            {taxes.map((t) => (
              <Button
                variant="ghost"
                key={t.id}
                onClick={() =>
                  form.setValue("taxPercent", String(t.percent), {
                    shouldDirty: true,
                  })
                }
              >
                {t.name} ({t.percent}%)
              </Button>
            ))}
          </div>
          <RHFField
            control={form.control}
            name="retentionPercent"
            label="Retention percent"
            onValueChange={(value) => {
              const percent = Number(value);
              if (!Number.isFinite(percent) || value.trim() === "") return;
              if (percent > 0 && !form.getValues("retentionReleaseDate"))
                form.setValue(
                  "retentionReleaseDate",
                  addDays(form.getValues("issueDate"), 365),
                  { shouldDirty: true },
                );
              if (kind === "invoice" && presetDays !== null)
                form.setValue(
                  "paymentTerms",
                  suggestedTerms(presetDays, percent),
                  { shouldDirty: true },
                );
            }}
          />
          <RHFField
            control={form.control}
            name="discountValue"
            label="Discount"
          />
          <RHFCheckbox
            control={form.control}
            name="discountIsPercent"
            label="Discount is a percentage"
          />
          {(["shippingCharges", "adjustment", "roundOff"] as const).map(
            (name) => (
              <RHFField
                key={name}
                control={form.control}
                name={name}
                label={
                  {
                    shippingCharges: "Shipping charges",
                    adjustment: "Adjustment",
                    roundOff: "Round off",
                  }[name]
                }
              />
            ),
          )}
        </fieldset>
        <RHFField
          control={form.control}
          name="retentionReleaseDate"
          label="Retention release date"
          inputProps={{ type: "date" }}
        />
      </FormSection>
      <FormSection title="Terms and PDF">
        <div className="field-stack">
          <RHFTextarea control={form.control} name="notes" label="Notes" />
          <RHFTextarea
            control={form.control}
            name="paymentTerms"
            label="Payment terms"
          />
          <RHFBankDetails control={form.control} name="bankDetails" />
          <RHFSelect
            control={form.control}
            name="pdfLayout"
            label="PDF template"
            options={[
              { value: "letterhead", label: "Letterhead" },
              { value: "modern", label: "Modern" },
            ]}
          />
          <RHFCheckbox
            control={form.control}
            name="showSubtotal"
            label="Show subtotal"
          />
          {extras.fields.map((extra, index) => (
            <div className="detail-panel" key={extra.id}>
              <RHFField
                control={form.control}
                name={`customFields.${index}.label`}
                label={`Extra field ${index + 1} label`}
              />
              <RHFField
                control={form.control}
                name={`customFields.${index}.value`}
                label={`Extra field ${index + 1} value`}
              />
              <Button variant="ghost" onClick={() => extras.remove(index)}>
                Remove extra field {index + 1}
              </Button>
            </div>
          ))}
          <Button
            variant="secondary"
            onClick={() => extras.append({ label: "", value: "" })}
          >
            Add extra field
          </Button>
        </div>
      </FormSection>
    </>
  );
}
