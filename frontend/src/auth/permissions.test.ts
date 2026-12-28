import { describe, expect, it } from "vitest";
import { assignableRoleSchema, roleSchema, type Member, type Role } from "../api/contracts";
import {
  can,
  canBackdate,
  canEditNonRetail,
  canEditRecords,
  canManage,
  canManageMember,
  canReadBackOffice,
  canSeeCost,
  canUseCounter,
  effectiveRole,
  grantableRoles,
  lastOwner,
  roleDescription,
  ROLES,
  supportsCashierRole,
  type Action,
} from "./permissions";

const member = (role: Role, user_id = 1): Member => ({
  user_id,
  display_name: "Someone",
  email: null,
  role,
});

/** The contract's role matrix (docs/retail-api-contract.md, "Roles and the cashier"), one row per action. */
const matrix: Record<Action, Record<Role, boolean>> = {
  // Counter: the till.
  recordSale: { owner: true, admin: true, member: true, cashier: true, viewer: false, employee: false },
  recordPayment: { owner: true, admin: true, member: true, cashier: true, viewer: false, employee: false },
  recordReturnByLines: { owner: true, admin: true, member: true, cashier: true, viewer: false, employee: false },
  receiveGoods: { owner: true, admin: true, member: true, cashier: true, viewer: false, employee: false },
  releaseGoods: { owner: true, admin: true, member: true, cashier: true, viewer: false, employee: false },
  // Edit: records and catalog.
  recordReturnByAmount: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  editCustomers: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  recordOpeningBalance: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  assignPriceList: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  editCreditTerms: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  editItems: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  editItemPrice: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  importItems: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  importCustomers: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  editPrices: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  recordStockMovement: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  editGoods: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  // Cost.
  seeCost: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  // Export: CSV downloads of lists; every read role, never the cashier.
  export: { owner: true, admin: true, member: true, cashier: false, viewer: true, employee: false },
  // Reports: every read role; closing and reopening a day is owner / admin only; the cashier has neither (day totals aside).
  viewReports: { owner: true, admin: true, member: true, cashier: false, viewer: true, employee: false },
  closeDay: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  // Document template library: owner and admin save and delete templates; everyone else only uses them.
  editTemplates: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  // Saving a composed letter to the records: owner, admin and member (the server's edit roles).
  saveLetters: { owner: true, admin: true, member: true, cashier: false, viewer: false, employee: false },
  // Manage: owner and admin only.
  refund: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  voidEntry: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  adjustAccount: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  adjustStock: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  archiveItems: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  deleteItems: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  deleteCustomers: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
  deleteGoods: { owner: true, admin: true, member: false, cashier: false, viewer: false, employee: false },
};

describe("role matrix", () => {
  it("lists every role the server knows, cashier included", () => {
    expect([...assignableRoleSchema.options].sort()).toEqual([...ROLES].sort());
    expect(roleSchema.options).toContain("employee");
    expect(ROLES).toContain("cashier");
  });
  for (const [action, expected] of Object.entries(matrix) as [Action, Record<Role, boolean>][])
    it(`${action}: ${ROLES.filter((role) => expected[role]).join(", ")}`, () => {
      for (const role of ROLES) expect(can(role, action), `${role} / ${action}`).toBe(expected[role]);
    });
  it("covers every action in the table", () => {
    // A new action must be added to the contract matrix above before it ships.
    const actions = Object.keys(matrix).sort();
    for (const role of ROLES)
      for (const action of actions) expect(typeof can(role, action as Action)).toBe("boolean");
  });
  it("the shortcut helpers agree with the table", () => {
    for (const role of ROLES) {
      expect(canUseCounter(role)).toBe(matrix.recordSale[role]);
      expect(canEditRecords(role)).toBe(matrix.editItems[role]);
      expect(canSeeCost(role)).toBe(matrix.seeCost[role]);
      expect(canBackdate(role)).toBe(role !== "cashier");
      expect(canManage(role)).toBe(role === "owner" || role === "admin");
    }
  });
  it("a cashier does counter work only and sees no cost; a viewer reads only", () => {
    expect(ROLES.filter((role) => can(role, "recordSale"))).toEqual(["owner", "admin", "member", "cashier"]);
    const cashierCan = (Object.keys(matrix) as Action[]).filter((action) => can("cashier", action));
    expect(cashierCan.sort()).toEqual(
      [
        "recordSale",
        "recordPayment",
        "recordReturnByLines",
        "receiveGoods",
        "releaseGoods",
      ].sort(),
    );
    // A viewer changes nothing: it may only read (downloading a list as CSV and viewing reports are reading), never write.
    const viewerCan = (Object.keys(matrix) as Action[]).filter((action) => can("viewer", action));
    expect(viewerCan).toContain("export");
    for (const write of ["recordSale", "recordPayment", "editItems", "recordStockMovement", "refund", "voidEntry", "adjustStock", "deleteItems"] as Action[])
      expect(viewerCan).not.toContain(write);
  });
});

