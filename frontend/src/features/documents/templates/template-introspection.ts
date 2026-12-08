import {
  extractTemplateVariableKeys,
  templateRequiresWorkerPii,
} from "./variables";
import type {
  CustomFieldDef,
  CustomTableBlock,
  TemplateLayoutSchema,
} from "./types/template-schema";

export interface TemplateInputRequirements {
  hasRosterTable: boolean;
  needsWorkerPii: boolean;
  needsClient: boolean;
  needsProject: boolean;
  needsEmployee: boolean;
  customFields: CustomFieldDef[];
  fillableTables: CustomTableBlock[];
}

const RESERVED_CUSTOM_KEYS = new Set(["1", "2", "3", "field_name"]);

function humanizeSlug(slug: string): string {
  const words = slug.split("_").filter(Boolean);
  if (words.length === 0) return slug;
  return words
    .map((w, idx) =>
      idx === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w,
    )
    .join(" ");
}

/**
 * Inspects a `TemplateLayoutSchema` to determine which domain inputs, worker rosters,
 * custom fields, and per-document fillable tables a composer/generator should prompt for.
 */
export function introspectTemplateInputs(
  schema: TemplateLayoutSchema | null | undefined,
): TemplateInputRequirements {
  if (!schema) {
    return {
      hasRosterTable: false,
      needsWorkerPii: false,
      needsClient: false,
      needsProject: false,
      needsEmployee: false,
      customFields: [],
      fillableTables: [],
    };
  }

  let hasRosterTable = false;
  let hasClientPartyCard = false;
  const fillableTables: CustomTableBlock[] = [];

  for (const row of schema.rows) {
    if (row.visible === false) continue;
    for (const col of row.columns) {
      if (col.block.type === "roster_table") hasRosterTable = true;
      if (col.block.type === "party_card" && col.block.partyType === "client") {
        hasClientPartyCard = true;
      }
      if (
        col.block.type === "custom_table" &&
        col.block.fillMode === "per_document"
      ) {
        fillableTables.push(col.block);
      }
    }
  }

  const keys = extractTemplateVariableKeys(schema);
  const needsClient =
    hasClientPartyCard || keys.some((k) => k.startsWith("client."));
  const needsProject = keys.some((k) => k.startsWith("project."));
  const needsEmployee =
    hasRosterTable || keys.some((k) => k.startsWith("employee."));
  const needsWorkerPii = templateRequiresWorkerPii(schema);

  const byKey = new Map<string, CustomFieldDef>();
  for (const field of schema.customFields ?? []) {
    if (!field.key || byKey.has(field.key)) continue;
    byKey.set(field.key, field);
  }
  for (const key of keys) {
    if (!key.startsWith("custom.")) continue;
    const slug = key.slice("custom.".length);
    if (!slug || RESERVED_CUSTOM_KEYS.has(slug) || byKey.has(slug)) continue;
    if (!/^[a-z0-9_]+$/.test(slug)) continue;
    byKey.set(slug, {
      key: slug,
      label: humanizeSlug(slug),
      type: "text",
    });
  }

  return {
    hasRosterTable,
    needsWorkerPii,
    needsClient,
    needsProject,
    needsEmployee,
    customFields: [...byKey.values()],
    fillableTables,
  };
}
