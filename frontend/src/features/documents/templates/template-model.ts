import { z } from "zod";
import type { Organization, Role } from "../../../api/contracts";
import { matchesCapability, type CapabilitySpec } from "../../../app/capabilities";
import { normalizeHex } from "../../../domain/color";
import {
  DEFAULT_TEMPLATE_CONFIG,
  presetConfig,
  type DocumentTemplateConfig,
} from "../template-customization";
import { withoutSampleRows } from "./design-compact";
import { deriveLegacyConfig } from "./derive-legacy-config";
import {
  ALL_LETTER_STARTERS,
  LETTER_TYPE_CAPABILITIES,
} from "./letter-starters";
import type { LetterTypeId } from "./letter-types";
import { isPdfLayoutId } from "./pdf-layouts";
import {
  DEFAULT_DESIGN_FOR_KIND,
  DESIGN_DEFS,
  blankDesignIdForKind,
  designDefById,
} from "./template-designs";
import { migrateLegacyTemplateToV2 } from "./template-migration";
import {
  templateLayoutSchemaValidator,
  type TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * The organization's document template library. The backend keeps one row per template (`/document-templates`, see
 * `api/document-templates.ts`); this module is the pure model over them: a `TemplateLibrary` is read from those rows
 * (`libraryFromRows`) and every operation returns a new library, which the API layer saves as a diff.
 *
 * Every template is a canvas design (`TemplateLayoutSchema`): that is the only design a user sees or edits. A template
 * stored before canvas designs (a starter id plus flat overrides) is read as a canvas design, so nothing is lost
 * (`readItem`). A document never points at a template for its design: using a template COPIES its canvas into the
 * document (`applyTemplateToDocument`), so editing or deleting a template later changes no existing document.
 */

export type TemplateKind = "quote" | "invoice" | "receipt" | "letter";
export const TEMPLATE_KINDS: readonly TemplateKind[] = [
  "quote",
  "invoice",
  "receipt",
  "letter",
];
export function isTemplateKind(value: unknown): value is TemplateKind {
  return (
    typeof value === "string" &&
    (TEMPLATE_KINDS as readonly string[]).includes(value)
  );
}

/** The backend's rule for a category: 1 to 40 characters of letters, digits, underscore and dash. */
export const CATEGORY_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

/** A category as stored: the string when it is valid, otherwise `null` (uncategorised). */
export function readCategory(value: unknown): string | null {
  return typeof value === "string" && CATEGORY_PATTERN.test(value) ? value : null;
}

/** Key inside the document `meta_json` that remembers which template a document was started from (display only). */
export const TEMPLATE_REF_KEY = "template_ref";

/** Templates one organization may keep (the backend enforces the same number: `MAX_TEMPLATES_PER_ORG`). */
export const MAX_TEMPLATES = 100;

/** Longest accepted text per field; the editor sets `maxLength` from these. */
export const TEMPLATE_TEXT_LIMITS = {
  name: 60,
  documentTitle: 60,
  prefix: 30,
  heading: 60,
  signatory: 80,
  stampLabel: 60,
  footerNote: 200,
} as const;

/** Flat settings of a template stored before canvas designs. Read only, to migrate (`readItem`). */
type LegacyOverrides = Partial<DocumentTemplateConfig>;

export interface TemplateItem {
  id: string;
  name: string;
  kind: TemplateKind;
  /** The template's design: the only design there is. */
  layoutSchemaV2: TemplateLayoutSchema;
  /** Internal: the `pdf_layout` a template stored before canvas designs implies; absent leaves the document's own. */
  pdfLayout?: string;
  /** What the template is for inside its kind (a letter type such as `offer`). Absent or `null`: uncategorised. */
  category?: string | null;
  updatedAt: string;
}

/**
 * A stored template the app cannot open (its design is unreadable). It still holds a name and one of the template
 * slots, so the library keeps its raw row: the gallery shows it as "Needs repair" and can delete it (with `version`).
 */
export interface BrokenTemplate {
  id: string;
  /** The stored name; empty when the row has none. */
  name: string;
  /** The stored kind as it came (may not be a known kind). */
  kind: string;
  version: number;
}

