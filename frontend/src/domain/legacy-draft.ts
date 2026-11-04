import { z } from "zod";
import { draftFromJson } from "./document";
import { dateOnly } from "./dates";
import type { DraftEntry, DraftScope, DraftStorage } from "./draft-store";
export const flutterDraftKey = (scope: DraftScope) =>
  `flutter.${scope.kind}_draft:${scope.orgId}:${scope.documentId ?? "new"}`;
export type FlutterRecovery =
  | { status: "ready"; entry: DraftEntry }
  | {
      status:
        "unconfirmed" | "inactive" | "missing" | "corrupt" | "unavailable";
    };
const envelope = z.object({
  saved_at: z.iso.datetime(),
  base_updated_at: z.string().nullable(),
  doc: z.record(z.string(), z.unknown()),
});
function legacyDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.test(
      value,
    )
  )
    throw Error("Invalid legacy calendar date");
  return dateOnly(value.slice(0, 10));
}
/** Explicit local-file-style import. The old format has no account identity; attestation is not authentication. */
export function readFlutterDraft(
  storage: Pick<DraftStorage, "getItem"> | null,
  scope: DraftScope,
  attested: boolean,
  current: () => boolean,
): FlutterRecovery {
  if (!current() || scope.workflowSource) return { status: "inactive" };
  if (!attested) return { status: "unconfirmed" };
  if (!storage) return { status: "unavailable" };
  let raw: string | null;
  try {
    raw = storage.getItem(flutterDraftKey(scope));
  } catch {
    return { status: "unavailable" };
  }
  if (raw === null) return { status: "missing" };
  if (raw.length > 1_048_576) return { status: "corrupt" };
  try {
    const string = z.string().parse(JSON.parse(raw));
    const parsed = envelope.parse(JSON.parse(string));
    const doc = { ...parsed.doc };
    if (
      doc.org_id !== scope.orgId ||
      doc.id !== scope.documentId ||
      doc.kind !== scope.kind
    )
      throw Error("Foreign draft");
    if (!Array.isArray(doc.items) || doc.items.length > 1000)
      throw Error("Invalid items");
    z.array(
      z.object({
        description: z.string(),
        quantity: z.number().finite(),
        unit_price: z.number().finite(),
        type: z.enum(["standard", "flatFee", "descriptionOnly"]),
      }),
    ).parse(doc.items);
    for (const key of ["issue_date", "due_date", "retention_release_date"])
      doc[key] = legacyDate(doc[key]);
    const draft = draftFromJson(doc);
    for (const table of [draft.customTable, ...(draft.additionalTables ?? [])])
      if (table) {
        if (
          table.headers.length > 100 ||
          table.rows.length > 1000 ||
          table.rows.some((row) => row.length !== table.headers.length)
        )
          throw Error("Invalid table bounds");
        for (const index of [
          table.amountColumnIndex,
          table.quantityColumnIndex,
          table.rateColumnIndex,
        ])
          if (index !== null && (index < 0 || index >= table.headers.length))
            throw Error("Invalid table index");
      }
    if (!current()) return { status: "inactive" };
    return {
      status: "ready",
      entry: {
        savedAt: parsed.saved_at,
        baseUpdatedAt: parsed.base_updated_at,
        draft,
      },
    };
  } catch {
    return { status: "corrupt" };
  }
}
