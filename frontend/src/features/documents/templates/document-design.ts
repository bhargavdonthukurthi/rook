import type { UseFormReturn } from "react-hook-form";
import type { Organization } from "../../../api/contracts";
import { normalizeHex } from "../../../domain/color";
import type { DocumentTemplateConfig } from "../template-customization";
import type { DocumentForm } from "../schemas";
import { schemaBytes, withoutSampleRows } from "./design-compact";
import {
  applyTemplateToDocument,
  designById,
  designSchema,
  type Design,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";
import {
  templateLayoutSchemaValidator,
  type TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * How a single document relates to the template library. A document never links to a template for its look: choosing
 * one COPIES its canvas into the document (`writeDesign`), and `template_ref` only remembers where the copy came from
 * so the editor can say so. These helpers answer "what should the Document design row say?" from the document alone.
 */

/** A template or built-in design a document's design can be (re)applied from. */
export type DesignSource =
  | { type: "template"; item: TemplateItem }
  | { type: "design"; design: Design };

export type DesignState =
  /** The document has no canvas design: it prints the layout it was saved with. */
  | { kind: "default" }
  /** The design is exactly the library template it was copied from. */
  | { kind: "template"; item: TemplateItem }
  /** The design is exactly a built-in design. */
  | { kind: "design"; design: Design }
  /** Anything else: the template or design it came from has changed since, or it came from none that is known. */
  | { kind: "custom"; source: DesignSource | null };

export const DEFAULT_DESIGN_LABEL = "Default design";
export const CUSTOM_DESIGN_LABEL = "Saved design (previous version)";

/** Key inside the document `meta_json` holding the canvas design the document was created with. */
export const LAYOUT_SNAPSHOT_KEY = "template_layout_v2";
/**
 * The most a snapshot may take of the document `meta_json`. The backend caps the whole object at 16 KB (serialized);
 * the rest of it (the design config ~1.3 KB, custom fields, pricing flags) needs room too, so a snapshot over this is
 * not stored and the document prints the fixed-section way.
 */
export const LAYOUT_SNAPSHOT_MAX_BYTES = 9 * 1024;
/** From this size on the editor warns that the design is close to what a document can keep. */
export const LAYOUT_SNAPSHOT_WARN_BYTES = 7 * 1024;

/** Said wherever a design that does not fit is chosen or edited, instead of letting documents silently print the standard layout. */
export const DESIGN_TOO_LARGE_NOTICE =
  "Documents cannot keep a copy of this design: they will print the standard layout. Remove blocks or shorten text.";

/**
 * The size a design takes on a document: the same compaction `layoutSnapshot` stores (validated, without table sample
 * rows), serialized. An invalid design is measured as it is, minus the sample rows.
 */
export function snapshotBytes(
  schema: TemplateLayoutSchema | null | undefined,
): number {
  if (!schema) return 0;
  return schemaBytes(minimalLayout(schema) ?? withoutSampleRows(schema));
}

export type SnapshotFit = "ok" | "warn" | "over";

/** `over` means documents cannot keep the design (`layoutSnapshot` returns null); `warn` means it is close. */
export function snapshotFit(bytes: number): SnapshotFit {
  return bytes > LAYOUT_SNAPSHOT_MAX_BYTES
    ? "over"
    : bytes > LAYOUT_SNAPSHOT_WARN_BYTES
      ? "warn"
      : "ok";
}

/**
 * The canvas design as it is stored on a document: validated, without the sample rows of the table blocks (they only
 * fill the canvas). `null` when there is no design, it is invalid, or it is still over the budget.
 */
export function layoutSnapshot(
  schema: TemplateLayoutSchema | null | undefined,
): TemplateLayoutSchema | null {
  const minimal = minimalLayout(schema);
  return minimal && schemaBytes(minimal) <= LAYOUT_SNAPSHOT_MAX_BYTES
    ? minimal
    : null;
}

/** The validated design without table sample rows and with no size limit (the editor preview uses it as it is). */
export function minimalLayout(
  schema: TemplateLayoutSchema | null | undefined,
): TemplateLayoutSchema | null {
  if (!schema) return null;
  const parsed = templateLayoutSchemaValidator.safeParse(schema);
  if (!parsed.success) return null;
  return withoutSampleRows(parsed.data);
}

/** The snapshot of a document's `meta_json`, or `null` when it has none or it is not a valid design. */
export function readLayoutSnapshot(
  metaJson: Record<string, unknown> | null | undefined,
): TemplateLayoutSchema | null {
  const raw = metaJson?.[LAYOUT_SNAPSHOT_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const parsed = templateLayoutSchemaValidator.safeParse(raw);
  return parsed.success && parsed.data.rows.length > 0 ? parsed.data : null;
}

function sortKeys(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(sortKeys);
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => [key, sortKeys(record[key])]),
  );
}

/** The same canvas, however the keys are ordered and with or without sample rows. */
export function sameLayout(
  a: TemplateLayoutSchema | null | undefined,
  b: TemplateLayoutSchema | null | undefined,
): boolean {
  const left = minimalLayout(a);
  const right = minimalLayout(b);
  return (
    !!left && !!right && JSON.stringify(sortKeys(left)) === JSON.stringify(sortKeys(right))
  );
}

/** A built-in design starts a new document in the organization's brand colour, so that colour is not a difference. */
function inBrandColour(
  schema: TemplateLayoutSchema,
  accent: string,
): TemplateLayoutSchema {
  return { ...schema, brandConfig: { ...schema.brandConfig, accentColor: accent } };
}

export function designState(input: {
  kind: TemplateKind;
  library: TemplateLibrary;
  /** The canvas the document holds (`template_layout_v2` as held by the form); absent for a document with none. */
  snapshot: Record<string, unknown> | null | undefined;
  /** `meta_json.template_customization` as held by the form; its `presetId` remembers the built-in design. */
  customization: Record<string, unknown> | null | undefined;
  templateRef: string | null | undefined;
  org: Organization;
}): DesignState {
  const { library, snapshot, customization, templateRef, org } = input;
  const held = snapshot
    ? readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: snapshot })
    : null;
  if (!held) return { kind: "default" };
  const item = templateRef
    ? library.items.find((i) => i.id === templateRef)
    : undefined;
  if (item && sameLayout(held, item.layoutSchemaV2))
    return { kind: "template", item };
  // A built-in design carries no reference: the document remembers it in `presetId`.
  const designId = customization?.presetId;
  const design = typeof designId === "string" ? designById(designId) : undefined;
  if (design) {
    const base = designSchema(design);
    const brand = typeof org.brand_color === "string" ? normalizeHex(org.brand_color) : null;
    if (
      sameLayout(held, base) ||
      (brand && sameLayout(held, inBrandColour(base, brand)))
    )
      return { kind: "design", design };
  }
  // A template that was deleted since leaves nothing to go back to.
  const source: DesignSource | null = templateRef
    ? item
      ? { type: "template", item }
      : null
    : design
      ? { type: "design", design }
      : null;
  return { kind: "custom", source };
}

