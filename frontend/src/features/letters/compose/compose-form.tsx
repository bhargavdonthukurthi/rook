import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Button,
  buttonVariants,
  ButtonGroup,
  Combobox,
  DateField,
  FormField,
  InlineAlert,
  Input,
  MoneyInput,
  RichTextEditor,
  Select,
  Textarea,
  type ComboboxOption,
} from "../../../design-system";
import { safeMessage } from "../../../api/errors";
import type { useClientSearch } from "../../../api/record-search";
import {
  knownVariablesForTemplate,
  variablesForSchemaKind,
  type TemplateCapabilityContext,
  type TemplateVariable,
} from "../../documents/public";
import type { TemplateInputRequirements } from "../../documents/public";
import type { CustomTableRow } from "../../documents/public";
import type { Employee } from "../../employees/public";
import {
  customLabels,
  fieldGroups,
  type ComposeForm,
  type RecipientKind,
  type ResolvedTemplate,
  type TemplateChoice,
} from "./compose-model";

export interface ComposeFormProps {
  form: ComposeForm;
  patch: (change: Partial<ComposeForm>) => void;
  template: ResolvedTemplate;
  introspection: TemplateInputRequirements;
  choices: TemplateChoice[];
  hasOwnTemplates: boolean;
  /** The template a saved letter was written on, shown under the select. */
  writtenOn: string;
  employees: UseQueryResult<Employee[]>;
  clients: ReturnType<typeof useClientSearch>;
  employeesEnabled: boolean;
  clientsEnabled: boolean;
  onPickTemplate: (key: string) => void;
  onPickRecipientKind: (kind: RecipientKind) => void;
  onPickEmployee: (id: string | null) => void;
  onPickClient: (id: string | null) => void;
  capabilityContext?: TemplateCapabilityContext;
  unfilled: { key: string; label: string }[];
  galleryHref: string;
}

const KINDS: { kind: RecipientKind; label: string }[] = [
  { kind: "employee", label: "Employee" },
  { kind: "customer", label: "Customer" },
  { kind: "other", label: "Someone else" },
];

