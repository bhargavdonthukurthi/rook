import { z } from "zod";
import {
  draftFromJson,
  draftToJson,
  documentDraft,
  type DocumentDraft,
} from "./document";
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** Getter denial is separate from method denial. Never share an in-memory draft fallback. */
export function browserDraftStorage(): DraftStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
export type DraftScope = Readonly<{
  userId: number;
  orgId: number;
  kind: "invoice" | "quote";
  documentId: number | null;
  workflowSource?: string;
}>;
const scopeSchema = z.object({
  userId: z.number().int().positive().safe(),
  orgId: z.number().int().positive().safe(),
  kind: z.enum(["invoice", "quote"]),
  documentId: z.number().int().positive().safe().nullable(),
  workflowSource: z
    .string()
    .regex(/^(quote|milestone|retention):[1-9][0-9]*$/)
    .optional(),
});
// Raw date and numeric text supplements the typed draft while someone is still typing.
const rawInputSchema = z.object({
  issueDate: z.string(), dueDate: z.string(), retentionReleaseDate: z.string(), currencyCode: z.string(),
  taxPercent: z.string(), retentionPercent: z.string(), discountValue: z.string(),
  shippingCharges: z.string(), adjustment: z.string(), roundOff: z.string(),
  postTaxAdjustments: z.array(z.object({ label: z.string(), type: z.enum(["fixed", "percent"]), value: z.string() })).optional(),
  items: z.array(z.object({
    quantity: z.string(), unitPrice: z.string(), taxRate: z.string().optional(), discountPercent: z.string().optional(),
  })),
});
export type DraftRawInput = z.infer<typeof rawInputSchema>;

const envelopeSchema = z.object({
  version: z.literal(1),
  scope: scopeSchema,
  saved_at: z.iso.datetime(),
  base_updated_at: z.string().nullable(),
  doc: z.unknown(),
  raw_input: rawInputSchema.optional(),
});
export function draftKey(scope: DraftScope): string {
  const s = scopeSchema.parse(scope);
  return `solohq.draft.v1:${s.userId}:${s.orgId}:${s.kind}:${s.documentId ?? "new"}${s.workflowSource ? `:source:${s.workflowSource}` : ""}`;
}
export type DraftEntry = Readonly<{
  savedAt: string;
  baseUpdatedAt: string | null;
  draft: DocumentDraft;
  rawInput?: DraftRawInput;
}>;
export type DraftRecovery =
  | { status: "ready" | "stale"; entry: DraftEntry }
  | { status: "missing" | "corrupt" | "unavailable" | "inactive" };
/** Identity guard is required: an old editor/store cannot read or persist PII after logout/switch. */
export class DraftStore {
  readonly #scope: DraftScope;
  readonly #key: string;
  constructor(
    private readonly storage: DraftStorage | null,
    scope: DraftScope,
    private readonly isCurrent: () => boolean,
  ) {
    this.#scope = Object.freeze(scopeSchema.parse(scope));
    this.#key = draftKey(this.#scope);
  }
  private compatible(d: DocumentDraft): boolean {
    return (
      d.orgId === this.#scope.orgId &&
      d.kind === this.#scope.kind &&
      d.id === this.#scope.documentId
    );
  }
  save(
    value: DocumentDraft,
    baseUpdatedAt: string | null,
    now = new Date(),
    rawInput?: DraftRawInput,
  ): boolean {
    if (!this.isCurrent() || !this.storage) return false;
    try {
      const draft = documentDraft(value);
      if (!this.compatible(draft)) return false;
      this.storage.setItem(
        this.#key,
        JSON.stringify({
          version: 1,
          scope: this.#scope,
          saved_at: now.toISOString(),
          base_updated_at: baseUpdatedAt,
          doc: draftToJson(draft),
          ...(rawInput ? { raw_input: rawInputSchema.parse(rawInput) } : {}),
        }),
      );
      return true;
    } catch {
      return false;
    }
  }
  load(serverUpdatedAt: string | null): DraftRecovery {
    if (!this.isCurrent()) return { status: "inactive" };
    if (!this.storage) return { status: "unavailable" };
    let raw: string | null;
    try {
      raw = this.storage.getItem(this.#key);
    } catch {
      return { status: "unavailable" };
    }
    if (raw === null) return { status: "missing" };
    try {
      const envelope = envelopeSchema.parse(JSON.parse(raw));
      if (draftKey(envelope.scope) !== this.#key) return { status: "corrupt" };
      const draft = draftFromJson(envelope.doc);
      if (!this.compatible(draft)) return { status: "corrupt" };
      return {
        status:
          envelope.base_updated_at === serverUpdatedAt ? "ready" : "stale",
        entry: {
          savedAt: envelope.saved_at,
          baseUpdatedAt: envelope.base_updated_at,
          draft,
          rawInput: envelope.raw_input,
        },
      };
    } catch {
      return { status: "corrupt" };
    }
  }
  clear(): boolean {
    if (!this.isCurrent() || !this.storage) return false;
    try {
      this.storage.removeItem(this.#key);
      return true;
    } catch {
      return false;
    }
  }
}
