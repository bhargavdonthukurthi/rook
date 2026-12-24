import { useState, useSyncExternalStore } from "react";
import type { Column, RowData, VisibilityState } from "@tanstack/react-table";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /** Semantic role used by the shared operational layout; never a pixel width. */
    listingKind?: ListingColumnKind;
  }
}

export type OperationalTableScope = {
  userId: string | number | null | undefined;
  orgId: string | number | null | undefined;
  tableId: string;
  /** Optional variant within the table; desktop/mobile are always isolated. */
  profile?: string;
};

export type ListingColumn = {
  id: string;
  label: string;
  required: boolean;
  visible: boolean;
  /** Selection/actions are structural, never offered as business fields in the editor. */
  internal: boolean;
  kind: ListingColumnKind;
  width: number;
  min: number;
  max: number;
};
export type ListingPreferences = {
  schemaVersion: 1;
  columnOrder: string[];
  columnVisibility: Record<string, boolean>;
  /** @deprecated Ignored; kept only so older persisted preferences can be read safely. */
  columnWidths?: Record<string, number>;
  pinnedColumns: string[];
};

const query = "(width < 768px)";
const mobileSnapshot = () => window.matchMedia?.(query)?.matches ?? false;
const desktop = () => false;
function subscribe(notify: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener("change", notify);
  return () => media?.removeEventListener("change", notify);
}

