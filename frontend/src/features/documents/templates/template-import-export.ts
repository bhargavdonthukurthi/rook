import {
  TEMPLATE_TEXT_LIMITS,
  isTemplateKind,
  readTemplate,
  templateBody,
  type TemplateItem,
  type TemplateKind,
  type TemplateLibrary,
} from "./template-model";
import { nameTaken } from "./template-names";
import type { TemplateLayoutSchema } from "./types/template-schema";

/**
 * A template as a file, so a design can be kept, shared or copied to another organization:
 * `{ format: "rook-template", version: 1, kind, name, schema, legacy: null, pdfLayout }`.
 *
 * The file holds the design only. It has no template id, no organization id, no logo or other picture address, no
 * sample rows and no person: an import always makes a NEW template with a new id in the organization that opens it.
 */
export const TEMPLATE_FILE_FORMAT = "rook-template";
export const TEMPLATE_FILE_VERSION = 1;
/** The backend stores a design up to 64 KB; the file adds a small wrapper (format, kind, name), so it may be a little larger. */
export const MAX_TEMPLATE_FILE_BYTES = 64 * 1024 + 1024;

export interface TemplateFile {
  format: typeof TEMPLATE_FILE_FORMAT;
  version: typeof TEMPLATE_FILE_VERSION;
  kind: TemplateKind;
  name: string;
  schema: TemplateLayoutSchema;
  legacy: null;
  pdfLayout: string | null;
  /** The template's category (a label such as a letter type); left out of the file when it has none. */
  category?: string;
}

/** The backend's rule for a category: 1 to 40 characters of letters, digits, underscore and dash. */
const CATEGORY = /^[A-Za-z0-9_-]{1,40}$/;

/** The file content of an own template (the design without the sample rows of its tables, which only fill the editor canvas). */
export function templateToFile(
  item: TemplateItem & { category?: string | null },
): TemplateFile {
  const body = templateBody(item);
  return {
    format: TEMPLATE_FILE_FORMAT,
    version: TEMPLATE_FILE_VERSION,
    kind: item.kind,
    name: item.name,
    schema: body.schema,
    legacy: null,
    pdfLayout: body.pdf_layout,
    ...(item.category && CATEGORY.test(item.category)
      ? { category: item.category }
      : {}),
  };
}

/** The file as a Blob. Compact JSON, so a design near the size limit still fits the file limit. */
export function templateFileBlob(
  item: TemplateItem & { category?: string | null },
): Blob {
  return new Blob([JSON.stringify(templateToFile(item))], {
    type: "application/json",
  });
}

/** `<name>.rook-template.json`; characters a file system refuses are dropped, a name with nothing left becomes "template". */
export function templateFileName(name: string): string {
  const stem =
    name
      // eslint-disable-next-line no-control-regex -- control characters are exactly what a file name must not hold
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+/, "")
      .slice(0, 80)
      .trim() || "template";
  return `${stem}.rook-template.json`;
}

export type ParsedTemplateFile =
  | {
      ok: true;
      kind: TemplateKind;
      name: string;
      layoutSchemaV2: TemplateLayoutSchema;
      pdfLayout: string | null;
      /** `null` when the file has none or an invalid one. */
      category: string | null;
    }
  | { ok: false; message: string };

const refuse = (message: string): ParsedTemplateFile => ({ ok: false, message });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads the text of a template file. Never throws: anything that is not a usable template file is refused with a plain
 * message. The design is checked by the same reader the library uses (`readTemplate`), so an import can never hold a
 * design the gallery or the editor could not open.
 */
export function parseTemplateFile(
  text: string,
  size: number = new TextEncoder().encode(text).length,
): ParsedTemplateFile {
  if (size > MAX_TEMPLATE_FILE_BYTES)
    return refuse("This file is too large to be a template (the limit is 64 KB).");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return refuse("This is not a Rook template file.");
  }
  if (!isRecord(raw) || raw.format !== TEMPLATE_FILE_FORMAT)
    return refuse("This is not a Rook template file.");
  if (raw.version !== TEMPLATE_FILE_VERSION)
    return refuse(
      typeof raw.version === "number" && raw.version > TEMPLATE_FILE_VERSION
        ? "This template file was made by a newer version of Rook and cannot be imported here."
        : "This template file has a version that cannot be imported.",
    );
  if (!isTemplateKind(raw.kind))
    return refuse("This template file is for a document type Rook does not know.");
  if (typeof raw.name !== "string" || !raw.name.trim())
    return refuse("This template file has no name.");
  const item = readTemplate({
    id: "imported",
    name: raw.name,
    kind: raw.kind,
    layoutSchemaV2: raw.schema,
    pdfLayout: typeof raw.pdfLayout === "string" ? raw.pdfLayout : undefined,
  });
  if (!item) return refuse("The design in this file could not be read.");
  return {
    ok: true,
    kind: item.kind,
    name: item.name,
    layoutSchemaV2: item.layoutSchemaV2,
    pdfLayout: item.pdfLayout ?? null,
    category:
      typeof raw.category === "string" && CATEGORY.test(raw.category)
        ? raw.category
        : null,
  };
}

/**
 * The name an imported template gets: its own name when that is free in the kind, otherwise the first free
 * "Name (imported)", "Name (imported 2)" ...
 */
export function importedName(
  name: string,
  kind: TemplateKind,
  library: TemplateLibrary,
): string {
  const base = name.trim().slice(0, TEMPLATE_TEXT_LIMITS.name).trimEnd();
  if (!nameTaken(library, kind, base)) return base;
  const nameFor = (n: number) => {
    const tail = n === 1 ? " (imported)" : ` (imported ${n})`;
    return (
      base.slice(0, TEMPLATE_TEXT_LIMITS.name - tail.length).trimEnd() + tail
    );
  };
  let n = 1;
  while (nameTaken(library, kind, nameFor(n)) && n < 100) n += 1;
  return nameFor(n);
}
