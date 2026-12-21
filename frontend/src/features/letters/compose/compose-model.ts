import type { Organization } from "../../../api/contracts";
import type { LetterPayload, LetterRow } from "../../../api/letters";
import { documentDraft, type DocumentDraft } from "../../../domain/document";
import { exponentForCurrency, toMinor, decimalMoney } from "../../../domain/money";
import { calendarToday, newDocument } from "../../documents/public";
import { LAYOUT_SNAPSHOT_KEY } from "../../documents/public";
import {
  ALL_LETTER_STARTERS,
  letterStarterById,
  letterStarterFor,
  type LetterStarter,
} from "../../documents/public";
import { LETTER_TYPES, letterTypeLabel } from "../../documents/public";
import {
  LETTER_VARIABLES,
  resolveLetterVariables,
  type LetterValues,
} from "../../documents/public";
import {
  defaultIdFor,
  isDesignAllowed,
  orgDefaultLayout,
  type TemplateCapabilityContext,
  type TemplateItem,
  type TemplateLibrary,
} from "../../documents/public";
import type { CustomFieldDef, CustomTableBlock, CustomTableRow, DividerBlock, ImageBlock, PageConfig, RosterTableBlock, TemplateLayoutSchema } from "../../documents/public";
import type { TemplateRuntimeData } from "../../documents/public";
import { introspectTemplateInputs } from "../../documents/public";
import { templateLayoutSchemaValidator } from "../../documents/public";
import { resolveVariables } from "../../documents/public";
import type { Employee } from "../../employees/public";
import { workersToRosterData } from "../template-bridge";
import {
  applyLetterOverrides,
  bodyBlockOf,
  salutationBlockOf,
  titleBlockOf,
} from "./apply-overrides";

export type RecipientKind = "employee" | "customer" | "other";

/** Everything a person types on the composer. Amounts are minor units (`MoneyInput`); dates are `YYYY-MM-DD`. */
export interface ComposeForm {
  /** `t:<template id>` (one of the organization's own) or `s:<starter id>` (built in). */
  templateKey: string;
  recipientKind: RecipientKind;
  employeeId: string;
  clientId: string;
  recipientName: string;
  designation: string;
  department: string;
  /** Never saved: it is read again from the employee record. */
  documentId: string;
  joiningDate: string;
  exitDate: string;
  recipientAddress: string;
  letterDate: string;
  subject: string;
  reference: string;
  signatoryName: string;
  signatoryTitle: string;
  currency: string;
  offerRole: string;
  offerSalaryMinor: number | null;
  offerStartDate: string;
  promotionNewRole: string;
  promotionNewSalaryMinor: number | null;
  salaryNewAmountMinor: number | null;
  salaryEffectiveDate: string;
  custom: [string, string, string];
  customValues: Record<string, string>;
  customTables: Record<string, CustomTableRow[]>;
  projectName: string;
  projectSite: string;
  clientPoBox: string;
  clientAttn: string;
  workerIds: number[];
  salutationHtml: string;
  bodyHtml: string;
  additionalWording: Record<string, string>;
  textOverrides: Record<string, string>;
  calloutOverrides: Record<string, { title: string; contentHtml: string }>;
  addedTables: CustomTableBlock[];
  addedRosters: RosterTableBlock[];
  addedDecorations: (ImageBlock | DividerBlock)[];
  addedSections: { id: string; html: string }[];
  addedOrder: string[];
  addedBefore: Record<string, string>;
  rowOrder: string[];
  hiddenRows: string[];
  tableOverrides: Record<string, CustomTableBlock>;
  rosterColumns: Record<string, Record<string, boolean>>;
  addedFields: CustomFieldDef[];
  pageSettings: Partial<Pick<PageConfig, "size" | "paperSize" | "orientation" | "pageNumbers" | "marginsMm">>;
  pageBreaks: string[];
  pageBreakOverrides: Record<string, boolean>;
}

/** A template the composer can write on, own or built in, with everything the PDF and the saved record need. */
export interface ResolvedTemplate {
  key: string;
  id: string;
  name: string;
  own: boolean;
  /** The letter type: the template's category, or the starter's type. `null` for an own template with none. */
  type: string | null;
  /** The saved version of an own template; built-in starters have none. */
  version: number | null;
  pdfLayout: string | null;
  schema: TemplateLayoutSchema;
}

export const BLANK_STARTER_KEY = `s:${letterStarterFor("other")!.id}`;

const ownKey = (id: string) => `t:${id}`;
const starterKey = (id: string) => `s:${id}`;

export function ownLetterTemplates(library: TemplateLibrary): TemplateItem[] {
  return library.items.filter((item) => item.kind === "letter");
}

