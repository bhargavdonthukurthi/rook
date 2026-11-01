import type { UseFormReturn } from "react-hook-form";
import type { Organization } from "../../../api/contracts";
import { getTemplateConfig, type DocumentTemplateConfig } from "../template-customization";
import type { DocumentForm } from "../schemas";
import {
  applyTemplateToDocument,
  starterById,
  type Starter,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";
import {
  valueOfStarter,
  valueOfTemplate,
  valuesEqual,
  type TemplateValue,
} from "./template-value";

/**
 * How a single document relates to the template library. A document never links to a template for its look: choosing
 * one COPIES the design into the document (`writeDesign`), and `template_ref` only remembers where the copy came from
 * so the editor can say so. These helpers answer "what should the Document design row say?" from the document alone.
 */

/** A template or starter a document's design can be (re)applied from. */
export type DesignSource =
  | { type: "template"; item: TemplateItem }
  | { type: "starter"; starter: Starter };

export type DesignState =
  /** The document has no saved design: it prints the plain default design. */
  | { kind: "default" }
  /** The design is exactly the library template it was copied from. */
  | { kind: "template"; item: TemplateItem }
  /** The design is exactly a starter's. */
  | { kind: "starter"; starter: Starter }
  /** Anything else: edited for this document, or saved before templates were remembered. */
  | { kind: "custom"; source: DesignSource | null };

export const DEFAULT_DESIGN_LABEL = "Default design";
export const CUSTOM_DESIGN_LABEL = "Custom for this document";

/** The document's saved design as the PDF reads it (missing values filled in), with the page layout it will print on. */
export function documentDesignValue(
  customization: Record<string, unknown>,
  pdfLayout: string,
  org: Organization,
  kind: TemplateKind,
): TemplateValue {
  return {
    config: getTemplateConfig({ template_customization: customization }, org, kind),
    pdfLayout,
  };
}

/** The same normalisation on both sides, so spelling (`#abc` / `ABCDEF`, blank text) is not a difference. */
function printed(config: DocumentTemplateConfig, kind: TemplateKind): DocumentTemplateConfig {
  const full = getTemplateConfig({ template_customization: config }, null, kind);
  return { ...full, accentColor: full.accentColor.toLowerCase() };
}

/**
 * True when the document would print what the template prints. A template that sets no page layout leaves the document's
 * own layout alone, so the layout only counts when the template implies one.
 */
export function designMatches(
  document: TemplateValue,
  template: TemplateValue,
  kind: TemplateKind,
): boolean {
  return valuesEqual(
    {
      config: printed(document.config, kind),
      pdfLayout: template.pdfLayout === null ? null : document.pdfLayout,
    },
    { config: printed(template.config, kind), pdfLayout: template.pdfLayout },
  );
}

export function designState(input: {
  kind: TemplateKind;
  library: TemplateLibrary;
  /** `meta_json.template_customization` as held by the form; absent for a document with no saved design. */
  customization: Record<string, unknown> | null | undefined;
  templateRef: string | null | undefined;
  pdfLayout: string;
  org: Organization;
}): DesignState {
  const { kind, library, customization, templateRef, pdfLayout, org } = input;
  if (!customization) return { kind: "default" };
  const document = documentDesignValue(customization, pdfLayout, org, kind);
  const item = templateRef
    ? library.items.find((i) => i.id === templateRef && i.kind === kind)
    : undefined;
  if (item && designMatches(document, valueOfTemplate(item), kind))
    return { kind: "template", item };
  // A starter carries no reference: the design remembers its starter in `presetId`.
  const starter =
    typeof document.config.presetId === "string"
      ? starterById(document.config.presetId)
      : undefined;
  if (starter && designMatches(document, valueOfStarter(starter, kind), kind))
    return { kind: "starter", starter };
  // "Reset" goes back to the template the design was copied from; a template that was deleted since leaves nothing to go back to.
  const source: DesignSource | null = templateRef
    ? item
      ? { type: "template", item }
      : null
    : starter
      ? { type: "starter", starter }
      : null;
  return { kind: "custom", source };
}

export function sourceName(source: DesignSource): string {
  return source.type === "template" ? source.item.name : source.starter.name;
}

/**
 * Copies a design into the document form: the full snapshot, the page layout when the design implies one, and the two
 * document-level flags the PDF reads (`showSubtotal`, `hideTableHeaders`) exactly as the old template studio did.
 */
export function writeDesign(
  form: UseFormReturn<DocumentForm>,
  config: DocumentTemplateConfig,
  pdfLayout: string | null,
  templateRef: string | null,
): void {
  const options = { shouldDirty: true };
  form.setValue(
    "templateCustomization",
    structuredClone(config) as unknown as Record<string, unknown>,
    options,
  );
  form.setValue("templateRef", templateRef, options);
  form.setValue("hideTableHeaders", config.hideTableHeaders, options);
  form.setValue("showSubtotal", config.showSubtotal, options);
  if (pdfLayout) form.setValue("pdfLayout", pdfLayout, options);
}

/** Applies a template or starter to the document form. */
export function applySource(
  form: UseFormReturn<DocumentForm>,
  source: DesignSource,
  kind: TemplateKind,
): void {
  const applied = applyTemplateToDocument(
    source.type === "template" ? source.item : source.starter,
    kind,
  );
  writeDesign(form, applied.config, applied.pdfLayout, applied.templateRef);
}
