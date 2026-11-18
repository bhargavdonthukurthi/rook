import type { DocumentTemplateConfig } from "../template-customization";
import { deriveLegacyConfig } from "./derive-legacy-config";
import {
  applyTemplateToDocument,
  type Design,
  type Starter,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import type { TemplateLayoutSchema } from "./types/template-schema";

/**
 * What the editor edits and the preview draws. The canvas (`layoutSchemaV2`) is the design and the only thing a person
 * sees or edits; `config` is INTERNAL, always derived from it (`deriveLegacyConfig`), and is what the compatibility layer
 * for documents saved before canvas designs reads. `pdfLayout` (`null` keeps the document's) stays internal too.
 * Every function here returns a value with a canvas.
 */
export interface TemplateValue {
  config: DocumentTemplateConfig;
  pdfLayout: string | null;
  layoutSchemaV2?: TemplateLayoutSchema;
}

/** A value for a canvas: the single way to build one, so `config` can never disagree with the canvas. */
export function valueOfSchema(
  schema: TemplateLayoutSchema,
  kind: TemplateKind,
  pdfLayout: string | null = null,
  presetId?: string,
): TemplateValue {
  return {
    config: deriveLegacyConfig(schema, kind, presetId ? { presetId } : {}),
    pdfLayout,
    layoutSchemaV2: schema,
  };
}

export function valueOfTemplate(item: TemplateItem): TemplateValue {
  return valueOfSchema(item.layoutSchemaV2, item.kind, item.pdfLayout ?? null);
}

export function valueOfDesign(design: Design | Starter, kind?: TemplateKind): TemplateValue {
  const applied = applyTemplateToDocument(design, kind ?? design.kind);
  return {
    config: applied.config,
    pdfLayout: applied.pdfLayout,
    layoutSchemaV2: applied.layoutSchemaV2,
  };
}

/** @deprecated Old name for `valueOfDesign`. */
export const valueOfStarter = valueOfDesign;

function deepSortKeys(obj: unknown): unknown {
  if (obj === null || typeof obj !== "object") {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(deepSortKeys);
  }
  const record = obj as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (record[key] !== undefined) {
      sorted[key] = deepSortKeys(record[key]);
    }
  }
  return sorted;
}

/**
 * Two values are the same design when their canvases (and internal page layouts) are. The flat config is derived from
 * the canvas, so it only counts for a value that has no canvas.
 */
function normalised(value: TemplateValue): string {
  return JSON.stringify([
    value.layoutSchemaV2
      ? deepSortKeys(value.layoutSchemaV2)
      : deepSortKeys(value.config),
    value.pdfLayout,
  ]);
}

/** True when two designs would print the same page; key order does not count. */
export function valuesEqual(a: TemplateValue, b: TemplateValue): boolean {
  return normalised(a) === normalised(b);
}
