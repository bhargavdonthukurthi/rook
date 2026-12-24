import type { Member, Role, User } from "../api/contracts";
/** Display order, most to least privileged. */
export const ROLES: readonly Role[] = [
  "owner",
  "admin",
  "member",
  "cashier",
  "viewer",
];
// Rank for member management (docs/retail-api-contract.md, "Roles and the cashier"): viewer < cashier < member < admin < owner.
const rank: Record<Role, number> = {
  owner: 5,
  admin: 4,
  member: 3,
  cashier: 2,
  viewer: 1,
  employee: 1,
};
export function effectiveRole(user: User | null, role: Role): Role {
  return user?.is_super_admin ? "owner" : role;
}
export function canManage(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/**
 * What each role may do in the retail modules, in ONE table (the contract's role matrix). The server stays
 * authoritative: this only decides which actions the screens show or enable.
 *
 * - `counter`: what the till does (sale, payment, return by lines, goods in / out): owner, admin, member, cashier.
 * - `edit`: records and catalog writes (customers, items, price lists, stock movements, goods edits, opening balance):
 *   owner, admin, member. A cashier and a viewer never write these.
 * - `manage`: owner and admin only (refund, void, adjustments, stock adjustment, archive / delete).
 * - `cost`: sees what an item costs (cost price, unit cost, stock value, margin): owner, admin, member.
 */
const ACTION_LEVEL = {
  recordSale: "counter",
  recordPayment: "counter",
  recordReturnByLines: "counter",
  receiveGoods: "counter",
  releaseGoods: "counter",
  recordReturnByAmount: "edit",
  editCustomers: "edit",
  recordOpeningBalance: "edit",
  assignPriceList: "edit",
  editCreditTerms: "manage",       // the limit is what the `block` policy enforces, so only the roles that may override it can change it
  editItems: "edit",
  editItemPrice: "edit",
  importItems: "edit",
  importCustomers: "edit",
  editPrices: "edit",
  recordStockMovement: "edit",
  editGoods: "edit",
  seeCost: "cost",
  export: "read",
  // Reports (aging, sales by, stock value, tax, day close): owner, admin, member, viewer read them. A cashier has none of them
  // (the server lets it read ONLY today's day totals, which `viewsFor` in features/reports offers as "Day close").
  // Closing and reopening a day is owner / admin only.
  viewReports: "read",
  closeDay: "manage",
  // The organization's document template library (Settings and the document editor): owner and admin only.
  editTemplates: "manage",
  // Saving a composed letter to the records (POST /letters): owner, admin, member. Updating or deleting a saved letter is owner / admin only (`canManage`).
  saveLetters: "edit",
  refund: "manage",
  voidEntry: "manage",
  adjustAccount: "manage",
  adjustStock: "manage",
  archiveItems: "manage",
  deleteItems: "manage",
  deleteCustomers: "manage",
  deleteGoods: "manage",
} as const;
export type Action = keyof typeof ACTION_LEVEL;
const LEVEL_ROLES: Record<(typeof ACTION_LEVEL)[Action], readonly Role[]> = {
  counter: ["owner", "admin", "member", "cashier"],
  edit: ["owner", "admin", "member"],
  cost: ["owner", "admin", "member"],
  // `export`: download a list as CSV. An export copies a whole list out of the app, so the cashier (counter work only) never gets it.
  read: ["owner", "admin", "member", "viewer"],
  manage: ["owner", "admin"],
};
export function can(role: Role, action: Action): boolean {
  return LEVEL_ROLES[ACTION_LEVEL[action]].includes(role);
}
/** Records and catalog writes (customers, items, prices, stock, goods edits). False for a cashier and a viewer. */
export function canEditRecords(role: Role): boolean {
  return can(role, "editItems");
}
/** The till: record a sale, a payment, a return by lines, goods in / out. */
export function canUseCounter(role: Role): boolean {
  return can(role, "recordSale");
}
/** Cost price, unit cost, stock value and margin come back `null` for a cashier and a viewer. */
export function canSeeCost(role: Role): boolean {
  return can(role, "seeCost");
}
/** Everything outside the retail modules (projects, documents, employees, dashboard command centre, ...) is closed to a cashier. */
export function canReadBackOffice(role: Role): boolean {
  return role !== "cashier" && role !== "employee";
}
/** Create / edit in the non-retail modules (projects, documents, employees, ...): not a viewer, not a cashier. */
export function canEditNonRetail(role: Role): boolean {
  return role !== "viewer" && role !== "cashier" && role !== "employee";
}
/** A cashier cannot back-date: the server only accepts today's date (in the organization's timezone). */
export function canBackdate(role: Role): boolean {
  return role !== "cashier";
}

const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner:
    "Full access, including billing, members and deleting the organization.",
  admin:
    "Manages everything except owners: members, settings, refunds, voids and stock adjustments.",
  member:
    "Creates and edits records, prices, stock and sales; cannot refund, void or manage members.",
  cashier:
    "Records authorized counter sales, payments and line returns; cannot change catalog prices, record standalone stock movements, or refund; cost prices hidden.",
  viewer: "Read-only access; cost prices hidden.",
  employee: "A worker who keeps their own timesheet; sees nothing else.",
};
export function roleDescription(role: Role): string {
  return ROLE_DESCRIPTIONS[role];
}

