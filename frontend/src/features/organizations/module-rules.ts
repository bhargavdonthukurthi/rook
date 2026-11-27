import { moduleLabels } from "./presets";

/** Normalizes legacy kebab-case aliases (e.g. `"payment-applications"`) to canonical snake_case module IDs. */
export function normalizeModuleId(id: string): string {
  return id === "payment-applications" ? "payment_applications" : id;
}

/**
 * Modules that cannot work without another one. Mirrors `module_dependencies` in `rust_api/src/modules.rs`, which rejects an
 * invalid set with 422; the UI applies the same rules first so an invalid set cannot be chosen.
 */
export const moduleRequires: Readonly<Record<string, readonly string[]>> = {
  inventory: ["price_book"],
  customer_accounts: ["clients"],
  goods_ledger: ["clients"],
  sales: ["customer_accounts"],
  timesheets: ["employees"],
  payroll: ["employees"],
  payment_applications: ["projects", "invoices"],
};

const name = (id: string) =>
  moduleLabels[normalizeModuleId(id) as keyof typeof moduleLabels] ?? id;

/** Modules `id` needs that are not in `enabled`. */
export function missingRequirements(
  id: string,
  enabled: readonly string[],
): string[] {
  const canonical = normalizeModuleId(id);
  const normalized = enabled.map(normalizeModuleId);
  return (moduleRequires[canonical] ?? []).filter(
    (need) => !normalized.includes(need),
  );
}

/** Enabled modules that need `id`; turning `id` off while any of them is on is not allowed. */
export function enabledDependents(
  id: string,
  enabled: readonly string[],
): string[] {
  const canonical = normalizeModuleId(id);
  const normalized = enabled.map(normalizeModuleId);
  return Object.entries(moduleRequires)
    .filter(
      ([dependent, needs]) =>
        needs.includes(canonical) && normalized.includes(dependent),
    )
    .map(([dependent]) => dependent);
}

/**
 * `enabled` plus everything its modules require. Requirements are chained (Sales needs Customer accounts, which needs
 * Clients), so the walk repeats until nothing new is added.
 */
export function withRequirements(enabled: readonly string[]): string[] {
  const result = new Set(enabled.map(normalizeModuleId));
  for (const id of result)
    for (const need of moduleRequires[id] ?? []) result.add(need);
  return [...result];
}

function list(ids: readonly string[]): string {
  return ids.map(name).join(" and ");
}

/** Shown when turning a module on also turned its requirements on. */
export function autoEnabledNotice(
  id: string,
  added: readonly string[],
): string {
  return `${name(id)} needs ${list(added)}, so ${list(added)} ${added.length > 1 ? "were" : "was"} turned on too.`;
}

/** Shown when a module cannot be turned off because enabled modules depend on it. */
export function blockedOffNotice(
  id: string,
  dependents: readonly string[],
): string {
  return `${name(id)} cannot be turned off while ${list(dependents)} ${dependents.length > 1 ? "are" : "is"} on. Turn ${dependents.length > 1 ? "them" : "it"} off first.`;
}