describe("member management ranks", () => {
  it("ranks viewer < cashier < member < admin < owner and restricts grants to managers", () => {
    expect(grantableRoles("owner")).toEqual(["owner", "admin", "member", "cashier", "viewer"]);
    expect(grantableRoles("admin")).toEqual(["member", "cashier", "viewer"]);
    expect(grantableRoles("member")).toEqual([]);
    expect(grantableRoles("cashier")).toEqual([]);
    expect(grantableRoles("viewer")).toEqual([]);
  });
  it("hides cashier when no dependency-valid counter workflow is enabled", () => {
    expect(supportsCashierRole(["dashboard", "clients", "projects", "quotes", "invoices", "team"])).toBe(false);
    expect(supportsCashierRole(["clients"])).toBe(false);
    expect(supportsCashierRole(["price_book", "inventory"])).toBe(false);
    expect(supportsCashierRole(["sales"])).toBe(false);
    expect(supportsCashierRole(["sales", "customer_accounts"])).toBe(false);
    expect(supportsCashierRole(["customer_accounts", "clients"])).toBe(true);
    expect(supportsCashierRole(["goods_ledger", "clients"])).toBe(true);
    expect(supportsCashierRole(["sales", "customer_accounts", "clients"])).toBe(true);
    expect(grantableRoles("owner", ["clients", "invoices", "team"])).toEqual([
      "owner",
      "admin",
      "member",
      "viewer",
    ]);
    expect(grantableRoles("admin", ["sales", "customer_accounts", "clients"])).toEqual([
      "member",
      "cashier",
      "viewer",
    ]);
  });
  it("an admin manages cashiers but not admins or owners; a cashier manages nobody", () => {
    expect(canManageMember("admin", member("cashier"))).toBe(true);
    expect(canManageMember("admin", member("admin"))).toBe(false);
    expect(canManageMember("admin", member("owner"))).toBe(false);
    expect(canManageMember("owner", member("admin"))).toBe(true);
    expect(canManageMember("cashier", member("viewer"))).toBe(false);
    expect(canManageMember("member", member("viewer"))).toBe(false);
  });
  it("keeps the last owner and promotes a super admin to owner", () => {
    expect(lastOwner(member("owner"), [member("owner"), member("cashier", 2)])).toBe(true);
    expect(lastOwner(member("owner"), [member("owner"), member("owner", 2)])).toBe(false);
    expect(effectiveRole({ id: 1, username: "", display_name: "", email: null, is_super_admin: true }, "cashier")).toBe("owner");
    expect(effectiveRole(null, "cashier")).toBe("cashier");
  });
  it("describes every role in a line, the cashier in plain words", () => {
    for (const role of ROLES) expect(roleDescription(role).length).toBeGreaterThan(10);
    expect(roleDescription("cashier")).toBe(
      "Records authorized counter sales, payments and line returns; cannot change catalog prices, record standalone stock movements, or refund; cost prices hidden.",
    );
  });
});

describe("back-office access", () => {
  it("only a cashier is shut out of the non-retail modules", () => {
    for (const role of ROLES)
      expect(canReadBackOffice(role), role).toBe(role !== "cashier");
  });
  it("creating and editing outside retail needs owner, admin or member", () => {
    for (const role of ROLES)
      expect(canEditNonRetail(role), role).toBe(
        ["owner", "admin", "member"].includes(role),
      );
  });
});