/** The template a key names, or `null` when it is gone (deleted since). */
export function resolveTemplate(
  key: string,
  library: TemplateLibrary,
  versions: ReadonlyMap<string, number> = new Map(),
): ResolvedTemplate | null {
  if (key.startsWith("t:")) {
    const item = ownLetterTemplates(library).find((i) => i.id === key.slice(2));
    if (!item) return null;
    return {
      key,
      id: item.id,
      name: item.name,
      own: true,
      type: item.category ?? null,
      version: versions.get(item.id) ?? null,
      pdfLayout: item.pdfLayout ?? null,
      schema: structuredClone(item.layoutSchemaV2),
    };
  }
  const starter = key.startsWith("s:") ? letterStarterById(key.slice(2)) : undefined;
  if (!starter) return null;
  return fromStarter(starter);
}

function fromStarter(starter: LetterStarter): ResolvedTemplate {
  return {
    key: starterKey(starter.id),
    id: starter.id,
    name: starter.name,
    own: false,
    type: starter.type,
    version: null,
    pdfLayout: null,
    schema: starter.build(),
  };
}

/**
 * A `template` query value: an own template id, a starter id, or a bare letter type (`offer`), which means the
 * organization's default template of that type, else the built-in starter of the type.
 */
export function templateKeyFromToken(
  token: string | null | undefined,
  library: TemplateLibrary,
): string | null {
  if (!token) return null;
  if (ownLetterTemplates(library).some((i) => i.id === token)) return ownKey(token);
  if (letterStarterById(token)) return starterKey(token);
  const type = LETTER_TYPES.find((t) => t.id === token);
  if (!type) return null;
  const id = defaultIdFor(library, "letter", type.id);
  if (id && ownLetterTemplates(library).some((i) => i.id === id)) return ownKey(id);
  return starterKey(letterStarterFor(type.id)!.id);
}

/** What a new letter starts from: the organization's default letter template, else the blank letter. */
export function defaultTemplateKey(library: TemplateLibrary): string {
  const id = defaultIdFor(library, "letter", null);
  return id && ownLetterTemplates(library).some((i) => i.id === id)
    ? ownKey(id)
    : BLANK_STARTER_KEY;
}

export interface TemplateChoice {
  label: string;
  options: { value: string; label: string }[];
}

/** The Template select: the organization's own letter templates grouped by letter type, then every built-in starter. */
export function templateChoices(
  library: TemplateLibrary,
  capabilityContext?: TemplateCapabilityContext,
): TemplateChoice[] {
  const own = ownLetterTemplates(library);
  const groups: TemplateChoice[] = [];
  const typed = [
    ...LETTER_TYPES.map((t) => t.id as string),
    ...own
      .map((i) => i.category)
      .filter((c): c is string => !!c && !LETTER_TYPES.some((t) => t.id === c)),
  ];
  for (const type of [...new Set(typed)]) {
    const items = own.filter((i) => i.category === type);
    if (!items.length) continue;
    const defaultId = defaultIdFor(library, "letter", type);
    groups.push({
      label: letterTypeLabel(type),
      options: items.map((i) => ({
        value: ownKey(i.id),
        label: i.id === defaultId ? `${i.name} (default)` : i.name,
      })),
    });
  }
  const loose = own.filter((i) => !i.category);
  if (loose.length) {
    const defaultId = defaultIdFor(library, "letter", null);
    groups.push({
      label: "Other letters",
      options: loose.map((i) => ({
        value: ownKey(i.id),
        label: i.id === defaultId ? `${i.name} (default)` : i.name,
      })),
    });
  }
  groups.push({
    label: "Built-in starters",
    options: ALL_LETTER_STARTERS.filter((s) =>
      isDesignAllowed(s, capabilityContext),
    ).map((s) => ({ value: starterKey(s.id), label: s.name })),
  });
  return groups;
}

/** The wording a template brings: its title, salutation and body. */
export function templateTexts(schema: TemplateLayoutSchema): {
  subject: string;
  salutationHtml: string;
  bodyHtml: string;
} {
  const title = titleBlockOf(schema)?.title ?? "";
  return {
    // A title that reads the subject itself would print itself; it starts empty instead.
    subject: /\{\{\s*letter\.subject\s*\}\}/.test(title) ? "" : title,
    salutationHtml: salutationBlockOf(schema)?.contentHtml ?? "",
    bodyHtml: bodyBlockOf(schema)?.contentHtml ?? "",
  };
}

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The letter variables of this form, with the organization's own details. */
export function toLetterValues(form: ComposeForm, org: Organization): LetterValues {
  const record = org as unknown as Record<string, unknown>;
  const currency = form.currency || str(record.currency);
  const major = (minor: number | null) =>
    minor === null ? undefined : Number(decimalMoney(minor, exponentForCurrency(currency)));
  return {
    employeeName: form.recipientName,
    designation: form.designation,
    department: form.department,
    documentId: form.documentId,
    joiningDate: form.joiningDate,
    exitDate: form.exitDate,
    letterDate: form.letterDate,
    subject: form.subject,
    signatoryName: form.signatoryName,
    signatoryTitle: form.signatoryTitle,
    reference: form.reference,
    orgName: str(record.name),
    orgAddress: str(record.address),
    orgEmail: str(record.email),
    orgPhone: str(record.phone),
    orgTaxId: str(record.tax_id),
    currency,
    offerRole: form.offerRole,
    offerSalary: major(form.offerSalaryMinor),
    offerStartDate: form.offerStartDate,
    promotionNewRole: form.promotionNewRole,
    promotionNewSalary: major(form.promotionNewSalaryMinor),
    salaryNewAmount: major(form.salaryNewAmountMinor),
    salaryEffectiveDate: form.salaryEffectiveDate,
    custom: form.custom,
  };
}

