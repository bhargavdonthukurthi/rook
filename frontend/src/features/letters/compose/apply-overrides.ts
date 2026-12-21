import type {
  DocumentTitleBlock,
  LayoutGridRow,
  RichTextSectionBlock,
  TemplateBlock,
  TemplateLayoutSchema,
} from "../../documents/public";

/** Block ids of the letter starters (`documents/templates/letter-starters.ts`); an own template made from a starter keeps them. */
export const SALUTATION_BLOCK_ID = "rich_text_salutation";
export const BODY_BLOCK_ID = "rich_text_body";

/** What a person changes on one letter without touching the template. Every field is optional: absent leaves the template's own. */
export interface LetterOverrides {
  salutationHtml?: string;
  bodyHtml?: string;
  /** The text of the title block. */
  subject?: string;
  /** Only an EMPTY reference has an effect: it hides the "Ref:" badge so no bare label prints. */
  reference?: string;
}

type RichBlock = RichTextSectionBlock;

function blocksOf(schema: TemplateLayoutSchema): TemplateBlock[] {
  return schema.rows.flatMap((row) => row.columns.map((column) => column.block));
}

/** The rich-text block that holds the letter's salutation: the starter's own id, else none. */
export function salutationBlockOf(
  schema: TemplateLayoutSchema,
): RichBlock | undefined {
  return blocksOf(schema).find(
    (block): block is RichBlock =>
      block.type === "rich_text_section" && block.id === SALUTATION_BLOCK_ID,
  );
}

/** The rich-text block that holds the letter's body: the starter's own id, else the last rich-text block that is not the salutation. */
export function bodyBlockOf(schema: TemplateLayoutSchema): RichBlock | undefined {
  const rich = blocksOf(schema).filter(
    (block): block is RichBlock => block.type === "rich_text_section",
  );
  return (
    rich.find((block) => block.id === BODY_BLOCK_ID) ??
    [...rich].reverse().find((block) => block.id !== SALUTATION_BLOCK_ID)
  );
}

/** The first title block of the design. */
export function titleBlockOf(
  schema: TemplateLayoutSchema,
): DocumentTitleBlock | undefined {
  return blocksOf(schema).find(
    (block): block is DocumentTitleBlock => block.type === "document_title",
  );
}

function bodyRow(html: string): LayoutGridRow {
  return {
    id: "row_body",
    visible: true,
    columns: [
      {
        id: "col_body",
        widthPct: 100,
        block: { type: "rich_text_section", id: BODY_BLOCK_ID, contentHtml: html },
      },
    ],
  };
}

/**
 * The design with this letter's edits in place. Pure: the input is never changed (it is cloned), and a field left out
 * leaves the template's own text. A template with no rich-text block at all gets a body row just above its signature
 * block (or at the end), so the typed body is never lost.
 */
export function applyLetterOverrides(
  schema: TemplateLayoutSchema,
  overrides: LetterOverrides,
): TemplateLayoutSchema {
  const next = structuredClone(schema);
  const salutation = salutationBlockOf(next);
  if (salutation && overrides.salutationHtml !== undefined)
    salutation.contentHtml = overrides.salutationHtml;
  if (overrides.bodyHtml !== undefined) {
    const body = bodyBlockOf(next);
    if (body) body.contentHtml = overrides.bodyHtml;
    else {
      const at = next.rows.findIndex((row) =>
        row.columns.some((column) => column.block.type === "signature_matrix"),
      );
      next.rows.splice(at < 0 ? next.rows.length : at, 0, bodyRow(overrides.bodyHtml));
    }
  }
  const title = titleBlockOf(next);
  if (title) {
    if (overrides.subject !== undefined) title.title = overrides.subject;
    if (overrides.reference !== undefined && overrides.reference.trim() === "")
      title.showReferenceBadge = false;
  } else if (overrides.subject?.trim()) {
    const ids = new Set(blocksOf(next).map((block) => block.id));
    let id = "composer_subject";
    while (ids.has(id)) id += "_";
    const rowIds = new Set(next.rows.map((row) => row.id));
    let rowId = `${id}_row`;
    while (rowIds.has(rowId)) rowId += "_";
    const header = next.rows.findIndex((row) => row.columns.some((column) => column.block.type === "company_header"));
    next.rows.splice(header < 0 ? 0 : header + 1, 0, {
      id: rowId,
      visible: true,
      columns: [{ id: `${id}_column`, widthPct: 100, block: { type: "document_title", id, title: overrides.subject } }],
    });
  }
  return next;
}
