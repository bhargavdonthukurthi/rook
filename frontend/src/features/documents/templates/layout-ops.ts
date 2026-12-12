import type { CapabilitySpec } from "../../../app/capabilities";
import { DEFAULT_CALLOUT_BG, DEFAULT_CALLOUT_BORDER } from "./page-settings";
import type {
  GridColumn,
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * Pure, immutable edits of the canvas design's row/column structure. Every function returns a new schema and returns
 * the schema it was given, unchanged, when an id or index does not resolve or the edit is not allowed. Nothing here
 * touches React or the network, so the editor and the tests share one definition of "what an edit does".
 */

export const MAX_COLUMNS = 4;
export const MIN_COLUMN_PCT = 5;

const uid = (prefix: string): string => {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${suffix}`;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Scales `widths` so they add up to exactly 100 (one decimal), the remainder landing on the widest column. */
function normalizeWidths(widths: number[]): number[] {
  const total = widths.reduce((a, b) => a + b, 0);
  if (widths.length === 0) return [];
  const scaled = widths.map((w) =>
    round1(Math.max(MIN_COLUMN_PCT, total > 0 ? (w / total) * 100 : 100 / widths.length)),
  );
  const drift = round1(100 - scaled.reduce((a, b) => a + b, 0));
  if (drift !== 0) {
    const widest = scaled.indexOf(Math.max(...scaled));
    scaled[widest] = round1(scaled[widest]! + drift);
  }
  return scaled;
}

function withWidths(columns: GridColumn[], widths: number[]): GridColumn[] {
  return columns.map((c, i) => ({ ...c, widthPct: widths[i]! }));
}

function mapRow(
  schema: TemplateLayoutSchema,
  rowId: string,
  edit: (row: LayoutGridRow) => LayoutGridRow | null,
): TemplateLayoutSchema {
  const at = schema.rows.findIndex((r) => r.id === rowId);
  if (at < 0) return schema;
  const next = edit(schema.rows[at]!);
  if (!next || next === schema.rows[at]) return schema;
  const rows = schema.rows.slice();
  rows[at] = next;
  return { ...schema, rows };
}

function allIds(schema: TemplateLayoutSchema): Set<string> {
  const ids = new Set<string>();
  for (const row of schema.rows) {
    ids.add(row.id);
    for (const column of row.columns) {
      ids.add(column.id);
      ids.add(column.block.id);
    }
  }
  return ids;
}

function freshId(prefix: string, taken: Set<string>): string {
  let id = uid(prefix);
  while (taken.has(id)) id = uid(prefix);
  taken.add(id);
  return id;
}

function singleColumnRow(block: TemplateBlock, taken: Set<string>): LayoutGridRow {
  return {
    id: freshId("row", taken),
    visible: true,
    columns: [{ id: freshId("col", taken), widthPct: 100, block }],
  };
}

/** A new single-column row holding `block`, at row position `index` (clamped to the ends). */
export function insertRow(
  schema: TemplateLayoutSchema,
  index: number,
  block: TemplateBlock,
): TemplateLayoutSchema {
  const at = Math.min(Math.max(Number.isFinite(index) ? Math.trunc(index) : schema.rows.length, 0), schema.rows.length);
  const row = singleColumnRow(block, allIds(schema));
  const rows = schema.rows.slice();
  rows.splice(at, 0, row);
  return { ...schema, rows };
}

export function moveRow(
  schema: TemplateLayoutSchema,
  fromIndex: number,
  toIndex: number,
): TemplateLayoutSchema {
  const n = schema.rows.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= n ||
    toIndex < 0 ||
    toIndex >= n ||
    fromIndex === toIndex
  )
    return schema;
  const rows = schema.rows.slice();
  const [row] = rows.splice(fromIndex, 1);
  rows.splice(toIndex, 0, row!);
  return { ...schema, rows };
}

/** Deep copy with fresh row/column/block ids, placed right after the original, without a page break. */
export function duplicateRow(
  schema: TemplateLayoutSchema,
  rowId: string,
): TemplateLayoutSchema {
  const at = schema.rows.findIndex((r) => r.id === rowId);
  if (at < 0) return schema;
  const source = schema.rows[at]!;
  const taken = allIds(schema);
  const copy: LayoutGridRow = {
    ...structuredClone(source),
    id: freshId("row", taken),
    columns: source.columns.map((column) => {
      const block = structuredClone(column.block);
      block.id = freshId(block.type, taken);
      return { ...column, id: freshId("col", taken), block };
    }),
  };
  delete copy.pageBreakBefore;
  const rows = schema.rows.slice();
  rows.splice(at + 1, 0, copy);
  return { ...schema, rows };
}

/**
 * A copy of one block with a fresh id, in a new single-column row right after the row that holds it. A block that is
 * alone in its row copies the whole row (the same as {@link duplicateRow}). `null` when the block does not exist.
 */
export function duplicateBlock(
  schema: TemplateLayoutSchema,
  blockId: string,
): { schema: TemplateLayoutSchema; rowId: string; blockId: string } | null {
  const at = schema.rows.findIndex((r) =>
    r.columns.some((c) => c.block.id === blockId),
  );
  if (at < 0) return null;
  const source = schema.rows[at]!;
  if (source.columns.length === 1) {
    const next = duplicateRow(schema, source.id);
    const copy = next.rows[at + 1]!;
    return { schema: next, rowId: copy.id, blockId: copy.columns[0]!.block.id };
  }
  const original = source.columns.find((c) => c.block.id === blockId)!.block;
  const taken = allIds(schema);
  const block = structuredClone(original);
  block.id = freshId(block.type, taken);
  const row = singleColumnRow(block, taken);
  const rows = schema.rows.slice();
  rows.splice(at + 1, 0, row);
  return { schema: { ...schema, rows }, rowId: row.id, blockId: block.id };
}

export function deleteRow(
  schema: TemplateLayoutSchema,
  rowId: string,
): TemplateLayoutSchema {
  if (!schema.rows.some((r) => r.id === rowId)) return schema;
  return { ...schema, rows: schema.rows.filter((r) => r.id !== rowId) };
}

export function setRowVisible(
  schema: TemplateLayoutSchema,
  rowId: string,
  visible: boolean,
): TemplateLayoutSchema {
  return mapRow(schema, rowId, (row) =>
    row.visible === visible ? null : { ...row, visible },
  );
}

export function setPageBreak(
  schema: TemplateLayoutSchema,
  rowId: string,
  on: boolean,
): TemplateLayoutSchema {
  return mapRow(schema, rowId, (row) => {
    if (on) return row.pageBreakBefore ? null : { ...row, pageBreakBefore: true };
    if (row.pageBreakBefore === undefined) return null;
    const next = { ...row };
    delete next.pageBreakBefore;
    return next;
  });
}

/** Keeps a row's blocks on one page when they fit on one (`keepTogether`); off removes the key. */
export function setKeepTogether(
  schema: TemplateLayoutSchema,
  rowId: string,
  on: boolean,
): TemplateLayoutSchema {
  return mapRow(schema, rowId, (row) => {
    if (on) return row.keepTogether ? null : { ...row, keepTogether: true };
    if (row.keepTogether === undefined) return null;
    const next = { ...row };
    delete next.keepTogether;
    return next;
  });
}

/** Adds `block` as a new column at the right (up to four). The others shrink to make room; the total stays 100. */
function appendColumn(
  row: LayoutGridRow,
  block: TemplateBlock,
  widthPct: number | undefined,
  taken: Set<string>,
  columnId?: string,
  at?: number,
): LayoutGridRow | null {
  const hasCustomTable =
    block.type === "custom_table" ||
    row.columns.some((c) => c.block.type === "custom_table");
  const maxCols = hasCustomTable ? 2 : MAX_COLUMNS;
  if (row.columns.length >= maxCols) return null;
  const share = round1(
    Math.min(
      100 - MIN_COLUMN_PCT * row.columns.length,
      Math.max(
        MIN_COLUMN_PCT,
        widthPct && Number.isFinite(widthPct) ? widthPct : 100 / (row.columns.length + 1),
      ),
    ),
  );
  const rest = normalizeWidths(row.columns.map((c) => c.widthPct)).map(
    (w) => (w * (100 - share)) / 100,
  );
  const widths = [...rest, share];
  const column: GridColumn = {
    id: columnId ?? freshId("col", taken),
    widthPct: share,
    block,
  };
  const columns = [...row.columns, column];
  const position = Math.min(Math.max(at ?? columns.length - 1, 0), columns.length - 1);
  if (position !== columns.length - 1) {
    const [moved] = columns.splice(columns.length - 1, 1);
    columns.splice(position, 0, moved!);
    const [w] = widths.splice(widths.length - 1, 1);
    widths.splice(position, 0, w!);
  }
  return { ...row, columns: withWidths(columns, normalizeWidths(widths)) };
}

export function addColumn(
  schema: TemplateLayoutSchema,
  rowId: string,
  block: TemplateBlock,
  widthPct?: number,
): TemplateLayoutSchema {
  const taken = allIds(schema);
  return mapRow(schema, rowId, (row) =>
    appendColumn(row, block, widthPct, taken),
  );
}

/** Removes a column of a row. A row's last column cannot be removed (delete the row instead): a no-op. */
export function removeColumn(
  schema: TemplateLayoutSchema,
  rowId: string,
  columnId: string,
): TemplateLayoutSchema {
  return mapRow(schema, rowId, (row) => {
    if (row.columns.length <= 1) return null;
    const at = row.columns.findIndex((c) => c.id === columnId);
    if (at < 0) return null;
    const columns = row.columns.filter((c) => c.id !== columnId);
    return {
      ...row,
      columns: withWidths(columns, normalizeWidths(columns.map((c) => c.widthPct))),
    };
  });
}

/** Sets the column widths. Needs one width per column, each at least 5, adding up to 100 (within 0.5). */
export function resizeColumns(
  schema: TemplateLayoutSchema,
  rowId: string,
  widthsPct: number[],
): TemplateLayoutSchema {
  return mapRow(schema, rowId, (row) => {
    if (widthsPct.length !== row.columns.length) return null;
    if (widthsPct.some((w) => !Number.isFinite(w) || w < MIN_COLUMN_PCT)) return null;
    const total = widthsPct.reduce((a, b) => a + b, 0);
    if (Math.abs(total - 100) > 0.5) return null;
    return { ...row, columns: withWidths(row.columns, normalizeWidths(widthsPct)) };
  });
}

/**
 * Moves one block (with its column) to another place. `to.newRow` puts it alone in a new row at row position `index`
 * (counted after the block has left its old row; default: the end). Otherwise it joins the row `to.rowId` as a column
 * at column position `index` (default: the right edge), which needs a free column slot. Inside its own row it only
 * changes the column order. A row left without columns disappears.
 */
export function moveBlock(
  schema: TemplateLayoutSchema,
  from: { rowId: string; columnId: string },
  to: { rowId: string; index?: number; newRow?: boolean },
): TemplateLayoutSchema {
  const sourceAt = schema.rows.findIndex((r) => r.id === from.rowId);
  if (sourceAt < 0) return schema;
  const source = schema.rows[sourceAt]!;
  const column = source.columns.find((c) => c.id === from.columnId);
  if (!column) return schema;
  if (!to.newRow && !schema.rows.some((r) => r.id === to.rowId)) return schema;

  if (!to.newRow && to.rowId === from.rowId) {
    const columns = source.columns.filter((c) => c.id !== column.id);
    const position = Math.min(Math.max(to.index ?? columns.length, 0), columns.length);
    const before = source.columns.findIndex((c) => c.id === column.id);
    if (position === before) return schema;
    const widths = source.columns.map((c) => c.widthPct);
    const [w] = widths.splice(before, 1);
    widths.splice(position, 0, w!);
    columns.splice(position, 0, column);
    return mapRow(schema, source.id, (row) => ({ ...row, columns: withWidths(columns, widths) }));
  }

  const taken = allIds(schema);
  // Leave the source row.
  let rows = schema.rows.slice();
  if (source.columns.length === 1) rows.splice(sourceAt, 1);
  else {
    const remaining = source.columns.filter((c) => c.id !== column.id);
    rows[sourceAt] = {
      ...source,
      columns: withWidths(remaining, normalizeWidths(remaining.map((c) => c.widthPct))),
    };
  }

  if (to.newRow) {
    const position = Math.min(Math.max(to.index ?? rows.length, 0), rows.length);
    rows.splice(position, 0, {
      id: freshId("row", taken),
      visible: true,
      columns: [{ id: column.id, widthPct: 100, block: column.block }],
    });
    return { ...schema, rows };
  }

  const targetAt = rows.findIndex((r) => r.id === to.rowId);
  if (targetAt < 0) return schema;
  const joined = appendColumn(rows[targetAt]!, column.block, undefined, taken, column.id, to.index);
  if (!joined) return schema; // the target row is full: nothing moves
  rows = rows.slice();
  rows[targetAt] = joined;
  return { ...schema, rows };
}

/* ----------------------------------------------------------- Block catalog */

export type BlockCatalogGroup =
  | "Document"
  | "Details"
  | "Content"
  | "Tables and totals"
  | "Payment and sign-off"
  | "Layout";

export interface BlockCatalogEntry {
  type: TemplateBlock["type"];
  label: string;
  description: string;
  group: BlockCatalogGroup;
  requiredCapabilities?: CapabilitySpec;
}

export const BLOCK_CATALOG: readonly BlockCatalogEntry[] = [
  { type: "company_header", label: "Company header", description: "Logo, company name, contact details and tax number", group: "Document" },
  { type: "document_title", label: "Document title", description: "Title, subtitle, reference and date", group: "Document" },
  { type: "party_card", label: "Party card", description: "Client, vendor or your own company details", group: "Details" },
  { type: "key_value_grid", label: "Key-value grid", description: "Labelled facts such as dates, project and reference", group: "Details" },
  { type: "text", label: "Text", description: "A heading or paragraph with variables", group: "Content" },
  { type: "rich_text_section", label: "Rich text section", description: "A titled section of formatted notes or terms", group: "Content" },
  { type: "callout_box", label: "Callout box", description: "Framed, tinted box for declarations or warnings", group: "Content" },
  { type: "image", label: "Image", description: "Your logo, letterhead, stamp or signature", group: "Content" },
  { type: "dynamic_table", label: "Item table", description: "The document's line items with chosen columns", group: "Tables and totals" },
  { type: "custom_table", label: "Custom table", description: "Any table with custom columns, rows and subtotal", group: "Tables and totals" },
  {
    type: "roster_table",
    label: "Worker roster table",
    description: "Repeating table filled from selected workers",
    group: "Tables and totals",
    requiredCapabilities: { anyOf: ["employees", "projects"] },
  },
  { type: "waterfall_totals", label: "Totals", description: "Subtotal, discount, tax and grand total", group: "Tables and totals" },
  { type: "payment_terms", label: "Payment terms", description: "A list of payment conditions", group: "Payment and sign-off" },
  { type: "bank_details", label: "Bank details", description: "Account name, number, IBAN and SWIFT", group: "Payment and sign-off" },
  { type: "signature_matrix", label: "Signatures", description: "Sign-off boxes with names, dates and stamp", group: "Payment and sign-off" },
  { type: "divider", label: "Divider", description: "A horizontal rule between sections", group: "Layout" },
  { type: "spacer", label: "Spacer", description: "Blank vertical space", group: "Layout" },
  { type: "page_break", label: "Break to a new page", description: "A line where the document continues on a new page", group: "Layout" },
];

/** A neutral starting block of any type; its id is fresh. */
export function newBlock(type: TemplateBlock["type"]): TemplateBlock {
  const id = uid(type);
  switch (type) {
    case "company_header":
      return { type, id };
    case "document_title":
      return { type, id, title: "Document title" };
    case "party_card":
      return { type, id, title: "Client details", partyType: "client" };
    case "key_value_grid":
      return { type, id, pairs: [{ label: "Date", value: "{{doc.issue_date}}" }] };
    case "rich_text_section":
      return { type, id, title: "Notes", contentHtml: "<p>Add your notes here.</p>" };
    case "callout_box":
      return {
        type,
        id,
        title: "Declaration / notice",
        contentHtml: "<p>Add important declaration or safety terms here.</p>",
        borderColor: DEFAULT_CALLOUT_BORDER,
        backgroundColor: DEFAULT_CALLOUT_BG,
        borderWidthPt: 1,
        paddingPt: 10,
        keepTogether: true,
      };
    case "roster_table":
      return {
        type,
        id,
        dataSource: "workers",
        columns: [
          { id: "w1", key: "row_number", label: "S/N", widthPct: 8, align: "center", numberFormat: "plain", visible: true },
          { id: "w2", key: "name", label: "Employee Name", widthPct: 32, align: "left", uppercase: true, visible: true },
          { id: "w3", key: "designation", label: "Designation", widthPct: 20, align: "left", visible: true },
          { id: "w4", key: "document_id", label: "Passport / Emirates ID", widthPct: 26, align: "left", visible: true },
          { id: "w5", key: "eid_expiry", label: "EID Expiry", widthPct: 14, align: "center", visible: true },
        ],
        emptyMessage: "No workers selected.",
        density: "compact",
        gridStyle: "bordered",
        headerStyle: "subtle",
      };
    case "dynamic_table":
      return {
        type,
        id,
        columns: [
          { id: "c1", label: "#", key: "item_number", widthPct: 10, align: "center", visible: true },
          { id: "c2", label: "Description", key: "description", widthPct: 60, align: "left", visible: true },
          { id: "c3", label: "Amount", key: "amount", widthPct: 30, align: "right", visible: true },
        ],
        density: "standard",
        gridStyle: "bordered",
        headerStyle: "solid",
      };
    case "custom_table":
      return {
        type,
        id,
        showHeader: true,
        columns: [
          { id: "c1", label: "Item", widthPct: 45, align: "left" },
          { id: "c2", label: "Details", widthPct: 30, align: "left" },
          { id: "c3", label: "Amount", widthPct: 25, align: "right" },
        ],
        rows: [
          { id: "r1", cells: { c1: "Phase 1", c2: "Initial deliverable", c3: "0.00" } },
          { id: "r2", cells: { c1: "Phase 2", c2: "Final sign-off", c3: "0.00" } },
        ],
        showSubtotal: false,
        subtotalLabel: "Subtotal",
        amountColumnId: "c3",
        density: "standard",
        gridStyle: "bordered",
        headerStyle: "solid",
      };
    case "waterfall_totals":
      return {
        type,
        id,
        items: [
          { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
          { id: "grand_total", label: "Total", kind: "grand_total", visible: true },
        ],
      };
    case "signature_matrix":
      return {
        type,
        id,
        columns: [
          { label: "Prepared by", date: true },
          { label: "Authorized signatory", stamp: true },
        ],
      };
    case "bank_details":
      return {
        type,
        id,
        title: "Bank details",
        accountName: "",
        accountNumber: "",
        iban: "",
        bankName: "",
      };
    case "payment_terms":
      return { type, id, title: "Payment terms", terms: ["Payment due within 30 days of invoice date."] };
    case "text":
      return { type, id, text: "Your text here", level: "paragraph", align: "left", color: "default" };
    case "image":
      return { type, id, source: "logo", size: "medium", align: "left" };
    case "divider":
      return { type, id, thickness: 0.5, spacingMm: 3, color: "muted" };
    case "spacer":
      return { type, id, heightMm: 8 };
    case "page_break":
      return { type, id };
  }
}