const MODULE_DEPENDENCIES: Record<string, readonly string[]> = {
  inventory: ["price_book"],
  customer_accounts: ["clients"],
  goods_ledger: ["clients"],
  sales: ["customer_accounts"],
  timesheets: ["employees"],
  payroll: ["employees"],
  payment_applications: ["projects", "invoices"],
};

const BASE_MODULES = new Set(["team"]);

function normalizeModuleId(moduleId: string): string {
  return moduleId === "payment-applications" ? "payment_applications" : moduleId;
}

/** Returns true when `moduleId` and all of its transitive dependencies are enabled. */
export function hasModuleWithDependencies(
  enabledModules: readonly string[],
  moduleId: string,
): boolean {
  const enabled = new Set(enabledModules.map(normalizeModuleId));
  const stack = [normalizeModuleId(moduleId)];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    if (!BASE_MODULES.has(current) && !enabled.has(current)) {
      return false;
    }
    for (const dep of MODULE_DEPENDENCIES[current] ?? []) {
      stack.push(normalizeModuleId(dep));
    }
  }
  return true;
}

/** Counter workflows that qualify a workspace for the `cashier` role. */
export const CASHIER_QUALIFYING_MODULES = [
  "sales",
  "customer_accounts",
  "goods_ledger",
] as const;

/**
 * Returns true when at least one dependency-valid counter workflow is enabled.
 * Clients-only, price-book-only, and inventory-only workspaces do NOT qualify.
 */
export function supportsCashierRole(
  enabledModules: readonly string[],
): boolean {
  return CASHIER_QUALIFYING_MODULES.some((moduleId) =>
    hasModuleWithDependencies(enabledModules, moduleId),
  );
}

/**
 * Returns roles the actor may grant in this workspace.
 * Actors who cannot manage members (`member`, `cashier`, `viewer`, `employee`) receive `[]`.
 * When `enabledModules` is provided, `cashier` is omitted unless a dependency-valid counter workflow is enabled.
 */
export function grantableRoles(
  role: Role,
  enabledModules?: readonly string[],
): Role[] {
  if (!canManage(role)) return [];
  const allowCashier =
    enabledModules === undefined || supportsCashierRole(enabledModules);
  return ROLES.filter(
    (target) =>
      (role === "owner" || rank[target] < rank[role]) &&
      (allowCashier || target !== "cashier"),
  );
}
export function canManageMember(role: Role, target: Member): boolean {
  return (
    canManage(role) && (role === "owner" || rank[target.role] < rank[role])
  );
}
export function lastOwner(target: Member, members: readonly Member[]): boolean {
  return (
    target.role === "owner" &&
    members.filter((row) => row.role === "owner").length <= 1
  );
}
