import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Button,
  buttonVariants,
  ButtonGroup,
  Checkbox,
  Combobox,
  ConfirmDialog,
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
import type { CustomTableBlock, CustomTableRow, DividerBlock, ImageBlock, TemplateBlock } from "../../documents/public";
import type { Employee } from "../../employees/public";
import { bodyBlockOf, salutationBlockOf, titleBlockOf } from "./apply-overrides";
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
  organizationName: string;
}

const KINDS: { kind: RecipientKind; label: string }[] = [
  { kind: "employee", label: "Employee" },
  { kind: "customer", label: "Customer" },
  { kind: "other", label: "Other or no recipient" },
];

/** The "Letter" pane: template, recipient, letter fields, type-specific fields and the wording. */
export function ComposeFormPane(props: ComposeFormProps) {
  const { form, patch, template, introspection } = props;
  const [workerSearch, setWorkerSearch] = useState("");
  const [newFieldName, setNewFieldName] = useState("");
  const [newFieldType, setNewFieldType] = useState<"text" | "textarea" | "date" | "number" | "select">("text");
  const [fieldOptions, setFieldOptions] = useState("");
  const [fieldRequired, setFieldRequired] = useState(false);
  const [fieldToRemove, setFieldToRemove] = useState<{ key: string; label: string } | null>(null);
  const [showSalutation, setShowSalutation] = useState(Boolean(form.salutationHtml));
  const [removeColumn, setRemoveColumn] = useState<{ tableId: string; columnId: string; label: string } | null>(null);
  const [removeTable, setRemoveTable] = useState<string | null>(null);
  const [removeSection, setRemoveSection] = useState<string | null>(null);
  const [removeRoster, setRemoveRoster] = useState<string | null>(null);
  const [removeDecoration, setRemoveDecoration] = useState<string | null>(null);
  const [removeRow, setRemoveRow] = useState<{ tableId: string; rowId: string; rowNumber: number } | null>(null);
  const groups = fieldGroups(template.type, template.schema);
  const variables: readonly TemplateVariable[] = [
    ...variablesForSchemaKind(template.schema.kind, props.capabilityContext),
    ...introspection.customFields.map((f) => ({
      key: `custom.${f.key}`,
      label: f.label,
      group: "Custom fields" as const,
    })),
  ];
  const knownVariables = knownVariablesForTemplate(template.schema);
  const labels = customLabels(template.type);
  const updateTable = (table: CustomTableBlock) => {
    if (form.addedTables.some((item) => item.id === table.id))
      patch({ addedTables: form.addedTables.map((item) => item.id === table.id ? table : item) });
    else
      patch({ tableOverrides: { ...form.tableOverrides, [table.id]: table } });
  };
  const renderInlineTable = (table: CustomTableBlock) => {
    const rows = table.fillMode === "per_document" ? (form.customTables[table.id] ?? table.rows) : table.rows;
    const updateRows = (next: CustomTableRow[]) => {
      if (table.fillMode === "per_document") patch({ customTables: { ...form.customTables, [table.id]: next } });
      else updateTable({ ...table, rows: next });
    };
    return <div key={table.id} className="compose-inline-table">
      <div className="compose-inline-table-heading"><strong>{table.title || "Table"}</strong><a href="#compose-tables-title">Table options</a></div>
      <div className="compose-table-scroll">
        {/* eslint-disable-next-line local/feature-policy */}
        <table className="compose-table">
        <thead><tr>{table.columns.map((column) => <th key={column.id} scope="col">{column.label}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={row.id}>{table.columns.map((column, columnIndex) => <td key={column.id}>
          <Input aria-label={`${column.label} (row ${rowIndex + 1})`} value={row.cells[column.id] ?? ""} onChange={(event) => updateRows(rows.map((item) => item.id === row.id ? { ...item, cells: { ...item.cells, [column.id]: event.target.value } } : item))} onPaste={(event) => {
            const text = event.clipboardData.getData("text/plain");
            if (!/[\t\r\n]/.test(text)) return;
            event.preventDefault();
            const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").slice(0, 2000);
            const next = rows.map((item) => ({ ...item, cells: { ...item.cells } }));
            lines.forEach((line, index) => {
              const destination = rowIndex + index;
              if (destination >= 2000) return;
              while (next.length <= destination) next.push({ id: `row_${crypto.randomUUID()}`, cells: {} });
              line.split("\t").forEach((value, offset) => {
                const target = table.columns[columnIndex + offset];
                if (target) next[destination]!.cells[target.id] = value.slice(0, 4000);
              });
            });
            updateRows(next);
          }} />
        </td>)}</tr>)}</tbody>
      </table></div>
      <Button type="button" variant="ghost" size="sm" onClick={() => updateRows([...rows, { id: `row_${crypto.randomUUID()}`, cells: Object.fromEntries(table.columns.map((column) => [column.id, ""])) }])}>Add row to {table.title?.trim() || "table"}</Button>
    </div>;
  };
  const bodyId = bodyBlockOf(template.schema)?.id;
  const salutationId = salutationBlockOf(template.schema)?.id;
  const titleId = titleBlockOf(template.schema)?.id;
  const rowIds = [...new Set([...form.rowOrder.filter((id) => template.schema.rows.some((row) => row.id === id)), ...template.schema.rows.map((row) => row.id)])];
  const orderedRows = rowIds.flatMap((id) => template.schema.rows.filter((row) => row.id === id));
  const visibleRows = orderedRows.filter((row) => row.visible !== false && !form.hiddenRows.includes(row.id));
  const contentBlocks = visibleRows.flatMap((row) => row.columns.map((column) => column.block));
  const staticTables = contentBlocks.flatMap((block) => block.type === "custom_table" && block.fillMode !== "per_document" ? [form.tableOverrides[block.id] ?? block] : []);
  const editableTables = [...introspection.fillableTables, ...staticTables];
  const rosterTables = [...template.schema.rows.flatMap((row) => row.columns)
    .map((column) => column.block)
    .filter((block) => block.type === "roster_table"), ...form.addedRosters];
  const additionIds = [...form.addedTables.map((table) => table.id), ...form.addedRosters.map((table) => table.id), ...form.addedDecorations.map((item) => item.id), ...form.addedSections.map((section) => section.id)];
  const additionOrder = [...form.addedOrder.filter((id) => additionIds.includes(id)), ...additionIds.filter((id) => !form.addedOrder.includes(id))];
  const canvasItems: ({ kind: "added"; id: string } | { kind: "block"; block: TemplateBlock })[] = [];
  for (const row of visibleRows) {
    for (const id of additionOrder.filter((item) => form.addedBefore[item] === row.id)) canvasItems.push({ kind: "added", id });
    for (const column of row.columns) canvasItems.push({ kind: "block", block: column.block });
  }
  const unplacedAdditions = additionOrder.filter((id) => !visibleRows.some((row) => row.id === form.addedBefore[id]));
  const signatureIndex = canvasItems.findIndex((item) => item.kind === "block" && item.block.type === "signature_matrix");
  if (signatureIndex >= 0) canvasItems.splice(signatureIndex, 0, ...unplacedAdditions.map((id) => ({ kind: "added" as const, id })));
  const startsNewPage = (id: string) => form.pageBreakOverrides[id] ?? (form.pageBreaks.includes(id) || template.schema.rows.some((row) => row.pageBreakBefore === true && row.columns.some((column) => column.block.id === id)));
  const setStartsNewPage = (id: string, checked: boolean) => {
    if (additionIds.includes(id)) patch({ pageBreaks: checked ? [...form.pageBreaks.filter((item) => item !== id), id] : form.pageBreaks.filter((item) => item !== id) });
    else patch({ pageBreakOverrides: { ...form.pageBreakOverrides, [id]: checked }, pageBreaks: form.pageBreaks.filter((item) => item !== id) });
  };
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
  const renderAddition = (id: string, index: number) => {
          const table = form.addedTables.find((item) => item.id === id);
          const roster = form.addedRosters.find((item) => item.id === id);
          const decoration = form.addedDecorations.find((item) => item.id === id);
          const section = form.addedSections.find((item) => item.id === id);
          if (!table && !roster && !section && !decoration) return null;
          const siblings = additionOrder.filter((item) => (form.addedBefore[item] ?? "") === (form.addedBefore[id] ?? ""));
          const siblingIndex = siblings.indexOf(id);
          const move = (direction: -1 | 1) => {
            const next = [...additionOrder];
            const other = siblings[siblingIndex + direction];
            if (!other) return;
            const target = next.indexOf(other);
            [next[index], next[target]] = [next[target]!, next[index]!];
            patch({ addedOrder: next });
          };
          return <div key={id} className="compose-added-block">
            {form.pageBreaks.includes(id) && <div className="compose-page-break">Page break</div>}
            {table ? renderInlineTable(table) : roster ? <a href="#compose-roster-title" className="compose-canvas-link">{roster.title || "Employee table"} · Choose employees and columns</a> : decoration ? <div className="compose-canvas-link">{decoration.type === "divider" ? "Divider" : `Organization ${decoration.source}`}</div> : section && <RichTextEditor ariaLabel={`Text section ${index + 1}`} value={section.html} onChange={(html) => patch({ addedSections: form.addedSections.map((item) => item.id === id ? { ...item, html } : item) })} variables={variables} knownVariables={knownVariables} variablePickerLabel="Insert field" minHeight="8rem" />}
            <FormField label={`Position of ${table?.title || roster?.title || (decoration?.type === "image" ? decoration.source : decoration?.type === "divider" ? "divider" : `text section ${index + 1}`)}`}><Select value={form.addedBefore[id] ?? ""} onChange={(event) => {
              const next = { ...form.addedBefore };
              if (event.target.value) next[id] = event.target.value; else delete next[id];
              patch({ addedBefore: next });
            }}><option value="">After the document text</option>{template.schema.rows.filter((row) => row.visible !== false && row.columns.some((column) => ["rich_text_section", "text", "callout_box", "custom_table", "roster_table"].includes(column.block.type))).map((row, rowIndex) => <option key={row.id} value={row.id}>Before {row.columns.some((column) => column.block.id === bodyId) ? "document text" : row.columns.some((column) => column.block.id === salutationId) ? "greeting" : `section ${rowIndex + 1}`}</option>)}</Select></FormField>
            <div className="compose-table-actions">
              <Button type="button" variant="ghost" size="sm" disabled={siblingIndex <= 0} onClick={() => move(-1)}>Move up</Button>
              <Button type="button" variant="ghost" size="sm" disabled={siblingIndex >= siblings.length - 1} onClick={() => move(1)}>Move down</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => patch({ pageBreaks: form.pageBreaks.includes(id) ? form.pageBreaks.filter((item) => item !== id) : [...form.pageBreaks, id] })}>{form.pageBreaks.includes(id) ? "Remove page break" : "Start on a new page"}</Button>
              {section && <Button type="button" variant="ghost" size="sm" onClick={() => setRemoveSection(id)}>Remove section</Button>}
              {roster && <Button type="button" variant="ghost" size="sm" onClick={() => setRemoveRoster(id)}>Remove employee table</Button>}
              {decoration && <Button type="button" variant="ghost" size="sm" onClick={() => setRemoveDecoration(id)}>Remove item</Button>}
            </div>
          </div>;
  };
  return (
    <div className="compose-pane">
      <section className="compose-section compose-writing" aria-labelledby="compose-body-title">
        <h2 id="compose-body-title">Document</h2>
        {!titleId && <FormField label="Subject"><Input value={form.subject} onChange={(event) => patch({ subject: event.target.value })} placeholder="Give your document a title" /></FormField>}
        {salutationId && !showSalutation && !form.salutationHtml && <Button type="button" variant="ghost" onClick={() => setShowSalutation(true)}>Add a greeting</Button>}
        {canvasItems.map((item, index) => <div key={item.kind === "added" ? item.id : item.block.id} id={`compose-block-${item.kind === "added" ? item.id : item.block.id}`}>{(() => {
          if (item.kind === "added") return renderAddition(item.id, additionOrder.indexOf(item.id));
          const block = item.block;
          if (block.type === "document_title" && block.id === titleId) return <FormField key={block.id} label="Subject"><Input value={form.subject} onChange={(event) => patch({ subject: event.target.value })} placeholder="Give your document a title" /></FormField>;
          if (block.type === "rich_text_section") {
            const salutation = block.id === salutationId;
            const body = block.id === bodyId;
            if (salutation && !showSalutation && !form.salutationHtml) return null;
            const label = salutation ? "Salutation" : body ? "Letter text" : `Additional section ${index + 1}`;
            const value = salutation ? form.salutationHtml : body ? form.bodyHtml : (form.additionalWording[block.id] ?? block.contentHtml);
            return <div className="form-field" key={block.id}>
              <p className="field-label">{salutation ? "Greeting" : body ? "Document text" : "Text"}</p>
              <RichTextEditor key={`${template.key}-${block.id}`} ariaLabel={label} value={value} onChange={(html) => {
                if (salutation) patch({ salutationHtml: html });
                else if (body) patch({ bodyHtml: html });
                else patch({ additionalWording: { ...form.additionalWording, [block.id]: html } });
              }} variables={variables} knownVariables={knownVariables} variablePickerLabel="Insert field" minHeight={body ? "14rem" : "5rem"} />
            </div>;
          }
          if (block.type === "text" && block.id === "text_recipient" && !form.recipientName && form.recipientKind === "other") return null;
          if (block.type === "text" && block.id === "text_recipient" && !Object.hasOwn(form.textOverrides, block.id)) return <p key={block.id} className="compose-recipient-name">{form.recipientName || "Choose a recipient below"}</p>;
          if (block.type === "text") return <FormField key={block.id} label={`Text section ${index + 1}`}>
            <Textarea rows={3} value={form.textOverrides[block.id] ?? block.text} onChange={(event) => patch({ textOverrides: { ...form.textOverrides, [block.id]: event.target.value } })} />
          </FormField>;
          if (block.type === "callout_box") {
            const value = form.calloutOverrides[block.id] ?? { title: block.title ?? "", contentHtml: block.contentHtml };
            return <div key={block.id} className="compose-callout">
              <FormField label="Box heading"><Input value={value.title} onChange={(event) => patch({ calloutOverrides: { ...form.calloutOverrides, [block.id]: { ...value, title: event.target.value } } })} /></FormField>
              <RichTextEditor ariaLabel={`Box text ${index + 1}`} value={value.contentHtml} onChange={(contentHtml) => patch({ calloutOverrides: { ...form.calloutOverrides, [block.id]: { ...value, contentHtml } } })} variables={variables} knownVariables={knownVariables} variablePickerLabel="Insert field" minHeight="5rem" />
            </div>;
          }
          if (block.type === "custom_table") return renderInlineTable(form.tableOverrides[block.id] ?? block);
          if (block.type === "roster_table") return <a key={block.id} href="#compose-roster-title" className="compose-canvas-link">{block.title || "Employee table"} · Choose employees and columns</a>;
          if (block.type === "page_break") return <div key={block.id} className="compose-page-break">Page break</div>;
          if (block.type === "company_header") return <div key={block.id} className="compose-document-header"><strong>{props.organizationName}</strong><small>Organization letterhead</small></div>;
          if (block.type === "signature_matrix") return <a key={block.id} href="#compose-letter-title" className="compose-canvas-link">Signature · {form.signatoryName || "Add signatory details"}</a>;
          if (block.type === "image") return <div key={block.id} className="compose-canvas-link">Organization {block.source}</div>;
          if (block.type === "divider") return <div key={block.id} className="compose-page-break" />;
          return null;
        })()}</div>)}
        {!bodyId && <div className="form-field"><p className="field-label">Document text</p><RichTextEditor key={`body-${template.key}`} ariaLabel="Letter text" value={form.bodyHtml} onChange={(bodyHtml) => patch({ bodyHtml })} variables={variables} knownVariables={knownVariables} variablePickerLabel="Insert field" minHeight="14rem" /></div>}
        {bodyId && !contentBlocks.some((block) => block.id === bodyId) && <InlineAlert tone="warning">The main text is hidden in this template. Choose a different template or change its layout before adding text.</InlineAlert>}
        {signatureIndex < 0 && unplacedAdditions.map((id) => <div key={id} id={`compose-block-${id}`}>{renderAddition(id, additionOrder.indexOf(id))}</div>)}
        <details className="compose-page-settings">
          <summary>Arrange template sections</summary>
          <p className="field-hint">Move or hide sections from this document. Hidden sections can be shown again here.</p>
          {orderedRows.filter((row) => row.visible !== false).map((row, index, rows) => {
            const labels = row.columns.map(({ block }) => block.type === "company_header" ? "Letterhead" : block.type === "document_title" ? "Title" : block.id === bodyId ? "Document text" : block.id === salutationId ? "Greeting" : block.type === "custom_table" ? "Table" : block.type === "roster_table" ? "Employee table" : block.type === "signature_matrix" ? "Signature" : block.type === "rich_text_section" || block.type === "text" ? "Text" : block.type.replaceAll("_", " "));
            const label = labels.join(" and ") || `Section ${index + 1}`;
            const move = (direction: -1 | 1) => {
              const neighbor = rows[index + direction];
              if (!neighbor) return;
              const next = [...rowIds];
              const from = next.indexOf(row.id), to = next.indexOf(neighbor.id);
              [next[from], next[to]] = [next[to]!, next[from]!];
              patch({ rowOrder: next });
            };
            return <div key={row.id} className="compose-table-actions">
              <Checkbox label={`Show ${label}`} checked={!form.hiddenRows.includes(row.id)} onCheckedChange={(checked) => patch({ hiddenRows: checked ? form.hiddenRows.filter((id) => id !== row.id) : [...form.hiddenRows, row.id] })} />
              <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => move(-1)} aria-label={`Move ${label} up`}>Move up</Button>
              <Button type="button" size="sm" variant="ghost" disabled={index === rows.length - 1} onClick={() => move(1)} aria-label={`Move ${label} down`}>Move down</Button>
            </div>;
          })}
        </details>
        <Button type="button" variant="secondary" onClick={() => {
          const id = `section_${crypto.randomUUID()}`;
          patch({ addedSections: [...form.addedSections, { id, html: "" }], addedOrder: [...additionOrder, id] });
        }}>Add text section</Button>
        <FormField label="Insert an item"><Select value="" onChange={(event) => {
          const value = event.target.value;
          const id = `item_${crypto.randomUUID()}`;
          let item: ImageBlock | DividerBlock;
          if (value === "divider") item = { id, type: "divider" };
          else if (value === "logo" || value === "signature" || value === "stamp") item = { id, type: "image", source: value, size: "medium", align: "left" };
          else return;
          patch({ addedDecorations: [...form.addedDecorations, item], addedOrder: [...additionOrder, id] });
        }}><option value="">Choose an item</option><option value="logo">Organization logo</option><option value="signature">Saved signature</option><option value="stamp">Organization stamp</option><option value="divider">Divider</option></Select></FormField>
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
      <section className="compose-section" aria-labelledby="compose-template-title">
        <h2 id="compose-template-title">Template</h2>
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
        <Link to={props.galleryHref} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          Browse templates
        </Link>
      </section>

      <section className="compose-section" aria-labelledby="compose-recipient-title">
        <h2 id="compose-recipient-title">Recipient</h2>
        <ButtonGroup label="Recipient type">
          {KINDS.map(({ kind, label }) => (
            <Button
              type="button"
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
                  <Button type="button" variant="secondary" size="sm" onClick={() => void props.employees.refetch()}>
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
                  <Button type="button" variant="secondary" size="sm" onClick={() => void props.clients.refetch()}>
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
            <FormField label="Recipient name (optional)">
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

      <details className="compose-section compose-page-settings">
        <summary>Page settings</summary>
        <div className="compose-row">
          <FormField label="Paper size">
            <Select value={form.pageSettings.paperSize ?? template.schema.pageConfig.paperSize ?? (template.schema.pageConfig.size === "LETTER" ? "letter" : "a4")} onChange={(event) => {
              const paperSize = event.target.value as "a4" | "a5" | "a3" | "letter" | "legal";
              patch({ pageSettings: { ...form.pageSettings, paperSize, size: paperSize === "letter" ? "LETTER" : "A4" } });
            }}><option value="a4">A4</option><option value="a5">A5</option><option value="a3">A3</option><option value="letter">Letter</option><option value="legal">Legal</option></Select>
          </FormField>
          <FormField label="Orientation">
            <Select value={form.pageSettings.orientation ?? template.schema.pageConfig.orientation} onChange={(event) => patch({ pageSettings: { ...form.pageSettings, orientation: event.target.value === "landscape" ? "landscape" : "portrait" } })}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></Select>
          </FormField>
          <FormField label="Page numbers">
            <Select value={(form.pageSettings.pageNumbers ?? template.schema.pageConfig.pageNumbers) === "none" ? "none" : "footer_left"} onChange={(event) => patch({ pageSettings: { ...form.pageSettings, pageNumbers: event.target.value === "none" ? "none" : "footer_left" } })}><option value="footer_left">Show</option><option value="none">Hide</option></Select>
          </FormField>
          <FormField label="Margins">
            <Select value={(() => {
              const margins = form.pageSettings.marginsMm ?? template.schema.pageConfig.marginsMm;
              const equal = margins.top === margins.right && margins.top === margins.bottom && margins.top === margins.left;
              return equal && [10, 15, 25].includes(margins.top) ? String(margins.top) : "custom";
            })()} onChange={(event) => {
              if (event.target.value === "custom") {
                const { marginsMm: _margins, ...settings } = form.pageSettings;
                void _margins;
                patch({ pageSettings: settings });
                return;
              }
              const mm = Number(event.target.value);
              patch({ pageSettings: { ...form.pageSettings, marginsMm: { top: mm, right: mm, bottom: mm, left: mm } } });
            }}><option value="15">Normal</option><option value="10">Narrow</option><option value="25">Wide</option><option value="custom">Template settings</option></Select>
          </FormField>
        </div>
      </details>

      <section className="compose-section" aria-labelledby="compose-add-field-title">
        <h2 id="compose-add-field-title">Reusable fields</h2>
        <p className="field-hint">Create a field once, then insert it wherever it belongs in your document.</p>
        <div className="compose-row">
          <FormField label="Field name"><Input value={newFieldName} onChange={(event) => setNewFieldName(event.target.value)} placeholder="For example, site location" /></FormField>
          <FormField label="Field type"><Select value={newFieldType} onChange={(event) => setNewFieldType(event.target.value as typeof newFieldType)}><option value="text">Short text</option><option value="textarea">Long text</option><option value="date">Date</option><option value="number">Number</option><option value="select">Dropdown</option></Select></FormField>
        </div>
        {newFieldType === "select" && <FormField label="Dropdown choices" hint="Enter one choice per line."><Textarea value={fieldOptions} onChange={(event) => setFieldOptions(event.target.value)} rows={3} /></FormField>}
        <Checkbox label="Require this field before saving the final document" checked={fieldRequired} onCheckedChange={setFieldRequired} />
        <Button type="button" variant="secondary" disabled={!newFieldName.trim() || (newFieldType === "select" && !fieldOptions.trim())} onClick={() => {
          const label = newFieldName.trim();
          if (!label) return;
          const prefix = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "field";
          const used = new Set(introspection.customFields.map((field) => field.key));
          let key = prefix;
          let suffix = 2;
          while (used.has(key)) { key = `${prefix}_${suffix}`; suffix += 1; }
          const options = fieldOptions.split("\n").map((option) => option.trim()).filter(Boolean);
          patch({ addedFields: [...form.addedFields, { key, label, type: newFieldType, required: fieldRequired, ...(newFieldType === "select" ? { options } : {}) }], customValues: { ...form.customValues, [key]: "" } });
          setNewFieldName("");
          setFieldOptions("");
          setFieldRequired(false);
        }}>Create field</Button>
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
                <div key={field.key}>
                <FormField label={field.label} required={field.required}>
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
                {form.addedFields.some((entry) => entry.key === field.key) && <Button type="button" variant="ghost" size="sm" onClick={() => setFieldToRemove({ key: field.key, label: field.label })}>Remove {field.label} field</Button>}
                </div>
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
          {rosterTables.map((table) => table.type === "roster_table" && <div key={table.id} className="space-y-2">
            <p className="field-label">{table.title || "Employee table"} columns</p>
            <Checkbox label="Start this employee table on a new page" checked={startsNewPage(table.id)} onCheckedChange={(checked) => setStartsNewPage(table.id, checked)} />
            {table.columns.map((column) => {
              const checked = form.rosterColumns[table.id]?.[column.id] ?? (column.visible !== false);
              const visibleCount = table.columns.filter((item) => form.rosterColumns[table.id]?.[item.id] ?? (item.visible !== false)).length;
              return <Checkbox key={column.id} label={column.label} checked={checked} disabled={checked && visibleCount <= 1} onCheckedChange={(next) => patch({ rosterColumns: { ...form.rosterColumns, [table.id]: { ...form.rosterColumns[table.id], [column.id]: next } } })} />;
            })}
            {form.addedRosters.some((item) => item.id === table.id) && <FormField label="Add employee column"><Select value="" onChange={(event) => {
              const choices = [
                { key: "department" as const, label: "Department" },
                { key: "joining_date" as const, label: "Joining date" },
                { key: "nationality" as const, label: "Nationality" },
                { key: "company_code" as const, label: "Company code" },
              ];
              const choice = choices.find((item) => item.key === event.target.value);
              if (!choice) return;
              const columns = [...table.columns, { id: `column_${crypto.randomUUID()}`, key: choice.key, label: choice.label, widthPct: 100, align: "left" as const }];
              patch({ addedRosters: form.addedRosters.map((item) => item.id === table.id ? { ...item, columns: columns.map((column) => ({ ...column, widthPct: 100 / columns.length })) } : item) });
            }}><option value="">Choose a column</option>{[
              { key: "department", label: "Department" }, { key: "joining_date", label: "Joining date" },
              { key: "nationality", label: "Nationality" }, { key: "company_code", label: "Company code" },
            ].filter((choice) => !table.columns.some((column) => column.key === choice.key)).map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}</Select></FormField>}
          </div>)}
          <FormField label="Search workers">
            <Input value={workerSearch} onChange={(event) => setWorkerSearch(event.target.value)} />
          </FormField>
          <p className="field-hint">{form.workerIds.length} selected</p>
          {props.employees.isError && (
            <InlineAlert tone="error">
              Unable to load employees for the roster table.
            </InlineAlert>
          )}
          <div className="compose-row" role="group" aria-label="Roster workers">
            {(props.employees.data ?? []).filter((emp) =>
              `${emp.name} ${emp.role ?? ""}`.toLocaleLowerCase().includes(workerSearch.trim().toLocaleLowerCase()),
            ).map((emp) => {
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

      <section className="compose-section" aria-labelledby="compose-add-table-title">
        <h2 id="compose-add-table-title">Tables</h2>
        <Button type="button" variant="secondary" onClick={() => {
          const id = `table_${crypto.randomUUID()}`;
          patch({ addedOrder: [...additionOrder, id], addedTables: [...form.addedTables, {
            id, type: "custom_table", title: "Table", fillMode: "per_document",
            columns: [
              { id: "column_1", label: "Item", widthPct: 50, align: "left" },
              { id: "column_2", label: "Details", widthPct: 50, align: "left" },
            ],
            rows: [], density: "standard", gridStyle: "bordered", headerStyle: "subtle",
          }] });
        }}>Add table</Button>
        {props.employeesEnabled && <Button type="button" variant="secondary" disabled={rosterTables.length > 0} onClick={() => {
          const id = `roster_${crypto.randomUUID()}`;
          patch({ addedOrder: [...additionOrder, id], addedRosters: [...form.addedRosters, {
            id, type: "roster_table", dataSource: "workers", title: "Employees",
            columns: [
              { id: "number", key: "row_number", label: "No.", widthPct: 15, align: "center" },
              { id: "name", key: "name", label: "Employee name", widthPct: 45, align: "left" },
              { id: "role", key: "designation", label: "Designation", widthPct: 40, align: "left" },
            ], density: "standard", gridStyle: "bordered", headerStyle: "subtle",
          }] });
        }}>Add employee table</Button>}
      </section>
      {editableTables.length > 0 && (
        <section
          className="compose-section"
          aria-labelledby="compose-tables-title"
        >
          <h2 id="compose-tables-title">Table options</h2>
          {editableTables.map((table) => {
            const newTable = form.addedTables.find((entry) => entry.id === table.id);
            const added = newTable ?? form.tableOverrides[table.id];
            const rows: CustomTableRow[] = table.fillMode === "per_document" ? (form.customTables[table.id] ?? table.rows) : table.rows;
            const setRows = (nextRows: CustomTableRow[]) =>
              table.fillMode === "per_document"
                ? patch({ customTables: { ...form.customTables, [table.id]: nextRows } })
                : updateTable({ ...table, rows: nextRows });
            return (
              <div key={table.id} className="space-y-2">
                <Checkbox label={`Start ${table.title?.trim() || "table"} on a new page`} checked={startsNewPage(table.id)} onCheckedChange={(checked) => setStartsNewPage(table.id, checked)} />
                {!added && <Button type="button" variant="secondary" onClick={() => updateTable(structuredClone(table))}>Edit table columns</Button>}
                {added && <>
                  <FormField label="Table name">
                    <Input value={added.title ?? ""} onChange={(event) => updateTable({ ...added, title: event.target.value })} />
                  </FormField>
                  {added.columns.map((column, index) => (
                    <div key={column.id} className="compose-row items-end">
                      <FormField label={`Column ${index + 1} name`}>
                        <Input value={column.label} onChange={(event) => updateTable({ ...added, columns: added.columns.map((item) => item.id === column.id ? { ...item, label: event.target.value } : item) })} />
                      </FormField>
                      <Button type="button" variant="ghost" disabled={added.columns.length === 1} onClick={() => setRemoveColumn({ tableId: added.id, columnId: column.id, label: column.label })}>Remove column {index + 1}</Button>
                    </div>
                  ))}
                  <Button type="button" variant="secondary" disabled={added.columns.length >= 10} onClick={() => {
                    const columns = [...added.columns, { id: `column_${crypto.randomUUID()}`, label: "New column", widthPct: 100, align: "left" as const }];
                    updateTable({ ...added, columns: columns.map((item) => ({ ...item, widthPct: 100 / columns.length })) });
                  }}>Add column</Button>
                  {newTable && <Button type="button" variant="secondary" onClick={() => setRemoveTable(added.id)}>Remove table</Button>}
                </>}
                <p className="field-label">
                  {table.title?.trim() || "Table rows"}
                </p>
                {rows.map((r, rIdx) => (
                  <div key={r.id} className="compose-table-actions" data-testid={`fillable-table-${table.id}-row-${rIdx}`}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={rIdx === 0}
                      onClick={() => {
                        const next = [...rows];
                        [next[rIdx - 1], next[rIdx]] = [next[rIdx]!, next[rIdx - 1]!];
                        setRows(next);
                      }}
                    >
                      Move row {rIdx + 1} up
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={rIdx === rows.length - 1}
                      onClick={() => {
                        const next = [...rows];
                        [next[rIdx], next[rIdx + 1]] = [next[rIdx + 1]!, next[rIdx]!];
                        setRows(next);
                      }}
                    >
                      Move row {rIdx + 1} down
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setRemoveRow({ tableId: table.id, rowId: r.id, rowNumber: rIdx + 1 })}
                    >
                      Remove row {rIdx + 1}
                    </Button>
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      )}

      {removeColumn && <ConfirmDialog
        open
        title="Remove column?"
        description={`Remove ${removeColumn.label || "this column"} and its cells from this document?`}
        confirmLabel="Remove column"
        onOpenChange={(open) => { if (!open) setRemoveColumn(null); }}
        onConfirm={() => {
          const table = form.addedTables.find((entry) => entry.id === removeColumn.tableId) ?? form.tableOverrides[removeColumn.tableId];
          if (!table || table.columns.length <= 1) return;
          const columns = table.columns.filter((item) => item.id !== removeColumn.columnId);
          const rows = (table.fillMode === "per_document" ? (form.customTables[table.id] ?? table.rows) : table.rows).map((row) => {
            const cells = { ...row.cells };
            delete cells[removeColumn.columnId];
            return { ...row, cells };
          });
          const updated = { ...table, columns: columns.map((item) => ({ ...item, widthPct: 100 / columns.length })), ...(table.fillMode === "per_document" ? {} : { rows }) };
          patch({
            ...(form.addedTables.some((entry) => entry.id === table.id)
              ? { addedTables: form.addedTables.map((entry) => entry.id === table.id ? updated : entry) }
              : { tableOverrides: { ...form.tableOverrides, [table.id]: updated } }),
            ...(table.fillMode === "per_document" ? { customTables: { ...form.customTables, [table.id]: rows } } : {}),
          });
          setRemoveColumn(null);
        }}
      />}
      {fieldToRemove && <ConfirmDialog open title={`Remove ${fieldToRemove.label}?`} description="The field and its value will be removed. Replace or remove any references to it in the document wording." confirmLabel="Remove field" onOpenChange={(open) => { if (!open) setFieldToRemove(null); }} onConfirm={() => {
        const { [fieldToRemove.key]: _removed, ...remaining } = form.customValues;
        void _removed;
        patch({ addedFields: form.addedFields.filter((field) => field.key !== fieldToRemove.key), customValues: remaining });
        setFieldToRemove(null);
      }} />}
      {removeTable && <ConfirmDialog open title="Remove table?" description="The table and its rows will be removed from this document." confirmLabel="Remove table" onOpenChange={(open) => { if (!open) setRemoveTable(null); }} onConfirm={() => {
        const { [removeTable]: _removed, ...remaining } = form.customTables;
        void _removed;
        patch({ addedTables: form.addedTables.filter((entry) => entry.id !== removeTable), addedOrder: form.addedOrder.filter((id) => id !== removeTable), customTables: remaining, pageBreaks: form.pageBreaks.filter((id) => id !== removeTable) });
        setRemoveTable(null);
      }} />}
      {removeSection && <ConfirmDialog open title="Remove text section?" description="The section and its wording will be removed from this document." confirmLabel="Remove section" onOpenChange={(open) => { if (!open) setRemoveSection(null); }} onConfirm={() => {
        patch({ addedSections: form.addedSections.filter((section) => section.id !== removeSection), addedOrder: form.addedOrder.filter((id) => id !== removeSection), pageBreaks: form.pageBreaks.filter((id) => id !== removeSection) });
        setRemoveSection(null);
      }} />}
      {removeRoster && <ConfirmDialog open title="Remove employee table?" description="The employee table will be removed from this document." confirmLabel="Remove employee table" onOpenChange={(open) => { if (!open) setRemoveRoster(null); }} onConfirm={() => {
        const { [removeRoster]: _removed, ...remaining } = form.rosterColumns;
        void _removed;
        patch({ addedRosters: form.addedRosters.filter((table) => table.id !== removeRoster), addedOrder: form.addedOrder.filter((id) => id !== removeRoster), rosterColumns: remaining, pageBreaks: form.pageBreaks.filter((id) => id !== removeRoster), workerIds: [] });
        setRemoveRoster(null);
      }} />}
      {removeDecoration && <ConfirmDialog open title="Remove item?" description="The item will be removed from this document." confirmLabel="Remove item" onOpenChange={(open) => { if (!open) setRemoveDecoration(null); }} onConfirm={() => {
        patch({ addedDecorations: form.addedDecorations.filter((item) => item.id !== removeDecoration), addedOrder: form.addedOrder.filter((id) => id !== removeDecoration), pageBreaks: form.pageBreaks.filter((id) => id !== removeDecoration) });
        setRemoveDecoration(null);
      }} />}
      {removeRow && <ConfirmDialog open title={`Remove row ${removeRow.rowNumber}?`} description="The row will be removed from this document." confirmLabel="Remove row" onOpenChange={(open) => { if (!open) setRemoveRow(null); }} onConfirm={() => {
        const table = editableTables.find((item) => item.id === removeRow.tableId);
        if (!table) return;
        const rows = table.fillMode === "per_document" ? (form.customTables[table.id] ?? table.rows) : table.rows;
        const remaining = rows.filter((row) => row.id !== removeRow.rowId);
        if (table.fillMode === "per_document") patch({ customTables: { ...form.customTables, [table.id]: remaining } });
        else updateTable({ ...table, rows: remaining });
        setRemoveRow(null);
      }} />}
    </div>
  );
}