/** The design as it prints for this letter: the template with this letter's wording. */
export function effectiveSchema(
  template: ResolvedTemplate,
  form: ComposeForm,
): TemplateLayoutSchema {
  const schema = applyLetterOverrides(template.schema, {
    salutationHtml: form.salutationHtml,
    bodyHtml: form.bodyHtml,
    subject: form.subject,
    reference: form.reference,
  });
  const orderedIds = [...new Set([...form.rowOrder.filter((id) => template.schema.rows.some((row) => row.id === id)), ...template.schema.rows.map((row) => row.id)])];
  const orderedRows = orderedIds.flatMap((id) => schema.rows.filter((row) => row.id === id));
  let rowIndex = 0;
  schema.rows = schema.rows.map((row) => orderedIds.includes(row.id) ? orderedRows[rowIndex++]! : row);
  for (const row of schema.rows) if (form.hiddenRows.includes(row.id)) row.visible = false;
  schema.customFields = [...(schema.customFields ?? []), ...form.addedFields];
  schema.pageConfig = { ...schema.pageConfig, ...form.pageSettings };
  for (const row of schema.rows) {
    for (const column of row.columns) {
      const block = column.block;
      if (block.type === "custom_table" && form.tableOverrides[block.id]) {
        column.block = structuredClone(form.tableOverrides[block.id]!);
        continue;
      }
      if (block.type === "roster_table" && form.rosterColumns[block.id]) {
        const selection = form.rosterColumns[block.id]!;
        block.columns = block.columns.map((item) => ({ ...item, visible: selection[item.id] ?? item.visible }));
      }
      if (block.type === "text" && Object.hasOwn(form.textOverrides, block.id)) block.text = form.textOverrides[block.id]!;
      if (block.type === "callout_box" && form.calloutOverrides[block.id]) {
        const content = form.calloutOverrides[block.id]!;
        block.title = content.title;
        block.contentHtml = content.contentHtml;
      }
      if (block.type === "rich_text_section" && Object.hasOwn(form.additionalWording, block.id)) {
        block.contentHtml = form.additionalWording[block.id]!;
      }
    }
  }
  const pageBreak = (id: string) => ({ id: `break_row_${id}`, visible: true, columns: [{ id: `break_col_${id}`, widthPct: 100, block: { type: "page_break" as const, id: `break_${id}` } }] });
  schema.rows = schema.rows.flatMap((row) => {
    const explicit = row.columns.find((column) => Object.hasOwn(form.pageBreakOverrides, column.block.id));
    if (explicit) row.pageBreakBefore = form.pageBreakOverrides[explicit.block.id];
    const target = row.columns.find((column) => form.pageBreaks.includes(column.block.id) && !Object.hasOwn(form.pageBreakOverrides, column.block.id));
    return target ? [pageBreak(target.block.id), row] : [row];
  });
  const blocks = [
    ...form.addedTables.map((block) => ({ id: block.id, block: structuredClone(block) })),
    ...form.addedRosters.map((block) => ({ id: block.id, block: { ...structuredClone(block), columns: block.columns.map((column) => ({ ...column, visible: form.rosterColumns[block.id]?.[column.id] ?? column.visible })) } })),
    ...form.addedDecorations.map((block) => ({ id: block.id, block: structuredClone(block) })),
    ...form.addedSections.map((section) => ({ id: section.id, block: { type: "rich_text_section" as const, id: section.id, contentHtml: section.html } })),
  ];
  const order = [...form.addedOrder, ...blocks.map((item) => item.id).filter((id) => !form.addedOrder.includes(id))];
  for (const id of order) {
    const item = blocks.find((entry) => entry.id === id);
    if (!item) continue;
    const rows = [
      ...(form.pageBreaks.includes(id) ? [pageBreak(id)] : []),
      { id: `row_${id}`, visible: true, columns: [{ id: `col_${id}`, widthPct: 100, block: item.block }] },
    ];
    const target = form.addedBefore[id];
    const before = target ? schema.rows.findIndex((row) => row.id === target && row.visible !== false) : -1;
    const signature = schema.rows.findIndex((row) => row.columns.some((column) => column.block.type === "signature_matrix"));
    schema.rows.splice(before >= 0 ? before : signature >= 0 ? signature : schema.rows.length, 0, ...rows);
  }
  return schema;
}