/** Shared operational mobile breakpoint (`width < 768px`), matching `useListingPreferences`. */
export function useListingMobile(): boolean {
  return useSyncExternalStore(subscribe, mobileSnapshot, desktop);
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const identifier = (value: unknown) =>
  (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
  (typeof value === "string" && value.trim().length > 0);

function storageKey(scope: OperationalTableScope, mobile: boolean) {
  if (![scope.userId, scope.orgId, scope.tableId].every(identifier)) return null;
  try {
    const identity = [scope.userId, scope.orgId, scope.tableId]
      .map((part) => encodeURIComponent(String(part))).join(":");
    const variant = scope.profile ? `${encodeURIComponent(scope.profile)}:` : "";
    return `solohq:table-prefs:v1:${identity}:${variant}${mobile ? "mobile" : "desktop"}`;
  } catch {
    return null;
  }
}

type PreferenceSnapshot = { value: unknown; visitOnly: boolean };

function load(key: string | null): PreferenceSnapshot {
  const empty = { value: null, visitOnly: false };
  if (!key) return empty;
  let json: string | null;
  try {
    json = window.localStorage.getItem(key);
  } catch {
    return { value: null, visitOnly: true };
  }
  try {
    return json && json.length <= 65536 ? { value: JSON.parse(json), visitOnly: false } : empty;
  } catch {
    return empty;
  }
}

export function useListingPreferences(scope: OperationalTableScope) {
  const mobile = useSyncExternalStore(subscribe, mobileSnapshot, desktop);
  const key = storageKey(scope, mobile);
  // A blocked/missing identity must not inherit another table's in-memory choices either.
  const boundary = JSON.stringify([scope.userId, scope.orgId, scope.tableId, scope.profile, mobile]);
  const [profiles, setProfiles] = useState<Record<string, PreferenceSnapshot>>(() => ({
    [boundary]: load(key),
  }));
  let snapshot = profiles[boundary];
  if (!snapshot) {
    snapshot = load(key);
    setProfiles({ ...profiles, [boundary]: snapshot });
  }
  function apply(next: ListingPreferences | null) {
    let visitOnly = !key;
    try {
      if (key) {
        const serialized = next ? JSON.stringify(next) : null;
        if (serialized === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, serialized);
        visitOnly = window.localStorage.getItem(key) !== serialized;
      }
    } catch {
      visitOnly = true;
    }
    setProfiles((previous) => ({ ...previous, [boundary]: { value: next, visitOnly } }));
  }
  return { mobile, boundary, ...snapshot, apply };
}
export type ListingController = ReturnType<typeof useListingPreferences>;

export type ListingColumnKind =
  | "selection"
  | "actions"
  | "actions-inline"
  | "identity"
  | "text"
  | "date"
  | "currency"
  | "status"
  | "reference"
  | "default";

/**
 * Explicit `meta.listingKind` is authoritative. The heuristic remains only for columns that
 * predate the metadata and keeps legacy callers working without page-specific width patches.
 */
export function listingColumnKind<T>(column: Column<T, unknown>): ListingColumnKind {
  const { id, columnDef: def } = column;
  if (id === "selection") return "selection";
  if (def.meta?.listingKind) return def.meta.listingKind;
  if (id === "actions" || def.meta?.cellClassName?.includes("data-table-actions-cell")) return "actions";
  const label = typeof def.header === "string" ? def.header : def.meta?.mobileLabel ?? id;
  const descriptor = `${id} ${label}`.toLowerCase();
  if (def.meta?.align === "right") return "currency";
  if (/\b(date|due|issue|start|end|created|updated|submitted|paid)\b/.test(descriptor)) return "date";
  if (/\b(status|state|type|role|category|unit|currency)\b/.test(descriptor)) return "status";
  if (/\b(reference|ref|number|code|identifier|id)\b/.test(descriptor)) return "reference";
  if (def.meta?.cellClassName?.includes("data-table-col-text")) return "text";
  return "default";
}

function humanLabel(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function listingColumns<T>(
  columns: Column<T, unknown>[],
  visibility: VisibilityState | undefined,
  mobile: boolean,
): ListingColumn[] {
  const leaves = columns.filter((column) => column.columns.length === 0);
  const primary = leaves.find((c) => c.id !== "selection" && c.id !== "actions");
  return leaves.map((column) => {
    const { id, columnDef: def } = column;
    const kind = listingColumnKind(column);
    const selection = kind === "selection";
    const actions = kind === "actions" || kind === "actions-inline";
    const required = column === primary || !column.getCanHide() || selection || !!actions;
    const rawLabel = typeof def.header === "string" ? def.header : def.meta?.mobileLabel ?? id;
    const label = rawLabel === id ? humanLabel(id) : rawLabel;
    return {
      id, required, kind,
      internal: selection || actions,
      // Width metadata is retained only for legacy preference parsing compatibility.
      min: selection ? 36 : actions ? 40 : 80,
      max: selection ? 48 : actions ? 200 : 960,
      label: selection ? "Selection" : label,
      visible: required || ((visibility?.[id] ?? true) && !(mobile && def.meta?.mobileHidden)),
      width: selection ? 40 : actions ? 44 : 120,
    };
  });
}

/** Project untrusted storage onto the current authorized definitions, never the other way round. */
export function reconcileListing(columns: ListingColumn[], raw: unknown): ListingPreferences {
  const stored: Record<string, unknown> = record(raw) && raw.schemaVersion === 1 ? raw : {};
  const visibility: Record<string, unknown> = record(stored.columnVisibility) ? stored.columnVisibility : {};
  const ids = columns.map((col) => col.id);
  const known = new Set(ids);
  const fixedStart = ids.filter((id): id is string => id === "selection");
  const fixedEnd = ids.filter((id): id is string => id === "actions");
  const fixed = new Set<string>([...fixedStart, ...fixedEnd]);
  const middleIds = ids.filter((id) => !fixed.has(id));
  const order = Array.isArray(stored.columnOrder)
    ? stored.columnOrder.filter(
        (id): id is string => typeof id === "string" && known.has(id) && !fixed.has(id),
      )
    : [];
  const mergedMiddle = [...new Set([...order, ...middleIds])];
  return {
    schemaVersion: 1,
    columnOrder: [...fixedStart, ...mergedMiddle, ...fixedEnd],
    columnVisibility: Object.fromEntries(columns.map((c) => {
      const visible = visibility[c.id];
      return [c.id, c.required || (typeof visible === "boolean" ? visible : c.visible)];
    })),
    // Manual widths are intentionally ignored; DataTable computes widths automatically.
    // Pinning is deliberately unsupported: rearranged sticky cells can overlap.
    pinnedColumns: [],
  };
}
