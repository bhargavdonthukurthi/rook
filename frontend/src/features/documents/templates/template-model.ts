import { z } from "zod";
import type { Organization } from "../../../api/contracts";
import {
  DEFAULT_BLOCK_ORDER,
  DEFAULT_TEMPLATE_CONFIG,
  TEMPLATE_PRESETS,
  getTemplateConfig,
  presetConfig,
  presetPdfLayout,
  type DocumentTemplateConfig,
} from "../template-customization";
import { isPdfLayoutId } from "./pdf-layouts";
import {
  templateLayoutSchemaValidator,
  type TemplateLayoutSchema,
} from "./types/template-schema";

/**
 * The organization's document template library, stored at `organization.meta_json.document_templates`.
 *
 * A template stores ONLY what differs from the starter it was created from (`overrides`), so the library stays small
 * and the 16 KB `meta_json` cap of the backend is not reached by a handful of templates. A document never points at a
 * template for its design: using a template COPIES the resolved design into the document (`applyTemplateToDocument`),
 * so editing or deleting a template later changes no existing document.
 */

export type TemplateKind = "quote" | "invoice" | "letter";
export const TEMPLATE_KINDS: readonly TemplateKind[] = [
  "quote",
  "invoice",
  "letter",
];
export function isTemplateKind(value: unknown): value is TemplateKind {
  return (
    typeof value === "string" &&
    (TEMPLATE_KINDS as readonly string[]).includes(value)
  );
}

export const PRESET_IDS = [
  "classic_corporate",
  "construction_subcontractor",
  "modern_agency",
  "clean_minimal",
  "letterhead",
] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export function isPresetId(value: unknown): value is PresetId {
  return (
    typeof value === "string" && (PRESET_IDS as readonly string[]).includes(value)
  );
}

/** Library key inside the organization `meta_json`. */
export const LIBRARY_KEY = "document_templates";
/** Key inside the document `meta_json` that remembers which template a document was started from (display only). */
export const TEMPLATE_REF_KEY = "template_ref";

export const MAX_TEMPLATES = 8;
/** What the backend accepts for the whole organization `meta_json`, serialized (backend/app/schemas.py). */
export const META_CAP_BYTES = 16 * 1024;
/** A save is refused beyond this size, leaving headroom below the backend cap. */
export const META_BUDGET_BYTES = 14 * 1024;
/** The editor shows a warning from this size on. */
export const META_WARN_BYTES = 12 * 1024;
/** More templates than this on read are ignored: only a hand-edited or broken value can reach it. */
const MAX_READ_ITEMS = 32;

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

export type TemplateOverrides = Partial<DocumentTemplateConfig>;

export interface TemplateItem {
  id: string;
  name: string;
  kind: TemplateKind;
  /** The starter this template was created from; `overrides` are differences against it. */
  basePreset: PresetId;
  overrides: TemplateOverrides;
  /** The `pdf_layout` this template implies, when it sets one; absent leaves the document's own layout alone. */
  pdfLayout?: string;
  updatedAt: string;
  /** 2D Modular Block AST layout schema */
  layoutSchemaV2?: TemplateLayoutSchema;
}

export interface TemplateLibrary {
  v: 1;
  defaultByKind: {
    quote?: string | null;
    invoice?: string | null;
    letter?: string | null;
  };
  items: TemplateItem[];
}

export type TemplateError =
  | "limit"
  | "size"
  | "name"
  | "duplicate-name"
  | "not-found"
  | "kind-mismatch";

export type LibraryResult =
  | { ok: true; library: TemplateLibrary }
  | { ok: false; error: TemplateError; message: string };

export const TOO_LARGE_MESSAGE =
  "Your templates are too large to save: delete a template or shorten text.";

/* ---------------------------------------------------------------- starters */

export interface Starter {
  id: PresetId;
  name: string;
  description: string;
  icon: string;
  readOnly: true;
  /** The `pdf_layout` this starter selects; `null` leaves the document's layout as it is. */
  pdfLayout: string | null;
}

const STARTER_TEXT: Record<PresetId, { name: string; description: string }> = {
  classic_corporate: {
    name: "Classic Corporate",
    description:
      "Formal layout with navy accents, boxed totals and a signature line.",
  },
  construction_subcontractor: {
    name: "Subcontracting & BOQ",
    description: "Dense table with signature and stamp, for contractors.",
  },
  modern_agency: {
    name: "Modern Agency",
    description: "Airy layout with teal accents, a light table and plain totals.",
  },
  clean_minimal: {
    name: "Clean Minimal",
    description: "Grey accents, a borderless table and plain totals.",
  },
  letterhead: {
    name: "Official Letterhead",
    description:
      "Hides the logo and contact details so your uploaded letterhead carries them.",
  },
};