const VARIABLE = /\{\{\s*([\w.]+)\s*\}\}/g;

/** Letter variables the printed design uses that have no value yet: "Fields not filled in". */
export function unfilledFields(
  schema: TemplateLayoutSchema,
  values: LetterValues,
  customValues: Readonly<Record<string, string>> = {},
): { key: string; label: string }[] {
  const map: Record<string, string> = { ...resolveLetterVariables(values) };
  for (const field of schema.customFields ?? []) {
    map[`custom.${field.key}`] = (customValues[field.key] ?? "").trim();
  }
  for (const [slug, val] of Object.entries(customValues)) {
    const k = `custom.${slug}`;
    if (!Object.prototype.hasOwnProperty.call(map, k)) map[k] = val.trim();
  }
  const introspected = introspectTemplateInputs(schema);
  for (const field of introspected.customFields) {
    const k = `custom.${field.key}`;
    if (!Object.prototype.hasOwnProperty.call(map, k)) map[k] = "";
  }
  const found: { key: string; label: string }[] = [];
  for (const match of JSON.stringify(schema).matchAll(VARIABLE)) {
    const key = match[1]!;
    if (!Object.prototype.hasOwnProperty.call(map, key)) continue;
    if (map[key]!.trim() !== "" || found.some((f) => f.key === key)) continue;
    const labelKey = key.replace(/^company\./, "org.");
    const declared = introspected.customFields.find(
      (f) => `custom.${f.key}` === key,
    );
    found.push({
      key,
      label:
        declared?.label ??
        LETTER_VARIABLES.find((v) => v.key === labelKey)?.label ??
        key,
    });
  }
  return found;
}

/** Which groups of extra fields the form shows: the letter type's own, and any a design reads whatever its type. */
export interface FieldGroups {
  offer: boolean;
  promotion: boolean;
  /** The new annual amount of a salary revision. */
  salaryAmount: boolean;
  /** The date a promotion or a salary change takes effect. */
  effectiveDate: boolean;
  custom: boolean;
  exitDate: boolean;
}

export function fieldGroups(type: string | null, schema: TemplateLayoutSchema): FieldGroups {
  const text = JSON.stringify(schema);
  const uses = (prefix: string) =>
    new RegExp(`\\{\\{\\s*${prefix.replace(".", "\\.")}`).test(text);
  return {
    offer: type === "offer" || uses("offer."),
    promotion: type === "promotion" || uses("promotion."),
    salaryAmount: type === "salary_revision" || uses("salary.new_amount"),
    effectiveDate:
      type === "promotion" ||
      type === "salary_revision" ||
      uses("salary.effective_date"),
    custom: type === "undertaking" || uses("custom."),
    exitDate:
      type === "experience" ||
      type === "relieving" ||
      type === "termination" ||
      uses("employee.exit_date"),
  };
}

/** The labels of the three free fields: the undertaking names them; any other letter uses them as plain extra fields. */
export function customLabels(type: string | null): [string, string, string] {
  return type === "undertaking"
    ? ["Client", "Project", "Site"]
    : ["Custom field 1", "Custom field 2", "Custom field 3"];
}

function initialCustomValues(
  schema: TemplateLayoutSchema,
  prev: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const { customFields } = introspectTemplateInputs(schema);
  const out: Record<string, string> = {};
  for (const field of customFields) {
    out[field.key] = prev[field.key] ?? field.defaultValue ?? "";
  }
  return out;
}

function initialCustomTables(
  schema: TemplateLayoutSchema,
  prev: Readonly<Record<string, CustomTableRow[]>> = {},
): Record<string, CustomTableRow[]> {
  const { fillableTables } = introspectTemplateInputs(schema);
  const out: Record<string, CustomTableRow[]> = {};
  for (const table of fillableTables) {
    out[table.id] = prev[table.id]
      ? structuredClone(prev[table.id]!)
      : structuredClone(table.rows);
  }
  return out;
}

function defaultRosterColumns(schema: TemplateLayoutSchema): ComposeForm["rosterColumns"] {
  const selection: ComposeForm["rosterColumns"] = {};
  for (const row of schema.rows) for (const column of row.columns) {
    const block = column.block;
    if (block.type !== "roster_table") continue;
    const sensitive = block.columns.filter((item) => item.key === "document_id" || item.key === "eid_expiry");
    if (sensitive.length) selection[block.id] = Object.fromEntries(sensitive.map((item) => [item.id, false]));
  }
  return selection;
}

