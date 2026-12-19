import { useState, useSyncExternalStore } from "react";
import type { Column, VisibilityState } from "@tanstack/react-table";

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
  width: number;
  min: number;
  max: number;
};
export type ListingPreferences = {
  schemaVersion: 1;
  columnOrder: string[];
  columnVisibility: Record<string, boolean>;
  columnWidths: Record<string, number>;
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
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(n)));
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

export function listingColumns<T>(
  columns: Column<T, unknown>[],
  visibility: VisibilityState | undefined,
  mobile: boolean,
): ListingColumn[] {
  const leaves = columns.filter((column) => column.columns.length === 0);
  const primary = leaves.find((c) => c.id !== "selection" && c.id !== "actions");
  return leaves.map((column) => {
    const { id, columnDef: def } = column;
    const selection = id === "selection";
    const actions = id === "actions" || def.meta?.cellClassName?.includes("data-table-actions-cell");
    const required = column === primary || !column.getCanHide() || selection || !!actions;
    const label = typeof def.header === "string" ? def.header : def.meta?.mobileLabel ?? id;
    const descriptor = `${id} ${label}`.toLowerCase();
    const amount = def.meta?.align === "right";
    const date = /\b(date|due|issue|start|end|created|updated|submitted|paid)\b/.test(descriptor);
    const status = /\b(status|state|type|role|category|unit|currency)\b/.test(descriptor);
    const reference = /\b(reference|ref|number|code|identifier|id)\b/.test(descriptor);
    const text = def.meta?.cellClassName?.includes("data-table-col-text") ?? false;
    const floor = selection ? 48 : actions ? 116 : amount ? 152 : date ? 96 :
      status ? 96 : reference ? 104 : text ? 136 : 88;
    const baseWidth = selection ? 48 : actions ? 116 : amount ? 160 : date ? 104 :
      status ? 104 : reference ? 120 : text ? 180 : 112;
    const defaultMax = selection ? 64 : actions ? 176 : amount ? 240 : date ? 144 :
      status ? 152 : reference ? 200 : text ? 300 : 160;
    const min = clamp(def.minSize ?? floor, floor, 640);
    const max = clamp(def.maxSize ?? defaultMax, min, 960);
    return {
      id, required, min, max,
      label: selection ? "Selection" : label,
      visible: required || ((visibility?.[id] ?? true) && !(mobile && def.meta?.mobileHidden)),
      width: clamp(def.size ?? baseWidth, min, max),
    };
  });
}

/** Project untrusted storage onto the current authorized definitions, never the other way round. */
export function reconcileListing(columns: ListingColumn[], raw: unknown): ListingPreferences {
  const stored: Record<string, unknown> = record(raw) && raw.schemaVersion === 1 ? raw : {};
  const visibility: Record<string, unknown> = record(stored.columnVisibility) ? stored.columnVisibility : {};
  const widths: Record<string, unknown> = record(stored.columnWidths) ? stored.columnWidths : {};
  const ids = columns.map((col) => col.id);
  const known = new Set(ids);
  const order = Array.isArray(stored.columnOrder)
    ? stored.columnOrder.filter((id): id is string => typeof id === "string" && known.has(id))
    : [];
  return {
    schemaVersion: 1,
    columnOrder: [...new Set([...order, ...ids])],
    columnVisibility: Object.fromEntries(columns.map((c) => {
      const visible = visibility[c.id];
      return [c.id, c.required || (typeof visible === "boolean" ? visible : c.visible)];
    })),
    columnWidths: Object.fromEntries(columns.map((c) => {
      const width = widths[c.id];
      return [c.id, typeof width === "number" && Number.isFinite(width)
        ? clamp(width, c.min, c.max) : c.width];
    })),
    // Pinning is deliberately unsupported: rearranged sticky cells can overlap.
    pinnedColumns: [],
  };
}