/** The five built-in starting points, read-only: a starter is never edited, a template is made from it. */
export const STARTERS: readonly Starter[] = PRESET_IDS.map((id) => ({
  id,
  name: STARTER_TEXT[id].name,
  description: STARTER_TEXT[id].description,
  icon: TEMPLATE_PRESETS.find((p) => p.id === id)?.icon ?? "FileText",
  readOnly: true as const,
  pdfLayout: presetPdfLayout(id) ?? null,
}));

export function starterById(id: string): Starter | undefined {
  return STARTERS.find((s) => s.id === id);
}

/** Complete design of a starter for a kind (never null for a known id). */
function baseConfig(id: PresetId, kind: TemplateKind): DocumentTemplateConfig {
  return (
    presetConfig(id, kind) ?? {
      ...DEFAULT_TEMPLATE_CONFIG,
      blockOrder: [...DEFAULT_BLOCK_ORDER],
      hiddenBlocks: [],
    }
  );
}

/* ------------------------------------------------------------ field schemas */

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

/** One validator per config key, so one bad stored value drops only that value, never the template. */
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
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Keeps every valid known key and every unknown key (a newer client may have written it); drops invalid known keys. */
function sanitizeOverrides(raw: unknown): TemplateOverrides {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null) continue;
    if (key === "__proto__" || key === "constructor" || key === "prototype")
      continue;
    const schema = (FIELD_SCHEMAS as Record<string, z.ZodType | undefined>)[key];
    if (!schema) {
      out[key] = clone(value);
      continue;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) out[key] = parsed.data;
  }
  return out as TemplateOverrides;
}

/* --------------------------------------------------------------- read/write */

export function emptyLibrary(): TemplateLibrary {
  return { v: 1, defaultByKind: {}, items: [] };
}

