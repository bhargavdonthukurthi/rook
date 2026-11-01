import type { DocumentTemplateConfig } from "../template-customization";
import {
  applyTemplateToDocument,
  resolveTemplateConfig,
  type Starter,
  type TemplateItem,
  type TemplateKind,
} from "./template-model";

/** What the editor edits and the preview draws: a template's full design and its page layout (`null` keeps the document's). */
export interface TemplateValue {
  config: DocumentTemplateConfig;
  pdfLayout: string | null;
}

export function valueOfTemplate(item: TemplateItem): TemplateValue {
  return {
    config: resolveTemplateConfig(item),
    pdfLayout: item.pdfLayout ?? null,
  };
}

export function valueOfStarter(starter: Starter, kind: TemplateKind): TemplateValue {
  const applied = applyTemplateToDocument(starter, kind);
  return { config: applied.config, pdfLayout: applied.pdfLayout };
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
  return JSON.stringify([entries, value.pdfLayout]);
}

/** True when two designs would print the same page; key order and the order blocks were hidden in do not count. */
export function valuesEqual(a: TemplateValue, b: TemplateValue): boolean {
  return normalised(a) === normalised(b);
}