export interface TemplateLibrary {
  v: 1;
  /** The default of each kind for templates WITHOUT a category. */
  defaultByKind: {
    quote?: string | null;
    invoice?: string | null;
    receipt?: string | null;
    letter?: string | null;
  };
  /** The default of each (kind, category): one per letter type. Absent when there is none. Read with `defaultIdFor`. */
  defaultByCategory?: Partial<Record<TemplateKind, Record<string, string>>>;
  items: TemplateItem[];
  /** Rows that could not be read; absent when there are none. They count towards `MAX_TEMPLATES` and block their name. */
  broken?: BrokenTemplate[];
}

export type TemplateError =
  | "limit"
  | "name"
  | "duplicate-name"
  | "not-found"
  | "kind-mismatch"
  | "category-mismatch"
  | "category";

export type LibraryResult =
  | { ok: true; library: TemplateLibrary }
  | { ok: false; error: TemplateError; message: string };

export const TOO_LARGE_MESSAGE =
  "This template is too large to save: remove some blocks or shorten text.";

/* ----------------------------------------------------------------- designs */

export interface TemplateCapabilityContext {
  modules?: readonly string[];
  organization?: Pick<Organization, "meta_json"> | null;
  role?: Role;
}

/** A built-in design: read-only, a template is made from it. The canvas comes from `designSchema`. */
export interface Design {
  id: string;
  name: string;
  description: string;
  icon: string;
  kind: TemplateKind;
  readOnly: true;
  /** The blank starting point of its kind rather than a purpose-built design. */
  blank: boolean;
  /** Always `null`: a design never selects a page layout (letterhead is `pageConfig.isPreprintedLetterhead`). */
  pdfLayout: string | null;
  /** Letter starters only: the letter type a template made from it is filed under (its category). */
  category?: string;
  /** Required workspace capabilities to offer this design to new documents or template starters. */
  requiredCapabilities?: CapabilitySpec;
}

export const DESIGNS: readonly Design[] = DESIGN_DEFS.map((def) => ({
  id: def.id,
  name: def.name,
  description: def.description,
  icon: def.icon,
  kind: def.kind,
  readOnly: true as const,
  blank: def.blank === true,
  pdfLayout: null,
  requiredCapabilities: def.requiredCapabilities,
}));

/**
 * The built-in letter starters, one per letter type (`letter-starters.ts`), as designs with a `category`. Kept apart from
 * `DESIGNS` so the document design picker and `designsForKind` are unchanged; `designById` still finds them.
 */
export const LETTER_STARTER_DESIGNS: readonly Design[] = ALL_LETTER_STARTERS.map(
  (starter) => ({
    id: starter.id,
    name: starter.name,
    description: starter.description,
    icon: starter.icon,
    kind: "letter" as const,
    readOnly: true as const,
    blank: false,
    pdfLayout: null,
    category: starter.category,
    requiredCapabilities: starter.requiredCapabilities,
  }),
);

export function designById(id: string): Design | undefined {
  return (
    DESIGNS.find((d) => d.id === id) ??
    LETTER_STARTER_DESIGNS.find((d) => d.id === id)
  );
}

const PROGRESSIVE_WATERFALL_KINDS = new Set<string>([
  "retention",
  "advance_recovery",
  "previously_certified",
]);

function schemaHasProgressiveItems(schema: TemplateLayoutSchema): boolean {
  return schema.rows.some((row) =>
    row.columns.some(
      (col) =>
        col.block.type === "waterfall_totals" &&
        col.block.items.some(
          (item) =>
            item.visible !== false &&
            PROGRESSIVE_WATERFALL_KINDS.has(item.kind),
        ),
    ),
  );
}

export function isDesignAllowed(
  design: Pick<Design, "requiredCapabilities">,
  capabilityContext?: TemplateCapabilityContext,
): boolean {
  if (!capabilityContext?.modules) return true;
  return matchesCapability(
    design.requiredCapabilities,
    capabilityContext.modules,
    capabilityContext.organization,
    capabilityContext.role,
  );
}