export function emptyForm(
  templateKey: string,
  template: ResolvedTemplate,
  org: Organization,
  today: string = calendarToday(),
): ComposeForm {
  const texts = templateTexts(template.schema);
  return {
    templateKey,
    recipientKind: template.type === "other" ? (introspectTemplateInputs(template.schema).needsClient ? "customer" : "other") : "employee",
    employeeId: "",
    clientId: "",
    recipientName: "",
    designation: "",
    department: "",
    documentId: "",
    joiningDate: "",
    exitDate: "",
    recipientAddress: "",
    letterDate: today,
    subject: template.key === BLANK_STARTER_KEY ? "" : texts.subject,
    reference: "",
    signatoryName: "",
    signatoryTitle: "",
    currency: str((org as unknown as Record<string, unknown>).currency),
    offerRole: "",
    offerSalaryMinor: null,
    offerStartDate: "",
    promotionNewRole: "",
    promotionNewSalaryMinor: null,
    salaryNewAmountMinor: null,
    salaryEffectiveDate: "",
    custom: ["", "", ""],
    customValues: initialCustomValues(template.schema),
    customTables: initialCustomTables(template.schema),
    projectName: "",
    projectSite: "",
    clientPoBox: "",
    clientAttn: "",
    workerIds: [],
    salutationHtml: template.key === BLANK_STARTER_KEY ? "" : texts.salutationHtml,
    bodyHtml: texts.bodyHtml,
    additionalWording: {},
    textOverrides: {},
    calloutOverrides: {},
    addedTables: [],
    addedRosters: [],
    addedDecorations: [],
    addedSections: [],
    addedOrder: [],
    addedBefore: {},
    rowOrder: [],
    hiddenRows: [],
    tableOverrides: {},
    rosterColumns: defaultRosterColumns(template.schema),
    addedFields: [],
    pageSettings: {},
    pageBreaks: [],
    pageBreakOverrides: {},
  };
}

/** True when the person changed the wording the template brought (so switching template must ask first). */
export function wordingEdited(form: ComposeForm, template: ResolvedTemplate): boolean {
  const texts = templateTexts(template.schema);
  return (
    form.bodyHtml !== texts.bodyHtml ||
    form.salutationHtml !== (template.key === BLANK_STARTER_KEY ? "" : texts.salutationHtml) ||
    form.subject !== (template.key === BLANK_STARTER_KEY ? "" : texts.subject) ||
    Object.keys(form.additionalWording).length > 0 || Object.keys(form.textOverrides).length > 0 || Object.keys(form.calloutOverrides).length > 0 || form.addedTables.length > 0 || form.addedRosters.length > 0 || form.addedDecorations.length > 0 || form.addedSections.length > 0 || form.rowOrder.length > 0 || form.hiddenRows.length > 0 || Object.keys(form.tableOverrides).length > 0 || JSON.stringify(form.rosterColumns) !== JSON.stringify(defaultRosterColumns(template.schema)) || form.addedFields.length > 0 || Object.keys(form.pageSettings).length > 0 || form.pageBreaks.length > 0 || Object.keys(form.pageBreakOverrides).length > 0
  );
}

/** A form whose template changed: new template wording, the recipient and letter fields kept. */
export function withTemplate(
  form: ComposeForm,
  templateKey: string,
  template: ResolvedTemplate,
): ComposeForm {
  const texts = templateTexts(template.schema);
  return {
    ...form,
    templateKey,
    ...texts,
    ...(template.key === BLANK_STARTER_KEY ? { salutationHtml: "", subject: "" } : {}),
    additionalWording: {},
    textOverrides: {},
    calloutOverrides: {},
    addedTables: [],
    addedRosters: [],
    addedDecorations: [],
    addedSections: [],
    addedOrder: [],
    addedBefore: {},
    rowOrder: [],
    hiddenRows: [],
    tableOverrides: {},
    rosterColumns: defaultRosterColumns(template.schema),
    addedFields: [],
    pageSettings: {},
    pageBreaks: [],
    pageBreakOverrides: {},
    customValues: initialCustomValues(template.schema, form.customValues),
    customTables: initialCustomTables(template.schema, form.customTables),
  };
}

/** What the page keeps for a snapshot comparison (the unsaved-changes guard). */
export const formSnapshot = (form: ComposeForm): string => JSON.stringify(form);

interface SavedCompose {
  v: 1;
  values: LetterValues;
  recipient: { kind: RecipientKind; employee_id?: number; client_id?: number; name: string };
  salutation_html: string;
  template_key: string;
  custom_values?: Record<string, string>;
  custom_tables?: Record<string, CustomTableRow[]>;
  project_name?: string;
  project_site?: string;
  client_po_box?: string;
  client_attn?: string;
  worker_ids?: number[];
  additional_wording?: Record<string, string>;
  text_overrides?: Record<string, string>;
  callout_overrides?: ComposeForm["calloutOverrides"];
  added_tables?: CustomTableBlock[];
  added_rosters?: RosterTableBlock[];
  added_decorations?: (ImageBlock | DividerBlock)[];
  added_sections?: ComposeForm["addedSections"];
  added_order?: string[];
  added_before?: Record<string, string>;
  row_order?: string[];
  hidden_rows?: string[];
  table_overrides?: Record<string, CustomTableBlock>;
  roster_columns?: Record<string, Record<string, boolean>>;
  added_fields?: CustomFieldDef[];
  page_settings?: ComposeForm["pageSettings"];
  page_breaks?: string[];
  page_break_overrides?: Record<string, boolean>;
  template_snapshot?: { schema: TemplateLayoutSchema; pdf_layout: string | null; type: string | null };
}