function readItem(raw: unknown): TemplateItem | null {
  if (!isRecord(raw)) return null;
  const { id, name, kind, basePreset } = raw;
  if (typeof id !== "string" || !id.trim() || id.length > 64) return null;
  if (typeof name !== "string" || !name.trim()) return null;
  if (!isTemplateKind(kind)) return null;
  if (!isPresetId(basePreset)) return null;
  const item: TemplateItem = {
    id,
    name: name.trim().slice(0, TEMPLATE_TEXT_LIMITS.name),
    kind,
    basePreset,
    overrides: sanitizeOverrides(raw.overrides),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
  if (isPdfLayoutId(raw.pdfLayout)) item.pdfLayout = raw.pdfLayout;
  if (isRecord(raw.layoutSchemaV2)) {
    const parsed = templateLayoutSchemaValidator.safeParse(raw.layoutSchemaV2);
    if (parsed.success) {
      item.layoutSchemaV2 = parsed.data;
    }
  }
  return item;
}

/** Drops a default that points at nothing, or at a template of the other kind. */
function normalizeDefaults(
  items: readonly TemplateItem[],
  raw: unknown,
): TemplateLibrary["defaultByKind"] {
  const out: TemplateLibrary["defaultByKind"] = {};
  if (!isRecord(raw)) return out;
  for (const kind of TEMPLATE_KINDS) {
    const id = raw[kind];
    if (typeof id === "string" && items.some((i) => i.id === id && i.kind === kind))
      out[kind] = id;
  }
  return out;
}

/**
 * Reads the library out of the organization `meta_json`. Never throws: a missing key, a wrong version or garbage reads
 * as an empty library, and one broken template is skipped without losing the others.
 */
export function readLibrary(orgMeta: unknown): TemplateLibrary {
  const raw = isRecord(orgMeta) ? orgMeta[LIBRARY_KEY] : undefined;
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.items))
    return emptyLibrary();
  const items: TemplateItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw.items) {
    if (items.length >= MAX_READ_ITEMS) break;
    const item = readItem(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return { v: 1, defaultByKind: normalizeDefaults(items, raw.defaultByKind), items };
}

/**
 * The new organization `meta_json` with the library written in. Every other key of `orgMeta` is kept as it is, so the
 * result is safe to send as the whole `meta_json` of the organization update.
 */
export function writeLibrary(
  orgMeta: unknown,
  library: TemplateLibrary,
): Record<string, unknown> {
  return {
    ...(isRecord(orgMeta) ? orgMeta : {}),
    [LIBRARY_KEY]: {
      v: 1,
      defaultByKind: { ...library.defaultByKind },
      items: library.items.map((item) => ({
        ...item,
        overrides: clone(item.overrides),
        layoutSchemaV2: item.layoutSchemaV2 ? clone(item.layoutSchemaV2) : undefined,
      })),
    },
  };
}

/* ------------------------------------------------------------ size budget */

export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** Serialized size of the library alone. */
export function libraryBytes(library: TemplateLibrary): number {
  return jsonBytes(writeLibrary({}, library)[LIBRARY_KEY]);
}

export interface UsageHint {
  /** Serialized size of the whole organization `meta_json` as it would be saved. */
  used: number;
  /** The backend cap for that whole value. */
  limit: number;
  nearLimit: boolean;
}

export function usageHint(
  library: TemplateLibrary,
  orgMeta: unknown,
): UsageHint {
  const used = jsonBytes(writeLibrary(orgMeta, library));
  return { used, limit: META_CAP_BYTES, nearLimit: used >= META_WARN_BYTES };
}

function fail(error: TemplateError, message: string): LibraryResult {
  return { ok: false, error, message };
}

function fits(library: TemplateLibrary, orgMeta: unknown): boolean {
  return jsonBytes(writeLibrary(orgMeta, library)) <= META_BUDGET_BYTES;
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
  return library.items.some(
    (i) => i.kind === kind && i.id !== exceptId && i.name.toLowerCase() === key,
  );
}

function newId(): string {
  return crypto.randomUUID();
}

export interface CreateOptions {
  overrides?: TemplateOverrides;
  pdfLayout?: string | null;
  id?: string;
  now?: string;
}

/** A new template from a starter. Not yet in a library: pass it to `addTemplate`. */
export function createTemplate(
  name: string,
  kind: TemplateKind,
  basePreset: PresetId,
  options: CreateOptions = {},
): TemplateItem {
  const layout =
    options.pdfLayout === undefined
      ? presetPdfLayout(basePreset)
      : options.pdfLayout;
  const item: TemplateItem = {
    id: options.id ?? newId(),
    name: cleanName(name),
    kind,
    basePreset,
    overrides: sanitizeOverrides(options.overrides),
    updatedAt: options.now ?? new Date().toISOString(),
  };
  if (isPdfLayoutId(layout)) item.pdfLayout = layout;
  return item;
}

/** A copy with a free name ("Name copy", "Name copy 2" ...) in the same kind. Not yet in a library. */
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

/** Adds a template. Refused (never thrown) past `MAX_TEMPLATES`, for an empty or taken name, or when the whole `meta_json` would pass ~14 KB. */
export function addTemplate(
  library: TemplateLibrary,
  item: TemplateItem,
  orgMeta: unknown,
): LibraryResult {
  if (library.items.length >= MAX_TEMPLATES)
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
  if (!fits(next, orgMeta)) return fail("size", TOO_LARGE_MESSAGE);
  return { ok: true, library: next };
}

export interface TemplatePatch {
  name?: string;
  /** The full design to store; only its differences against the starter are kept. */
  config?: DocumentTemplateConfig;
  pdfLayout?: string | null;
  layoutSchemaV2?: TemplateLayoutSchema;
}

/** Changes one template (name, design, layout). Existing documents are not touched: they hold their own copy. */
export function updateTemplate(
  library: TemplateLibrary,
  id: string,
  patch: TemplatePatch,
  orgMeta: unknown,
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
  if (patch.config)
    next.overrides = sanitizeOverrides(
      diffAgainstPreset(patch.config, current.basePreset, current.kind),
    );
  if (patch.layoutSchemaV2 !== undefined) {
    next.layoutSchemaV2 = clone(patch.layoutSchemaV2);
  }
  if (patch.pdfLayout !== undefined) {
    if (isPdfLayoutId(patch.pdfLayout)) next.pdfLayout = patch.pdfLayout;
    else delete next.pdfLayout;
  }
  const lib: TemplateLibrary = {
    ...library,
    items: library.items.map((i) => (i.id === id ? next : i)),
  };
  if (!fits(lib, orgMeta) && jsonBytes(lib) > jsonBytes(library))
    return fail("size", TOO_LARGE_MESSAGE);
  return { ok: true, library: lib };
}

export function renameTemplate(
  library: TemplateLibrary,
  id: string,
  name: string,
  now: string = new Date().toISOString(),
): LibraryResult {
  // A rename changes the size by at most 60 bytes: no budget check needed, so a full library can still be renamed.
  return updateTemplate(library, id, { name }, {}, now);
}

/** Removes a template and any default that pointed at it. */
export function deleteTemplate(
  library: TemplateLibrary,
  id: string,
): TemplateLibrary {
  const items = library.items.filter((i) => i.id !== id);
  return {
    ...library,
    items,
    defaultByKind: normalizeDefaults(items, library.defaultByKind),
  };
}

/** Sets (or, with `null`, clears) the template a NEW document of this kind starts from. */
export function setDefault(
  library: TemplateLibrary,
  kind: TemplateKind,
  id: string | null,
): LibraryResult {
  const defaultByKind = { ...library.defaultByKind };
  if (id === null) {
    delete defaultByKind[kind];
    return { ok: true, library: { ...library, defaultByKind } };
  }
  const item = library.items.find((i) => i.id === id);
  if (!item) return fail("not-found", "This template no longer exists.");
  if (item.kind !== kind)
    return fail("kind-mismatch", "This template is for the other document type.");
  defaultByKind[kind] = id;
  return { ok: true, library: { ...library, defaultByKind } };
}

/* ------------------------------------------------------- resolve and diff */

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The full design of a template: its starter with the stored differences applied. */
export function resolveTemplateConfig(item: TemplateItem): DocumentTemplateConfig {
  return {
    ...baseConfig(item.basePreset, item.kind),
    ...clone(item.overrides),
  };
}

/**
 * The keys of `config` that differ from the starter. Keys with no value are skipped; unknown keys are kept.
 * Round trip: `{ ...baseConfig, ...diffAgainstPreset(c) }` equals `c` for every complete config.
 */
export function diffAgainstPreset(
  config: DocumentTemplateConfig,
  basePreset: PresetId,
  kind: TemplateKind,
): TemplateOverrides {
  const base = baseConfig(basePreset, kind) as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined || value === null) continue;
    if (!same(value, base[key])) out[key] = clone(value);
  }
  return out as TemplateOverrides;
}