export function isTemplateAllowed(
  item: Pick<TemplateItem, "kind" | "category" | "layoutSchemaV2">,
  capabilityContext?: TemplateCapabilityContext,
): boolean {
  if (!capabilityContext?.modules) return true;
  const check = (spec: CapabilitySpec | undefined) =>
    matchesCapability(
      spec,
      capabilityContext.modules!,
      capabilityContext.organization,
      capabilityContext.role,
    );
  const schemaKind = item.layoutSchemaV2.kind;
  if (schemaKind === "ipc_payment_app") {
    if (!check({ allOf: ["payment_applications", "projects", "invoices"] })) {
      return false;
    }
  } else if (schemaKind === "purchase_order") {
    if (!check({ anyOf: ["projects", "inventory", "price_book"] })) return false;
  } else if (schemaKind === "delivery_note") {
    if (
      !check({ anyOf: ["projects", "sales", "inventory", "goods_ledger"] })
    ) {
      return false;
    }
  } else if (
    schemaKind === "subcontract_agreement" ||
    schemaKind === "completion_certificate"
  ) {
    if (!check({ allOf: ["projects"] })) return false;
  } else if (schemaKind === "sales_receipt") {
    if (!check({ anyOf: ["sales", "customer_accounts", "payments"] })) {
      return false;
    }
  } else if (schemaKind === "offer_letter") {
    if (!check({ allOf: ["employees"] })) return false;
  }
  if (
    schemaHasProgressiveItems(item.layoutSchemaV2) &&
    !check({ allOf: ["projects"], features: ["milestone_billing"] })
  ) {
    return false;
  }
  if (item.kind === "letter" && item.category) {
    const letterCap = LETTER_TYPE_CAPABILITIES[item.category as LetterTypeId];
    if (letterCap && !check(letterCap)) return false;
  }
  return true;
}

export function designsForKind(
  kind: TemplateKind,
  capabilityContext?: TemplateCapabilityContext,
): Design[] {
  return DESIGNS.filter(
    (d) => d.kind === kind && isDesignAllowed(d, capabilityContext),
  );
}

export function letterStartersForWorkspace(
  capabilityContext?: TemplateCapabilityContext,
): readonly Design[] {
  return LETTER_STARTER_DESIGNS.filter((d) =>
    isDesignAllowed(d, capabilityContext),
  );
}

/** The design a new document of this kind starts from when the organization has no default template. */
export function defaultDesignForKind(kind: TemplateKind): Design {
  return designById(DEFAULT_DESIGN_FOR_KIND[kind])!;
}

export function blankDesignForKind(kind: TemplateKind): Design {
  return designById(blankDesignIdForKind(kind))!;
}

/** A fresh copy of a design's canvas. */
export function designSchema(design: Design | string): TemplateLayoutSchema {
  const id = typeof design === "string" ? design : design.id;
  return designDefById(id)!.build();
}

/** @deprecated Old name for `Design`; the user-facing word is "design". */
export type Starter = Design;
/** @deprecated Old name for `DESIGNS`. */
export const STARTERS = DESIGNS;
/** @deprecated Old name for `designById`. */
export const starterById = designById;

/* ------------------------------------------------------------ legacy fields */

const BLOCK_IDS = [
  "header",
  "meta",
  "recipient",
  "scope",
  "items",
  "notes",
  "terms",
  "totals",
  "signatures",
] as const;
const blockList = z.array(z.enum(BLOCK_IDS)).max(BLOCK_IDS.length);
const hex = z.string().regex(/^#?[0-9a-fA-F]{6}$/);
const L = TEMPLATE_TEXT_LIMITS;

/** One validator per legacy config key, so one bad stored value drops only that value, never the template. */
const FIELD_SCHEMAS: {
  [K in keyof DocumentTemplateConfig]-?: z.ZodType<DocumentTemplateConfig[K]>;
} = {
  presetId: z.string().max(60).optional(),
  accentColor: hex,
  headerLayout: z.enum(["standard", "modern", "letterhead", "minimal"]),
  documentTitle: z.string().max(L.documentTitle),
  referencePrefix: z.string().max(L.prefix),
  recipientPrefix: z.string().max(L.prefix),
  showLogo: z.boolean(),
  showArabicName: z.boolean(),
  showTaxId: z.boolean(),
  showRegistration: z.boolean(),
  showContactInfo: z.boolean(),
  showTagline: z.boolean(),
  showClientAddress: z.boolean(),
  showClientEmail: z.boolean(),
  showProject: z.boolean(),
  showSubject: z.boolean(),
  tableHeaderStyle: z.enum(["solid", "charcoal", "subtle", "clean"]),
  tableGridStyle: z.enum(["bordered", "horizontal", "minimal"]),
  tableDensity: z.enum(["compact", "standard", "relaxed"]),
  hideTableHeaders: z.boolean(),
  totalsStyle: z.enum(["boxed", "inline"]),
  showSubtotal: z.boolean(),
  showTaxBreakdown: z.boolean(),
  showRetention: z.boolean(),
  notesTitle: z.string().max(L.heading),
  termsTitle: z.string().max(L.heading),
  showBankDetails: z.boolean(),
  showSignatoryBlock: z.boolean(),
  signatoryName: z.string().max(L.signatory),
  signatoryTitle: z.string().max(L.signatory),
  showStampBox: z.boolean(),
  stampBoxLabel: z.string().max(L.stampLabel),
  footerNote: z.string().max(L.footerNote),
  blockOrder: blockList.optional(),
  hiddenBlocks: blockList.optional(),
  pageMarginsMm: z
    .object({
      top: z.number().min(0).max(50),
      right: z.number().min(0).max(50),
      bottom: z.number().min(0).max(50),
      left: z.number().min(0).max(50),
    })
    .optional(),
  pageOrientation: z.enum(["portrait", "landscape"]).optional(),
  watermarkText: z.string().max(30).optional(),
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Keeps every valid known legacy key; drops invalid and unknown ones. */
function sanitizeLegacyOverrides(raw: unknown): LegacyOverrides {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null) continue;
    if (!Object.prototype.hasOwnProperty.call(FIELD_SCHEMAS, key)) continue;
    const schema = (FIELD_SCHEMAS as Record<string, z.ZodType>)[key]!;
    const parsed = schema.safeParse(value);
    if (parsed.success) out[key] = parsed.data;
  }
  return out as LegacyOverrides;
}

