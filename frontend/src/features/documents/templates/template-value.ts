import type { DocumentTemplateConfig } from "../template-customization";
import {
  applyTemplateToDocument,
  resolveTemplateConfig,
  type Starter,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";
import { migrateLegacyTemplateToV2 } from "./template-migration";
import type { TemplateLayoutSchema } from "./types/template-schema";

/** What the editor edits and the preview draws: a template's full design and its page layout (`null` keeps the document's). */
export interface TemplateValue {
  config: DocumentTemplateConfig;
  pdfLayout: string | null;
  layoutSchemaV2?: TemplateLayoutSchema;
}

export function valueOfTemplate(item: TemplateItem): TemplateValue {
  const config = resolveTemplateConfig(item);
  return {
    config,
    pdfLayout: item.pdfLayout ?? null,
    layoutSchemaV2:
      item.layoutSchemaV2 ?? migrateLegacyTemplateToV2(config, item.kind),
  };
}

export function valueOfStarter(starter: Starter, kind: TemplateKind): TemplateValue {
  const applied = applyTemplateToDocument(starter, kind);
  return {
    config: applied.config,
    pdfLayout: applied.pdfLayout,
    layoutSchemaV2: migrateLegacyTemplateToV2(applied.config, kind),
  };
}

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

function normalised(value: TemplateValue): string {
  const config = value.config as unknown as Record<string, unknown>;
  const entries = Object.keys(config)
    .sort()
    .filter((key) => config[key] !== undefined && config[key] !== null)
    .map((key) => [
      key,
      // Hidden blocks are a set: the order the user hid them in is not a change.
      key === "hiddenBlocks" && Array.isArray(config[key])
        ? [...(config[key] as string[])].sort()
        : config[key],
    ]);
  return JSON.stringify([
    entries,
    value.pdfLayout,
    value.layoutSchemaV2 ? deepSortKeys(value.layoutSchemaV2) : undefined,
  ]);
}

/** True when two designs would print the same page; key order and the order blocks were hidden in do not count. */
export function valuesEqual(a: TemplateValue, b: TemplateValue): boolean {
  return normalised(a) === normalised(b);
}
