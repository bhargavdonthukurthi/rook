import {
  DEFAULT_BLOCK_ORDER,
  type TemplateBlockId,
} from "../template-customization";
import type { TemplateValue } from "./template-value";
import type {
  LayoutGridRow,
  TemplateBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * The PDF prints sections in the order of `config.blockOrder` / `config.hiddenBlocks`. The canvas arranges rows of
 * blocks. This file keeps the two in step, in both directions, at the editor's edit boundary only: loading a template
 * never rewrites a stored order, and a section the canvas has no block for (Scope) keeps its place.
 *
 * Side-by-side columns cannot print side by side: a row is read left to right, one section after the other.
 */

type Order = {
  blockOrder: TemplateBlockId[];
  hiddenBlocks: TemplateBlockId[];
};

/** The PDF section a canvas block stands for, or `null` when it has none (a letter body, say). */
export function sectionOfBlock(block: TemplateBlock): TemplateBlockId | null {
  switch (block.type) {
    case "company_header":
    case "document_title":
      return "header";
    case "party_card":
      return "recipient";
    case "key_value_grid":
      return "meta";
    case "dynamic_table":
      return "items";
    case "waterfall_totals":
      return "totals";
    case "signature_matrix":
      return "signatures";
    case "payment_terms":
    case "bank_details":
      return "terms";
    case "rich_text_section": {
      const label = `${block.id} ${block.title ?? ""}`;
      if (/notes?|remarks?/i.test(label)) return "notes";
      if (/terms?|conditions?|payment/i.test(label)) return "terms";
      return null;
    }
    default:
      return null;
  }
}

function sectionsOfRow(row: LayoutGridRow): TemplateBlockId[] {
  const ids: TemplateBlockId[] = [];
  for (const column of row.columns) {
    const id = sectionOfBlock(column.block);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Every section in the schema in reading order, and which of them sit in at least one visible row. */
function readSchema(schema: TemplateLayoutSchema) {
  const order: TemplateBlockId[] = [];
  const shown = new Set<TemplateBlockId>();
  for (const row of schema.rows) {
    for (const id of sectionsOfRow(row)) {
      if (!order.includes(id)) order.push(id);
      if (row.visible !== false) shown.add(id);
    }
  }
  return { order, shown };
}

const withoutHeader = (order: readonly TemplateBlockId[]) =>
  order.filter((id) => id !== "header");

function currentOrder(config: TemplateValue["config"]): Order {
  const source =
    config.blockOrder && config.blockOrder.length > 0
      ? config.blockOrder
      : DEFAULT_BLOCK_ORDER;
  return {
    blockOrder: [...source],
    hiddenBlocks: [...(config.hiddenBlocks ?? [])],
  };
}

/**
 * `blockOrder` / `hiddenBlocks` as the canvas rows say. Sections the canvas shows are put in the canvas order, in
 * the places the sections already held, so a section with no canvas block (Scope) is not moved. A section that was on
 * the canvas and is gone is hidden. A section that was never on the canvas keeps its stored state.
 */
export function deriveSectionOrder(
  previous: TemplateLayoutSchema,
  next: TemplateLayoutSchema,
  stored: Order,
): Order {
  const before = readSchema(previous).order;
  const { order: derived, shown } = readSchema(next);
  const body = withoutHeader(derived);

  const prevBody = withoutHeader(stored.blockOrder);
  const slots = prevBody
    .map((id, index) => (body.includes(id) ? index : -1))
    .filter((index) => index >= 0);
  const merged = [...prevBody];
  const placed = body.filter((id) => prevBody.includes(id));
  slots.forEach((slot, i) => {
    merged[slot] = placed[i]!;
  });
  for (const id of body) if (!merged.includes(id)) merged.push(id);

  const hidden = new Set(stored.hiddenBlocks);
  for (const id of body) {
    if (shown.has(id)) hidden.delete(id);
    else hidden.add(id);
  }
  for (const id of withoutHeader(before)) if (!derived.includes(id)) hidden.add(id);

  return {
    blockOrder: ["header", ...merged],
    hiddenBlocks: [...hidden].filter((id) => id !== "header"),
  };
}

/**
 * The canvas rows as `blockOrder` / `hiddenBlocks` say: rows that stand for a section take the order of those
 * sections (in the places such rows already held), and a row whose sections are all hidden is hidden. Rows with no
 * section are left alone.
 */
export function applyOrderToSchema(
  schema: TemplateLayoutSchema,
  order: Order,
): TemplateLayoutSchema {
  const rank = (id: TemplateBlockId) => {
    const index = order.blockOrder.indexOf(id);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  const mapped = schema.rows
    .map((row, index) => ({ row, index, ids: sectionsOfRow(row) }))
    .filter((entry) => entry.ids.length > 0);
  const sorted = [...mapped].sort(
    (a, b) =>
      Math.min(...a.ids.map(rank)) - Math.min(...b.ids.map(rank)) ||
      a.index - b.index,
  );
  const hidden = new Set(order.hiddenBlocks);
  const rows = [...schema.rows];
  mapped.forEach((slot, i) => {
    const { row, ids } = sorted[i]!;
    const nonHeader = ids.filter((id) => id !== "header");
    const visible =
      nonHeader.length === 0 || nonHeader.some((id) => !hidden.has(id));
    rows[slot.index] =
      row.visible === visible ? row : { ...row, visible };
  });
  const unchanged = rows.every((row, i) => row === schema.rows[i]);
  return unchanged ? schema : { ...schema, rows };
}

const rowsKey = (schema: TemplateLayoutSchema) =>
  JSON.stringify(
    schema.rows.map((row) => [
      row.id,
      row.visible !== false,
      row.columns.map((column) => [column.id, column.block.id, column.block.type]),
    ]),
  );
const orderKey = (config: TemplateValue["config"]) => {
  const { blockOrder, hiddenBlocks } = currentOrder(config);
  return JSON.stringify([blockOrder, [...hiddenBlocks].sort()]);
};

/**
 * Called with the design before an edit and after it. When the canvas rows changed, the PDF order follows them. When
 * the section list (Layout tab) changed the order, the canvas rows follow it. Nothing else is touched.
 */
export function syncSectionOrder(
  before: TemplateValue,
  after: TemplateValue,
): TemplateValue {
  const prevSchema = before.layoutSchemaV2;
  const nextSchema = after.layoutSchemaV2;
  if (!prevSchema || !nextSchema) return after;
  const rowsChanged = rowsKey(prevSchema) !== rowsKey(nextSchema);
  const orderChanged = orderKey(before.config) !== orderKey(after.config);
  if (rowsChanged && !orderChanged) {
    const derived = deriveSectionOrder(
      prevSchema,
      nextSchema,
      currentOrder(after.config),
    );
    return { ...after, config: { ...after.config, ...derived } };
  }
  if (orderChanged && !rowsChanged) {
    const rows = applyOrderToSchema(nextSchema, currentOrder(after.config));
    return rows === nextSchema ? after : { ...after, layoutSchemaV2: rows };
  }
  return after;
}