/** The "Letter" pane: template, recipient, letter fields, type-specific fields and the wording. */
export function ComposeFormPane(props: ComposeFormProps) {
  const { form, patch, template, introspection } = props;
  const groups = fieldGroups(template.type, template.schema);
  const variables: readonly TemplateVariable[] = [
    ...variablesForSchemaKind(template.schema.kind, props.capabilityContext),
    ...(template.schema.customFields ?? []).map((f) => ({
      key: `custom.${f.key}`,
      label: f.label,
      group: "Custom fields" as const,
    })),
  ];
  const knownVariables = knownVariablesForTemplate(template.schema);
  const labels = customLabels(template.type);
  const employeeOptions: ComboboxOption[] = (props.employees.data ?? []).map(
    (e) => ({
      value: String(e.id),
      label: e.name,
      ...(e.role ? { description: e.role } : {}),
    }),
  );
  const clientOptions: ComboboxOption[] = (props.clients.data ?? []).map(
    (c) => ({ value: String(c.id), label: c.name }),
  );
  const unavailable: Record<RecipientKind, string> = {
    employee: props.employeesEnabled ? "" : "The Employees module is off for this organization.",
    customer: props.clientsEnabled ? "" : "The Clients module is off for this organization.",
    other: "",
  };
  const kindReason = KINDS.map((k) => unavailable[k.kind]).filter(Boolean);
  return (
    <div className="compose-pane">
      <section className="compose-section" aria-labelledby="compose-template-title">
        <h2 id="compose-template-title">Template</h2>
        {!props.hasOwnTemplates && (
          <InlineAlert
            tone="info"
            title="No letter templates yet"
            action={
              <Link
                to={props.galleryHref}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                Open document templates
              </Link>
            }
          >
            Pick a built-in starter below. Your own letter templates, once saved, appear above the starters.
          </InlineAlert>
        )}
        <FormField
          label="Template"
          hint={props.writtenOn || "Your edits here apply to this letter only; the template is never changed."}
        >
          <Select
            value={form.templateKey}
            onChange={(event) => props.onPickTemplate(event.target.value)}
          >
            {props.choices.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </FormField>
      </section>

      <section className="compose-section" aria-labelledby="compose-recipient-title">
        <h2 id="compose-recipient-title">Recipient</h2>
        <ButtonGroup label="Recipient type">
          {KINDS.map(({ kind, label }) => (
            <Button
              key={kind}
              variant="secondary"
              aria-pressed={form.recipientKind === kind}
              disabled={!!unavailable[kind]}
              onClick={() => props.onPickRecipientKind(kind)}
            >
              {label}
            </Button>
          ))}
        </ButtonGroup>
        {kindReason.length > 0 && (
          <p className="field-hint">{kindReason.join(" ")}</p>
        )}
        {form.recipientKind === "employee" && (
          <>
            {props.employees.isError && (
              <InlineAlert
                tone="error"
                action={
                  <Button variant="secondary" size="sm" onClick={() => void props.employees.refetch()}>
                    Try again
                  </Button>
                }
              >
                {`The employee list could not be loaded. ${safeMessage(props.employees.error)}`}
              </InlineAlert>
            )}
            <FormField label="Employee" required>
              <Combobox
                options={employeeOptions}
                value={form.employeeId || null}
                placeholder={props.employees.isPending ? "Loading employees..." : "Search employees"}
                disabled={props.employees.isPending}
                emptyText="No employees match"
                clearable
                clearLabel="Clear employee"
                onValueChange={props.onPickEmployee}
              />
            </FormField>
            <div className="compose-row">
              <FormField label="Designation">
                <Input value={form.designation} onChange={(e) => patch({ designation: e.target.value })} />
              </FormField>
              <FormField label="Department">
                <Input value={form.department} onChange={(e) => patch({ department: e.target.value })} />
              </FormField>
              <FormField label="Joining date">
                <DateField value={form.joiningDate} onValueChange={(joiningDate) => patch({ joiningDate })} />
              </FormField>
              {groups.exitDate && (
                <FormField label="Last working day">
                  <DateField value={form.exitDate} onValueChange={(exitDate) => patch({ exitDate })} />
                </FormField>
              )}
            </div>
          </>
        )}
        {form.recipientKind === "customer" && (
          <>
            {props.clients.isError && (
              <InlineAlert
                tone="error"
                action={
                  <Button variant="secondary" size="sm" onClick={() => void props.clients.refetch()}>
                    Try again
                  </Button>
                }
              >
                {`The customer list could not be loaded. ${safeMessage(props.clients.error)}`}
              </InlineAlert>
            )}
            <FormField label="Customer" required>
              <Combobox
                options={clientOptions}
                value={form.clientId || null}
                placeholder={props.clients.isPending ? "Loading customers..." : "Search customers"}
                disabled={props.clients.isPending}
                emptyText="No customers match"
                onQueryChange={props.clients.setQuery}
                filterOptions={false}
                loading={props.clients.isFetching}
                clearable
                clearLabel="Clear customer"
                onValueChange={props.onPickClient}
              />
            </FormField>
            <FormField label="Address">
              <Textarea
                rows={3}
                autoComplete="street-address"
                value={form.recipientAddress}
                onChange={(e) => patch({ recipientAddress: e.target.value })}
                placeholder={"Building, street\nCity, Country"}
              />
            </FormField>
            {groups.exitDate && (
              <FormField label="Last working day">
                <DateField value={form.exitDate} onValueChange={(exitDate) => patch({ exitDate })} />
              </FormField>
            )}
          </>
        )}
        {form.recipientKind === "other" && (
          <>
            <FormField label="Recipient name" required>
              <Input value={form.recipientName} onChange={(e) => patch({ recipientName: e.target.value })} />
            </FormField>
            {groups.exitDate && (
              <FormField label="Last working day">
                <DateField value={form.exitDate} onValueChange={(exitDate) => patch({ exitDate })} />
              </FormField>
            )}
          </>
        )}
      </section>

      <section className="compose-section" aria-labelledby="compose-letter-title">
        <h2 id="compose-letter-title">Letter details</h2>
        <div className="compose-row">
          <FormField label="Date">
            <DateField value={form.letterDate} onValueChange={(letterDate) => patch({ letterDate })} />
          </FormField>
          <FormField label="Reference (optional)">
            <Input value={form.reference} onChange={(e) => patch({ reference: e.target.value })} />
          </FormField>
        </div>
        <FormField label="Subject">
          <Input value={form.subject} onChange={(e) => patch({ subject: e.target.value })} />
        </FormField>
        <div className="compose-row">
          <FormField label="Signatory name">
            <Input value={form.signatoryName} onChange={(e) => patch({ signatoryName: e.target.value })} />
          </FormField>
          <FormField label="Signatory title">
            <Input value={form.signatoryTitle} onChange={(e) => patch({ signatoryTitle: e.target.value })} />
          </FormField>
        </div>
        {(groups.offer || groups.promotion || groups.salaryAmount) && (
          <div className="compose-row">
            <FormField label="Currency">
              <Input
                value={form.currency}
                maxLength={3}
                onChange={(e) => patch({ currency: e.target.value.toUpperCase() })}
              />
            </FormField>
          </div>
        )}
        {groups.offer && (
          <div className="compose-row">
            <FormField label="Offered role">
              <Input value={form.offerRole} onChange={(e) => patch({ offerRole: e.target.value })} />
            </FormField>
            <FormField label="Offered annual salary">
              <MoneyInput
                currency={form.currency}
                value={form.offerSalaryMinor}
                onChange={(offerSalaryMinor) => patch({ offerSalaryMinor })}
              />
            </FormField>
            <FormField label="Start date">
              <DateField value={form.offerStartDate} onValueChange={(offerStartDate) => patch({ offerStartDate })} />
            </FormField>
          </div>
        )}
        {groups.promotion && (
          <div className="compose-row">
            <FormField label="New role">
              <Input value={form.promotionNewRole} onChange={(e) => patch({ promotionNewRole: e.target.value })} />
            </FormField>
            <FormField label="New salary (optional)">
              <MoneyInput
                currency={form.currency}
                value={form.promotionNewSalaryMinor}
                onChange={(promotionNewSalaryMinor) => patch({ promotionNewSalaryMinor })}
              />
            </FormField>
          </div>
        )}
        {(groups.salaryAmount || groups.effectiveDate) && (
          <div className="compose-row">
            {groups.salaryAmount && (
              <FormField label="New annual salary">
                <MoneyInput
                  currency={form.currency}
                  value={form.salaryNewAmountMinor}
                  onChange={(salaryNewAmountMinor) => patch({ salaryNewAmountMinor })}
                />
              </FormField>
            )}
            {groups.effectiveDate && (
              <FormField label="Effective date">
                <DateField
                  value={form.salaryEffectiveDate}
                  onValueChange={(salaryEffectiveDate) => patch({ salaryEffectiveDate })}
                />
              </FormField>
            )}
          </div>
        )}
        {groups.custom && (
          <div className="compose-row">
            {labels.map((label, index) => (
              <FormField key={label} label={label}>
                <Input
                  value={form.custom[index] ?? ""}
                  onChange={(e) => {
                    const custom: ComposeForm["custom"] = [...form.custom];
                    custom[index] = e.target.value;
                    patch({ custom });
                  }}
                />
              </FormField>
            ))}
          </div>
        )}
        {introspection.needsProject && (
          <div className="compose-row">
            <FormField label="Project name">
              <Input
                value={form.projectName}
                onChange={(e) => patch({ projectName: e.target.value })}
              />
            </FormField>
            <FormField label="Work site address">
              <Input
                value={form.projectSite}
                onChange={(e) => patch({ projectSite: e.target.value })}
              />
            </FormField>
          </div>
        )}
        {introspection.needsClient && form.recipientKind === "customer" && (
          <div className="compose-row">
            <FormField label="Client P.O. Box">
              <Input
                value={form.clientPoBox}
                onChange={(e) => patch({ clientPoBox: e.target.value })}
              />
            </FormField>
            <FormField label="Attention / contact">
              <Input
                value={form.clientAttn}
                onChange={(e) => patch({ clientAttn: e.target.value })}
              />
            </FormField>
          </div>
        )}
      </section>

      {introspection.customFields.length > 0 && (
        <section
          className="compose-section"
          aria-labelledby="compose-custom-fields-title"
        >
          <h2 id="compose-custom-fields-title">Template custom fields</h2>
          <div className="compose-row">
            {introspection.customFields.map((field) => {
              const val = form.customValues[field.key] ?? "";
              const setVal = (next: string) =>
                patch({
                  customValues: { ...form.customValues, [field.key]: next },
                });
              return (
                <FormField
                  key={field.key}
                  label={field.label}
                  required={field.required}
                >
                  {field.type === "textarea" ? (
                    <Textarea
                      rows={3}
                      value={val}
                      placeholder={field.placeholder}
                      onChange={(e) => setVal(e.target.value)}
                    />
                  ) : field.type === "date" ? (
                    <DateField value={val} onValueChange={setVal} />
                  ) : field.type === "select" ? (
                    <Select
                      value={val}
                      onChange={(e) => setVal(e.target.value)}
                    >
                      <option value="">Select…</option>
                      {(field.options ?? []).map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input
                      type={field.type === "number" ? "number" : "text"}
                      value={val}
                      placeholder={field.placeholder}
                      maxLength={field.maxLength}
                      onChange={(e) => setVal(e.target.value)}
                    />
                  )}
                </FormField>
              );
            })}
          </div>
        </section>
      )}

      {introspection.hasRosterTable && (
        <section
          className="compose-section"
          aria-labelledby="compose-roster-title"
        >
          <h2 id="compose-roster-title">Workers for roster table</h2>
          {props.employees.isError && (
            <InlineAlert tone="error">
              Unable to load employees for the roster table.
            </InlineAlert>
          )}
          <div className="compose-row" role="group" aria-label="Roster workers">
            {(props.employees.data ?? []).map((emp) => {
              const checked = form.workerIds.includes(emp.id);
              return (
                <label
                  key={emp.id}
                  className="flex items-center gap-2 text-sm"
                >
                  <Input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={checked}
                    onChange={(e) =>
                      patch({
                        workerIds: e.target.checked
                          ? [...form.workerIds, emp.id]
                          : form.workerIds.filter((id) => id !== emp.id),
                      })
                    }
                  />
                  <span>{emp.name}</span>
                </label>
              );
            })}
          </div>
        </section>
      )}

      {introspection.fillableTables.length > 0 && (
        <section
          className="compose-section"
          aria-labelledby="compose-tables-title"
        >
          <h2 id="compose-tables-title">Fillable tables</h2>
          {introspection.fillableTables.map((table) => {
            const rows: CustomTableRow[] =
              form.customTables[table.id] ?? table.rows;
            const setRows = (nextRows: CustomTableRow[]) =>
              patch({
                customTables: { ...form.customTables, [table.id]: nextRows },
              });
            return (
              <div key={table.id} className="space-y-2">
                <p className="field-label">
                  {table.title?.trim() || "Table rows"}
                </p>
                {rows.map((r, rIdx) => (
                  <div
                    key={r.id}
                    className="compose-row items-end"
                    data-testid={`fillable-table-${table.id}-row-${rIdx}`}
                  >
                    {table.columns.map((col) => (
                      <FormField
                        key={col.id}
                        label={`${col.label} (row ${rIdx + 1})`}
                      >
                        <Input
                          value={r.cells[col.id] ?? ""}
                          onChange={(e) =>
                            setRows(
                              rows.map((rowItem, i) =>
                                i === rIdx
                                  ? {
                                      ...rowItem,
                                      cells: {
                                        ...rowItem.cells,
                                        [col.id]: e.target.value,
                                      },
                                    }
                                  : rowItem,
                              ),
                            )
                          }
                        />
                      </FormField>
                    ))}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setRows(rows.filter((_, i) => i !== rIdx))
                      }
                    >
                      Remove row {rIdx + 1}
                    </Button>
                  </div>
                ))}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const cells: Record<string, string> = {};
                    for (const col of table.columns) cells[col.id] = "";
                    setRows([
                      ...rows,
                      { id: `row_${Date.now().toString(36)}_${rows.length + 1}`, cells },
                    ]);
                  }}
                >
                  Add row to {table.title?.trim() || "table"}
                </Button>
              </div>
            );
          })}
        </section>
      )}

      <section className="compose-section" aria-labelledby="compose-body-title">
        <h2 id="compose-body-title">Wording</h2>
        <div className="form-field">
          <p className="field-label">Salutation</p>
          <RichTextEditor
            key={`salutation-${template.key}`}
            ariaLabel="Salutation"
            value={form.salutationHtml}
            onChange={(salutationHtml) => patch({ salutationHtml })}
            variables={variables}
            knownVariables={knownVariables}
            minHeight="3rem"
          />
        </div>
        <div className="form-field">
          <p className="field-label">Letter text</p>
          <RichTextEditor
            key={`body-${template.key}`}
            ariaLabel="Letter text"
            value={form.bodyHtml}
            onChange={(bodyHtml) => patch({ bodyHtml })}
            variables={variables}
            knownVariables={knownVariables}
            minHeight="14rem"
          />
          <p className="field-hint">
            Insert variable adds a field that is filled in from the details above. A field that is not known prints as written.
          </p>
        </div>
        {props.unfilled.length > 0 && (
          <InlineAlert tone="warning" title="Fields not filled in">
            <ul className="compose-unfilled">
              {props.unfilled.map((field) => (
                <li key={field.key}>{field.label}</li>
              ))}
            </ul>
          </InlineAlert>
        )}
      </section>
    </div>
  );
}