/** The size a body or the metadata may take, the backend's own limits (ARCHITECTURE.md 10.9). */
export const BODY_LIMIT_BYTES = 64 * 1024;
export const META_LIMIT_BYTES = 256 * 1024;
const bytes = (text: string) => new TextEncoder().encode(text).length;

export type PayloadResult =
  | { ok: true; payload: LetterPayload }
  | { ok: false; message: string };

/** The multipart metadata of a composed letter; refuses what the server would, in words. */
export function buildPayload(
  form: ComposeForm,
  template: ResolvedTemplate,
  org: Organization,
): PayloadResult {
  const name = form.recipientName.trim();
  if (!name && form.recipientKind !== "other")
    return { ok: false, message: "Choose or type who the letter is for before saving." };
  const values = toLetterValues(form, org);
  const { documentId: _documentId, ...kept } = values;
  void _documentId;
  const saved: SavedCompose = {
    v: 1,
    values: kept,
    recipient: {
      kind: form.recipientKind,
      ...(form.recipientKind === "employee" && form.employeeId
        ? { employee_id: Number(form.employeeId) }
        : {}),
      ...(form.recipientKind === "customer" && form.clientId
        ? { client_id: Number(form.clientId) }
        : {}),
      name,
    },
    salutation_html: form.salutationHtml,
    template_key: form.templateKey,
    ...(Object.keys(form.additionalWording).length ? { additional_wording: form.additionalWording } : {}),
    ...(Object.keys(form.textOverrides).length ? { text_overrides: form.textOverrides } : {}),
    ...(Object.keys(form.calloutOverrides).length ? { callout_overrides: form.calloutOverrides } : {}),
    ...(form.addedTables.length ? { added_tables: form.addedTables } : {}),
    ...(form.addedRosters.length ? { added_rosters: form.addedRosters } : {}),
    ...(form.addedDecorations.length ? { added_decorations: form.addedDecorations } : {}),
    ...(form.addedSections.length ? { added_sections: form.addedSections } : {}),
    ...(form.addedOrder.length ? { added_order: form.addedOrder } : {}),
    ...(Object.keys(form.addedBefore).length ? { added_before: form.addedBefore } : {}),
    ...(form.rowOrder.length ? { row_order: form.rowOrder } : {}),
    ...(form.hiddenRows.length ? { hidden_rows: form.hiddenRows } : {}),
    ...(Object.keys(form.tableOverrides).length ? { table_overrides: form.tableOverrides } : {}),
    ...(Object.keys(form.rosterColumns).length ? { roster_columns: form.rosterColumns } : {}),
    ...(form.addedFields.length ? { added_fields: form.addedFields } : {}),
    ...(Object.keys(form.pageSettings).length ? { page_settings: form.pageSettings } : {}),
    ...(form.pageBreaks.length ? { page_breaks: form.pageBreaks } : {}),
    ...(Object.keys(form.pageBreakOverrides).length ? { page_break_overrides: form.pageBreakOverrides } : {}),
    template_snapshot: { schema: template.schema, pdf_layout: template.pdfLayout, type: template.type },
    ...(Object.keys(form.customValues).length > 0
      ? { custom_values: form.customValues }
      : {}),
    ...(Object.keys(form.customTables).length > 0
      ? { custom_tables: form.customTables }
      : {}),
    ...(form.projectName.trim() ? { project_name: form.projectName.trim() } : {}),
    ...(form.projectSite.trim() ? { project_site: form.projectSite.trim() } : {}),
    ...(form.clientPoBox.trim() ? { client_po_box: form.clientPoBox.trim() } : {}),
    ...(form.clientAttn.trim() ? { client_attn: form.clientAttn.trim() } : {}),
    ...(form.workerIds.length > 0 ? { worker_ids: form.workerIds } : {}),
  };
  const meta_json = { composer: saved } as unknown as Record<string, unknown>;
  if (bytes(form.bodyHtml) > BODY_LIMIT_BYTES)
    return { ok: false, message: "The letter text is too long to save (the limit is 64 KB). Shorten it." };
  if (bytes(JSON.stringify(meta_json)) > META_LIMIT_BYTES)
    return { ok: false, message: "The letter details are too long to save. Shorten the fields." };
  const map = resolveLetterVariables(values);
  return {
    ok: true,
    payload: {
      ...(form.recipientKind === "employee" && form.employeeId
        ? { employee_id: Number(form.employeeId) }
        : {}),
      ...(form.recipientKind === "customer" && form.clientId
        ? { client_id: Number(form.clientId) }
        : {}),
      candidate_name: name,
      letter_type: template.type || "custom",
      issue_date: form.letterDate,
      subject: resolveVariables(form.subject, map).trim(),
      signatory_name: form.signatoryName.trim(),
      signatory_title: form.signatoryTitle.trim(),
      details: "",
      meta_json,
      body_html: form.bodyHtml,
      template_id: template.id,
      ...(template.version !== null ? { template_version: template.version } : {}),
      template_name: template.name,
    },
  };
}