/** The canvas of a template stored before canvas designs: its starter's flat design with its overrides, as a canvas. */
export function migrateStoredTemplate(
  kind: TemplateKind,
  basePreset: unknown,
  overrides: unknown,
): TemplateLayoutSchema {
  const base =
    typeof basePreset === "string" ? presetConfig(basePreset, kind) : null;
  return migrateLegacyTemplateToV2(
    { ...(base ?? DEFAULT_TEMPLATE_CONFIG), ...sanitizeLegacyOverrides(overrides) },
    kind,
  );
}

/* --------------------------------------------------------------- read/write */

export function emptyLibrary(): TemplateLibrary {
  return { v: 1, defaultByKind: {}, items: [] };
}

/**
 * One template from its stored shape: `{ id, name, kind, layoutSchemaV2?, basePreset?, overrides?, pdfLayout?, updatedAt }`.
 * A template saved before canvas designs has no canvas and opens as one; an unusable one reads as `null`.
 */
export function readTemplate(raw: unknown): TemplateItem | null {
  if (!isRecord(raw)) return null;
  const { id, name, kind } = raw;
  if (typeof id !== "string" || !id.trim() || id.length > 64) return null;
  if (typeof name !== "string" || !name.trim()) return null;
  if (!isTemplateKind(kind)) return null;
  const stored = isRecord(raw.layoutSchemaV2)
    ? templateLayoutSchemaValidator.safeParse(raw.layoutSchemaV2)
    : null;
  // A template with no canvas of its own was made before canvas designs: it opens as a canvas, nothing is lost.
  // One that names no starter and holds no settings cannot be rebuilt and is skipped.
  let schema: TemplateLayoutSchema;
  if (stored?.success) schema = stored.data;
  else if (typeof raw.basePreset === "string" || isRecord(raw.overrides))
    schema = migrateStoredTemplate(kind, raw.basePreset, raw.overrides);
  else return null;
  const item: TemplateItem = {
    id,
    name: name.trim().slice(0, TEMPLATE_TEXT_LIMITS.name),
    kind,
    layoutSchemaV2: schema,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
  const category = readCategory(raw.category);
  if (category) item.category = category;
  if (isPdfLayoutId(raw.pdfLayout)) {
    item.pdfLayout = raw.pdfLayout;
    // The letterhead page layout is a document-level canvas setting now.
    if (raw.pdfLayout === "letterhead" && !schema.pageConfig.isPreprintedLetterhead)
      item.layoutSchemaV2 = {
        ...schema,
        pageConfig: { ...schema.pageConfig, isPreprintedLetterhead: true },
      };
  }
  return item;
}

/** The category a template counts under for defaults: `null` when it has none. */
export function categoryOf(item: Pick<TemplateItem, "category">): string | null {
  return item.category ?? null;
}

type Defaults = Pick<TemplateLibrary, "defaultByKind" | "defaultByCategory">;

/** The default template id of (kind, category); `category` `null` is the uncategorised default (the only one quotes and invoices have). */
export function defaultIdFor(
  library: Defaults,
  kind: TemplateKind,
  category: string | null = null,
): string | null {
  if (category === null) return library.defaultByKind[kind] ?? null;
  return library.defaultByCategory?.[kind]?.[category] ?? null;
}

/** True when the template is the default of its own (kind, category). */
export function isDefaultTemplate(
  library: Defaults,
  item: Pick<TemplateItem, "id" | "kind" | "category">,
): boolean {
  return defaultIdFor(library, item.kind, categoryOf(item)) === item.id;
}

/** Every (kind, category) that has a default, with its template id. */
export function defaultScopes(
  library: Defaults,
): { kind: TemplateKind; category: string | null; id: string }[] {
  const out: { kind: TemplateKind; category: string | null; id: string }[] = [];
  for (const kind of TEMPLATE_KINDS) {
    const plain = library.defaultByKind[kind];
    if (plain) out.push({ kind, category: null, id: plain });
    for (const [category, id] of Object.entries(
      library.defaultByCategory?.[kind] ?? {},
    ))
      out.push({ kind, category, id });
  }
  return out;
}

/** The defaults with one (kind, category) set or, with `id` `null`, cleared. */
function withDefault(
  library: Defaults,
  kind: TemplateKind,
  category: string | null,
  id: string | null,
): Defaults {
  const defaultByKind = { ...library.defaultByKind };
  const defaultByCategory = { ...(library.defaultByCategory ?? {}) };
  if (category === null) {
    if (id === null) delete defaultByKind[kind];
    else defaultByKind[kind] = id;
  } else {
    const scoped = { ...(defaultByCategory[kind] ?? {}) };
    if (id === null) delete scoped[category];
    else scoped[category] = id;
    if (Object.keys(scoped).length) defaultByCategory[kind] = scoped;
    else delete defaultByCategory[kind];
  }
  return Object.keys(defaultByCategory).length
    ? { defaultByKind, defaultByCategory }
    : { defaultByKind };
}

/** The library with these defaults in place of its own (an empty `defaultByCategory` is left out, not kept from the old one). */
function withDefaults(library: TemplateLibrary, defaults: Defaults): TemplateLibrary {
  const { defaultByCategory, ...rest } = library;
  void defaultByCategory;
  return { ...rest, ...defaults };
}

/** Drops a default that points at nothing, at a template of another kind, or at one in another category. */
function normalizeDefaults(
  items: readonly TemplateItem[],
  raw: Defaults,
): Defaults {
  let out: Defaults = { defaultByKind: {} };
  for (const { kind, category, id } of defaultScopes(raw))
    if (
      items.some(
        (i) => i.id === id && i.kind === kind && categoryOf(i) === category,
      )
    )
      out = withDefault(out, kind, category, id);
  return out;
}

/** A template as the backend returns it (`GET /document-templates`). */
export interface TemplateRow {
  id: string;
  kind: string;
  name: string;
  /** The canvas; `{}` for a template saved before canvas designs (`legacy` then holds its starter and overrides). */
  schema: unknown;
  legacy: { basePreset?: unknown; overrides?: unknown } | null;
  pdf_layout: string | null;
  /** The template's category (a letter type); absent or `null` when it has none. */
  category?: string | null;
  is_default: boolean;
  version: number;
  updated_at: string | null;
}

/**
 * The library out of the backend rows. Never throws: one broken template does not hide the others (it is kept in
 * `broken`, never in `items`), and a default that points at nothing (or at another kind) is dropped.
 */
export function libraryFromRows(rows: readonly TemplateRow[]): TemplateLibrary {
  const items: TemplateItem[] = [];
  const broken: BrokenTemplate[] = [];
  const seen = new Set<string>();
  let wanted: Defaults = { defaultByKind: {} };
  for (const row of rows) {
    const item = readTemplate({
      id: row.id,
      name: row.name,
      kind: row.kind,
      layoutSchemaV2: isRecord(row.schema) && Object.keys(row.schema).length ? row.schema : undefined,
      basePreset: row.legacy?.basePreset,
      overrides: row.legacy?.overrides,
      pdfLayout: row.pdf_layout ?? undefined,
      category: row.category ?? undefined,
      updatedAt: row.updated_at ?? "",
    });
    if (!item) {
      // Unreadable, yet stored: it keeps its name and slot, so it is listed to be deleted rather than hidden.
      if (!seen.has(row.id)) {
        seen.add(row.id);
        broken.push({
          id: row.id,
          name: typeof row.name === "string" ? row.name.trim() : "",
          kind: String(row.kind),
          version: row.version,
        });
      }
      continue;
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
    if (row.is_default)
      wanted = withDefault(wanted, item.kind, categoryOf(item), item.id);
  }
  return {
    v: 1,
    ...normalizeDefaults(items, wanted),
    items,
    ...(broken.length ? { broken } : {}),
  };
}

/** Templates that take a slot: the readable ones and the ones that need repair. */
export function templateCount(library: TemplateLibrary): number {
  return library.items.length + (library.broken?.length ?? 0);
}

/** What the backend stores for a template's design: its canvas without the sample rows of its tables (they only fill the editor canvas). */
export function templateBody(item: TemplateItem): {
  schema: TemplateLayoutSchema;
  pdf_layout: string | null;
} {
  return {
    schema: clone(withoutSampleRows(item.layoutSchemaV2)),
    pdf_layout: item.pdfLayout ?? null,
  };
}

function fail(error: TemplateError, message: string): LibraryResult {
  return { ok: false, error, message };
}

/* -------------------------------------------------------------- operations */

function cleanName(name: string): string {
  return name.trim().slice(0, TEMPLATE_TEXT_LIMITS.name);
}

function nameTaken(
  library: TemplateLibrary,
  kind: TemplateKind,
  name: string,
  exceptId?: string,
): boolean {
  const key = name.trim().toLowerCase();
  return (
    library.items.some(
      (i) => i.kind === kind && i.id !== exceptId && i.name.toLowerCase() === key,
    ) ||
    // A template that needs repair still holds its name until it is deleted.
    (library.broken ?? []).some(
      (b) => b.kind === kind && b.id !== exceptId && b.name.toLowerCase() === key,
    )
  );
}

function newId(): string {
  return crypto.randomUUID();
}

export interface CreateOptions {
  /** The canvas to store (a copy of another template's, say). Defaults to the design's own. */
  layoutSchemaV2?: TemplateLayoutSchema;
  pdfLayout?: string | null;
  /** The template's category (a letter type); an invalid or `null` one leaves it uncategorised. */
  category?: string | null;
  id?: string;
  now?: string;
}

/**
 * A new template from a design (an id of `DESIGNS`; an unknown one, or one of another document type, falls back to the
 * kind's default design). Not yet in a library: pass it to `addTemplate`.
 */
export function createTemplate(
  name: string,
  kind: TemplateKind,
  designId: string,
  options: CreateOptions = {},
): TemplateItem {
  const design = designById(designId);
  const source =
    design && design.kind === kind ? design : defaultDesignForKind(kind);
  const item: TemplateItem = {
    id: options.id ?? newId(),
    name: cleanName(name),
    kind,
    layoutSchemaV2: options.layoutSchemaV2
      ? clone(options.layoutSchemaV2)
      : designSchema(source),
    updatedAt: options.now ?? new Date().toISOString(),
  };
  if (isPdfLayoutId(options.pdfLayout)) item.pdfLayout = options.pdfLayout;
  // An explicit category (even `null`) wins; otherwise a letter starter files the template under its letter type.
  const category = readCategory(
    options.category !== undefined ? options.category : source.category,
  );
  if (category) item.category = category;
  return item;
}

/** A copy with a free name ("Name copy", "Name copy 2" ...) in the same kind; it keeps the category. Not yet in a library. */
export function duplicateTemplate(
  item: TemplateItem,
  library: TemplateLibrary,
  options: { id?: string; now?: string } = {},
): TemplateItem {
  const suffix = (n: number) => (n === 1 ? " copy" : ` copy ${n}`);
  const nameFor = (n: number) => {
    const tail = suffix(n);
    return (
      item.name.slice(0, TEMPLATE_TEXT_LIMITS.name - tail.length).trimEnd() + tail
    );
  };
  let n = 1;
  while (nameTaken(library, item.kind, nameFor(n)) && n < 100) n += 1;
  const name = nameFor(n);
  return {
    ...clone(item),
    id: options.id ?? newId(),
    name,
    updatedAt: options.now ?? new Date().toISOString(),
  };
}

/** Adds a template. Refused (never thrown) past `MAX_TEMPLATES` or for an empty or taken name. */
export function addTemplate(
  library: TemplateLibrary,
  item: TemplateItem,
): LibraryResult {
  if (templateCount(library) >= MAX_TEMPLATES)
    return fail(
      "limit",
      `You can keep up to ${MAX_TEMPLATES} templates. Delete one to add another.`,
    );
  const name = cleanName(item.name);
  if (!name) return fail("name", "Give the template a name.");
  if (nameTaken(library, item.kind, name))
    return fail("duplicate-name", "A template with this name already exists.");
  const next: TemplateLibrary = {
    ...library,
    items: [...library.items, { ...clone(item), name }],
  };
  return { ok: true, library: next };
}

export interface TemplatePatch {
  name?: string;
  /** The design to store. */
  layoutSchemaV2?: TemplateLayoutSchema;
  /** @deprecated Ignored: the flat settings are derived from the canvas (`deriveLegacyConfig`), never stored. */
  config?: DocumentTemplateConfig;
  pdfLayout?: string | null;
  /** The category (a letter type); `null` makes the template uncategorised. A default it held is given up (it belongs to the old category). */
  category?: string | null;
}

/** Changes one template (name, design, category). Existing documents are not touched: they hold their own copy. */
export function updateTemplate(
  library: TemplateLibrary,
  id: string,
  patch: TemplatePatch,
  now: string = new Date().toISOString(),
): LibraryResult {
  const current = library.items.find((i) => i.id === id);
  if (!current) return fail("not-found", "This template no longer exists.");
  const next: TemplateItem = { ...clone(current), updatedAt: now };
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (!name) return fail("name", "Give the template a name.");
    if (nameTaken(library, current.kind, name, id))
      return fail("duplicate-name", "A template with this name already exists.");
    next.name = name;
  }
  if (patch.layoutSchemaV2 !== undefined) {
    next.layoutSchemaV2 = clone(patch.layoutSchemaV2);
  }
  if (patch.pdfLayout !== undefined) {
    if (isPdfLayoutId(patch.pdfLayout)) next.pdfLayout = patch.pdfLayout;
    else delete next.pdfLayout;
  }
  let defaults: Defaults | null = null;
  if (patch.category !== undefined) {
    const category =
      patch.category === null ? null : readCategory(patch.category);
    if (patch.category !== null && category === null)
      return fail("category", "This type is not valid.");
    if (category !== categoryOf(current)) {
      if (category) next.category = category;
      else delete next.category;
      // A default belongs to its category: moving the template out of it gives the default up (as the server does).
      if (isDefaultTemplate(library, current))
        defaults = withDefault(library, current.kind, categoryOf(current), null);
    }
  }
  const lib: TemplateLibrary = {
    ...(defaults ? withDefaults(library, defaults) : library),
    items: library.items.map((i) => (i.id === id ? next : i)),
  };
  return { ok: true, library: lib };
}

export function renameTemplate(
  library: TemplateLibrary,
  id: string,
  name: string,
  now: string = new Date().toISOString(),
): LibraryResult {
  return updateTemplate(library, id, { name }, now);
}

/** Removes a template and any default that pointed at it. */
export function deleteTemplate(
  library: TemplateLibrary,
  id: string,
): TemplateLibrary {
  const items = library.items.filter((i) => i.id !== id);
  return { ...withDefaults(library, normalizeDefaults(items, library)), items };
}

/**
 * Sets (or, with `null`, clears) the template a NEW document of this kind starts from. The default is one per
 * (kind, category): setting a template makes it the default of its own category (a `category` that is not the
 * template's own is refused); clearing clears the default of `category` (uncategorised when omitted).
 */
export function setDefault(
  library: TemplateLibrary,
  kind: TemplateKind,
  id: string | null,
  category?: string | null,
): LibraryResult {
  if (id === null)
    return {
      ok: true,
      library: withDefaults(
        library,
        withDefault(library, kind, category ?? null, null),
      ),
    };
  const item = library.items.find((i) => i.id === id);
  if (!item) return fail("not-found", "This template no longer exists.");
  if (item.kind !== kind)
    return fail("kind-mismatch", "This template is for the other document type.");
  if (category !== undefined && (category ?? null) !== categoryOf(item))
    return fail("category-mismatch", "This template is in another category.");
  return {
    ok: true,
    library: withDefaults(
      library,
      withDefault(library, kind, categoryOf(item), id),
    ),
  };
}

/* ------------------------------------------------------------ applying */

/** The flat settings of a template, derived from its canvas. Internal: they are never shown or edited. */
export function resolveTemplateConfig(item: TemplateItem): DocumentTemplateConfig {
  return deriveLegacyConfig(item.layoutSchemaV2, item.kind);
}

/** What a new or restyled document takes from a template. Everything is a copy; nothing links back to the template. */
export interface AppliedTemplate {
  /** Flat settings derived from the canvas, kept on the document for the compatibility layer. */
  config: DocumentTemplateConfig;
  /** `null` leaves the document's `pdf_layout` as it is. */
  pdfLayout: string | null;
  /** Library template id, shown on the document ("started from ..."); `null` for a built-in design. Display only. */
  templateRef: string | null;
  /** The canvas, copied into the document so it prints as designed even if the template changes later. */
  layoutSchemaV2: TemplateLayoutSchema;
}

const layoutOf = (schema: TemplateLayoutSchema): string | null =>
  schema.pageConfig.isPreprintedLetterhead ? "letterhead" : null;

export function applyTemplateToDocument(
  source: TemplateItem | Design,
  kind: TemplateKind,
): AppliedTemplate {
  if ("layoutSchemaV2" in source) {
    const schema = clone(source.layoutSchemaV2);
    return {
      config: deriveLegacyConfig(schema, source.kind),
      pdfLayout: source.pdfLayout ?? layoutOf(schema),
      templateRef: source.id,
      layoutSchemaV2: schema,
    };
  }
  const schema = designSchema(source);
  return {
    config: deriveLegacyConfig(schema, kind, { presetId: source.id }),
    pdfLayout: layoutOf(schema),
    templateRef: null,
    layoutSchemaV2: schema,
  };
}

/** The organization fields the starting template depends on (an `Organization` fits). */
export interface TemplateOrg {
  brand_color?: unknown;
  default_pdf_template?: unknown;
}

/** The organization's default page layout for a new document, or `null` when it has none. */
export function orgDefaultLayout(org: TemplateOrg): string | null {
  return typeof org.default_pdf_template === "string" &&
    org.default_pdf_template
    ? org.default_pdf_template
    : null;
}

export interface InitialTemplate extends AppliedTemplate {
  /** Where the design came from: the organization's default template, or the built-in default design of the kind. */
  source: "library" | "design";
}

/** What a NEW document takes from one of the organization's templates; the organization's page layout fills in when the design implies none. */
export function startFromTemplate(
  org: TemplateOrg,
  item: TemplateItem,
): InitialTemplate {
  const applied = applyTemplateToDocument(item, item.kind);
  return {
    ...applied,
    pdfLayout: applied.pdfLayout ?? orgDefaultLayout(org),
    source: "library",
  };
}

/**
 * The design a NEW document starts from, always a canvas.
 * - The organization's default template for the kind (and category: a letter type; quotes and invoices have none), when it set one.
 * - Otherwise the kind's default built-in design, in the organization's brand colour when it has one.
 */
export function resolveInitialTemplate(
  org: TemplateOrg,
  kind: TemplateKind,
  library: TemplateLibrary = emptyLibrary(),
  category: string | null = null,
  capabilityContext?: TemplateCapabilityContext,
): InitialTemplate {
  const id = defaultIdFor(library, kind, category);
  const item = id
    ? library.items.find(
        (i) => i.id === id && i.kind === kind && categoryOf(i) === category,
      )
    : undefined;
  if (item && isTemplateAllowed(item, capabilityContext))
    return startFromTemplate(org, item);
  const design = defaultDesignForKind(kind);
  const applied = applyTemplateToDocument(design, kind);
  const brand =
    typeof org.brand_color === "string" ? normalizeHex(org.brand_color) : null;
  const schema: TemplateLayoutSchema = brand
    ? {
        ...applied.layoutSchemaV2,
        brandConfig: { ...applied.layoutSchemaV2.brandConfig, accentColor: brand },
      }
    : applied.layoutSchemaV2;
  return {
    config: deriveLegacyConfig(schema, kind, { presetId: design.id }),
    pdfLayout: applied.pdfLayout ?? orgDefaultLayout(org),
    templateRef: null,
    layoutSchemaV2: schema,
    source: "design",
  };
}