export function sourceName(source: DesignSource): string {
  return source.type === "template" ? source.item.name : source.design.name;
}

/**
 * Copies a design into the document form: the canvas snapshot, the flat settings derived from it, the page layout when
 * the design implies one, and the two document-level flags the PDF reads (`showSubtotal`, `hideTableHeaders`). A design
 * too large to store clears the snapshot (the document then prints the layout it was saved with); `applySource` reports
 * that so the screen can say so.
 */
export function writeDesign(
  form: UseFormReturn<DocumentForm>,
  config: DocumentTemplateConfig,
  pdfLayout: string | null,
  templateRef: string | null,
  layoutSchema?: TemplateLayoutSchema | null,
): void {
  const options = { shouldDirty: true };
  form.setValue(
    "templateLayoutV2",
    (layoutSnapshot(layoutSchema) ?? null) as unknown as Record<string, unknown> | null,
    options,
  );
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

/** Applies a template or design to the document form. `false` when its canvas was too large to attach. */
export function applySource(
  form: UseFormReturn<DocumentForm>,
  source: DesignSource,
  kind: TemplateKind,
): boolean {
  const applied = applyTemplateToDocument(
    source.type === "template" ? source.item : source.design,
    kind,
  );
  writeDesign(
    form,
    applied.config,
    applied.pdfLayout,
    applied.templateRef,
    applied.layoutSchemaV2,
  );
  return layoutSnapshot(applied.layoutSchemaV2) !== null;
}