/** The composer values a saved letter carries, or `null` for a letter that was not composed here. */
export function readSaved(row: LetterRow): SavedCompose | null {
  const raw = (row.meta_json as Record<string, unknown> | undefined)?.composer;
  if (!raw || typeof raw !== "object") return null;
  const saved = raw as Partial<SavedCompose>;
  if (saved.v !== 1 || !saved.values || !saved.recipient) return null;
  return saved as SavedCompose;
}

/** A form from a saved letter: its body, its values, its recipient. The template key is the one it was written on. */
export function formFromSaved(
  row: LetterRow,
  template: ResolvedTemplate,
  templateKey: string,
  org: Organization,
): ComposeForm {
  const base = emptyForm(templateKey, template, org, row.issue_date || undefined);
  const saved = readSaved(row);
  const values = saved?.values ?? {};
  const currency = values.currency || base.currency;
  const exp = exponentForCurrency(currency);
  const minor = (amount: number | undefined) =>
    amount === undefined || !Number.isFinite(amount) ? null : toMinor(amount, exp);
  const recipient = saved?.recipient;
  const custom = values.custom ?? [];
  return {
    ...base,
    recipientKind: recipient?.kind ?? (row.client_id ? "customer" : row.employee_id ? "employee" : "other"),
    employeeId: String(recipient?.employee_id ?? row.employee_id ?? ""),
    clientId: String(recipient?.client_id ?? row.client_id ?? ""),
    recipientName: recipient?.name ?? row.candidate_name,
    designation: values.designation ?? "",
    department: values.department ?? "",
    joiningDate: values.joiningDate ?? "",
    exitDate: values.exitDate ?? "",
    letterDate: row.issue_date || base.letterDate,
    subject: values.subject ?? row.subject,
    reference: values.reference ?? "",
    signatoryName: row.signatory_name,
    signatoryTitle: row.signatory_title,
    currency,
    offerRole: values.offerRole ?? "",
    offerSalaryMinor: minor(values.offerSalary),
    offerStartDate: values.offerStartDate ?? "",
    promotionNewRole: values.promotionNewRole ?? "",
    promotionNewSalaryMinor: minor(values.promotionNewSalary),
    salaryNewAmountMinor: minor(values.salaryNewAmount),
    salaryEffectiveDate: values.salaryEffectiveDate ?? "",
    custom: [custom[0] ?? "", custom[1] ?? "", custom[2] ?? ""],
    customValues: {
      ...initialCustomValues(template.schema, saved?.custom_values),
      ...Object.fromEntries((saved?.added_fields ?? []).map((field) => [field.key, saved?.custom_values?.[field.key] ?? ""])),
    },
    customTables: {
      ...initialCustomTables(template.schema, saved?.custom_tables),
      ...Object.fromEntries((saved?.added_tables ?? []).map((table) => [
        table.id, structuredClone(saved?.custom_tables?.[table.id] ?? table.rows),
      ])),
    },
    projectName: saved?.project_name ?? "",
    projectSite: saved?.project_site ?? "",
    clientPoBox: saved?.client_po_box ?? "",
    clientAttn: saved?.client_attn ?? "",
    workerIds: saved?.worker_ids ?? [],
    additionalWording: saved?.additional_wording ?? {},
    textOverrides: saved?.text_overrides ?? {},
    calloutOverrides: saved?.callout_overrides ?? {},
    addedTables: saved?.added_tables ?? [],
    addedRosters: saved?.added_rosters ?? [],
    addedDecorations: saved?.added_decorations ?? [],
    addedSections: saved?.added_sections ?? [],
    addedOrder: saved?.added_order ?? [],
    addedBefore: saved?.added_before ?? {},
    rowOrder: saved?.row_order ?? [],
    hiddenRows: saved?.hidden_rows ?? [],
    tableOverrides: saved?.table_overrides ?? {},
    rosterColumns: saved?.roster_columns ?? {},
    addedFields: saved?.added_fields ?? [],
    pageSettings: saved?.page_settings ?? {},
    pageBreaks: saved?.page_breaks ?? [],
    pageBreakOverrides: saved?.page_break_overrides ?? {},
    salutationHtml: saved?.salutation_html ?? base.salutationHtml,
    bodyHtml: row.body_html ?? base.bodyHtml,
  };
}