/* ------------------------------------------------------------ applying */

/** What a new or restyled document takes from a template. `config` is a full copy; nothing links back to the template. */
export interface AppliedTemplate {
  config: DocumentTemplateConfig;
  /** `null` leaves the document's `pdf_layout` as it is. */
  pdfLayout: string | null;
  /** Library template id, shown on the document ("started from ..."); `null` for a starter. Display only. */
  templateRef: string | null;
}

export function applyTemplateToDocument(
  source: TemplateItem | Starter,
  kind: TemplateKind,
): AppliedTemplate {
  if ("overrides" in source)
    return {
      config: resolveTemplateConfig(source),
      pdfLayout: source.pdfLayout ?? null,
      templateRef: source.id,
    };
  return {
    config: baseConfig(source.id, kind),
    pdfLayout: source.pdfLayout,
    templateRef: null,
  };
}

/** The organization fields the starting template depends on (an `Organization` fits). */
export interface TemplateOrg {
  meta_json?: unknown;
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
  /** Where the design came from: the organization's default template, or today's plain defaults. */
  source: "library" | "plain";
}

/**
 * The template a NEW document starts from.
 * - The organization's default template for the kind, when it set one.
 * - Otherwise exactly today's behaviour: the plain default design (organization brand colour) and the organization's
 *   `default_pdf_template` as the page layout. `source: "plain"` tells the editor it may keep storing no design at all.
 */
export function resolveInitialTemplate(
  org: TemplateOrg,
  kind: TemplateKind,
): InitialTemplate {
  const library = readLibrary(org.meta_json);
  const id = library.defaultByKind[kind];
  const item = id ? library.items.find((i) => i.id === id && i.kind === kind) : undefined;
  if (item) {
    const applied = applyTemplateToDocument(item, kind);
    return {
      ...applied,
      pdfLayout: applied.pdfLayout ?? orgDefaultLayout(org),
      source: "library",
    };
  }
  return {
    config: getTemplateConfig(null, org as unknown as Organization, kind),
    pdfLayout: orgDefaultLayout(org),
    templateRef: null,
    source: "plain",
  };
}