/** The saved letter's template: still there (own or starter), or gone and replaced by the starter of its type. */
export function savedTemplate(
  row: LetterRow,
  library: TemplateLibrary,
  versions: ReadonlyMap<string, number>,
): { key: string; template: ResolvedTemplate; deleted: boolean } {
  const saved = readSaved(row);
  const snapshot = saved?.template_snapshot;
  const parsed = templateLayoutSchemaValidator.safeParse(snapshot?.schema);
  if (snapshot && parsed.success && row.template_id) {
    const key = saved?.template_key || (row.template_id.startsWith("starter-letter-")
      ? starterKey(row.template_id) : ownKey(row.template_id));
    return {
      key,
      template: {
        key,
        id: row.template_id,
        name: row.template_name || "Saved template",
        own: key.startsWith("t:"),
        type: typeof snapshot.type === "string" ? snapshot.type : null,
        version: row.template_version ?? null,
        pdfLayout: typeof snapshot.pdf_layout === "string" ? snapshot.pdf_layout : null,
        schema: parsed.data,
      },
      deleted: false,
    };
  }
  const candidates = [
    saved?.template_key,
    row.template_id
      ? row.template_id.startsWith("starter-letter-")
        ? starterKey(row.template_id)
        : ownKey(row.template_id)
      : undefined,
  ].filter((key): key is string => !!key);
  for (const key of candidates) {
    const template = resolveTemplate(key, library, versions);
    if (template) return { key, template, deleted: false };
  }
  const fallbackKey = starterKey(
    (letterStarterFor(row.letter_type) ?? letterStarterFor("other")!).id,
  );
  return {
    key: fallbackKey,
    template: resolveTemplate(fallbackKey, library, versions)!,
    deleted: row.template_id != null && row.template_id !== "",
  };
}

/** The sample-free draft the PDF pipeline prints: the letter's design in `meta_json`, the recipient as the client. */
export function letterDraft(
  org: Organization,
  form: ComposeForm,
  template: ResolvedTemplate,
  schema: TemplateLayoutSchema,
): DocumentDraft {
  const record = org as unknown as Record<string, unknown>;
  const base = newDocument(
    {
      ...record,
      id: org.id,
      currency: str(record.currency),
      meta_json: (record.meta_json as Record<string, unknown>) ?? {},
    },
    "quote",
    form.letterDate || calendarToday(),
  );
  return documentDraft({
    ...base,
    reference: form.reference.trim(),
    clientName: form.recipientName,
    clientAddress: form.recipientAddress,
    project: form.projectName.trim(),
    subject: form.subject,
    notes: "",
    // The organization's invoice defaults (terms, bank details, due and retention dates) are not part of a letter.
    paymentTerms: "",
    bankDetails: "",
    dueDate: null,
    retentionReleaseDate: null,
    taxPercent: 0,
    retentionPercent: 0,
    items: [],
    pdfLayout:
      template.pdfLayout ??
      (schema.pageConfig.isPreprintedLetterhead ? "letterhead" : null) ??
      orgDefaultLayout(org) ??
      base.pdfLayout,
    metaJson: {
      ...base.metaJson,
      [LAYOUT_SNAPSHOT_KEY]: schema,
      ...(form.projectSite.trim() ? { site_address: form.projectSite.trim() } : {}),
      ...(form.clientPoBox.trim() ? { client_po_box: form.clientPoBox.trim() } : {}),
      ...(form.clientAttn.trim() ? { client_attn: form.clientAttn.trim() } : {}),
      ...(Object.keys(form.customValues).length > 0
        ? { custom_values: form.customValues }
        : {}),
      ...(Object.keys(form.customTables).length > 0
        ? { custom_table_rows: form.customTables }
        : {}),
    },
  });
}

export function composeExtraContext(
  form: ComposeForm,
  org: Organization,
): Record<string, string> {
  const base = resolveLetterVariables(toLetterValues(form, org));
  for (const [slug, value] of Object.entries(form.customValues)) {
    base[`custom.${slug}`] = value;
  }
  if (form.projectName.trim()) base["project.name"] = form.projectName.trim();
  if (form.projectSite.trim()) base["project.site_address"] = form.projectSite.trim();
  if (form.clientPoBox.trim()) base["client.po_box"] = form.clientPoBox.trim();
  if (form.clientAttn.trim()) base["client.attn"] = form.clientAttn.trim();
  return base;
}

export function composeRuntimeData(
  form: ComposeForm,
  employees: readonly Employee[],
  orgName: string,
): TemplateRuntimeData | undefined {
  const selectedWorkers =
    form.workerIds.length > 0
      ? employees.filter((e) => form.workerIds.includes(e.id))
      : [];
  const hasTables = Object.keys(form.customTables).length > 0;
  if (selectedWorkers.length === 0 && !hasTables) return undefined;
  return {
    ...(selectedWorkers.length > 0
      ? { workers: workersToRosterData(orgName, selectedWorkers, undefined) }
      : {}),
    ...(hasTables ? { customTables: form.customTables } : {}),
  };
}
