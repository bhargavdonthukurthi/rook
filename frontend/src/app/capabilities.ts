import { useContext, useMemo } from "react";
import type { Organization, Role } from "../api/contracts";
import { canReadBackOffice } from "../auth/permissions";
import { normalizeModuleId } from "../features/organizations/module-rules";
import { moduleAllowedFor, moduleVisible } from "./module-registry";
import { WorkspaceContext, useWorkspace } from "./workspace-context";

export interface CapabilitySpec {
  allOf?: readonly string[];
  anyOf?: readonly string[];
  features?: readonly string[];
  allowed?: (role: Role) => boolean;
}

export function orgHasFeature(
  organization: Pick<Organization, "meta_json"> | null | undefined,
  feature: string,
): boolean {
  const features = organization?.meta_json?.features;
  if (!features || typeof features !== "object" || Array.isArray(features)) {
    return false;
  }
  return (features as Record<string, unknown>)[feature] === true;
}

export function matchesCapability(
  spec: CapabilitySpec | undefined,
  enabledModules: readonly string[],
  organization?: Pick<Organization, "meta_json"> | null,
  role?: Role,
): boolean {
  if (!spec) return true;
  if (spec.allowed && role !== undefined && !spec.allowed(role)) return false;

  const normalized = enabledModules.map(normalizeModuleId);
  const enabledAndAllowed = (moduleId: string): boolean => {
    const canonical = normalizeModuleId(moduleId);
    if (!moduleAllowedFor(canonical, role)) return false;
    if (canonical === "team") return true;
    return normalized.includes(canonical) && moduleVisible(canonical, normalized, role);
  };

  if (spec.allOf && spec.allOf.length > 0) {
    if (!spec.allOf.every(enabledAndAllowed)) return false;
  }
  if (spec.anyOf && spec.anyOf.length > 0) {
    if (!spec.anyOf.some(enabledAndAllowed)) return false;
  }
  if (spec.features && spec.features.length > 0) {
    if (!spec.features.every((f) => orgHasFeature(organization, f))) return false;
  }
  return true;
}

export interface WorkspaceCapabilities {
  quotes: boolean;
  invoices: boolean;
  payments: boolean;
  invoicePayments: boolean;
  clients: boolean;
  projects: boolean;
  projectQuotes: boolean;
  projectInvoices: boolean;
  progressiveBilling: boolean;
  progressiveQuotes: boolean;
  progressiveInvoices: boolean;
  multiColumnBoq: boolean;
  paymentApplications: boolean;
  counterAccounts: boolean;
  counterSales: boolean;
  counterOrAccounts: boolean;
  priceBook: boolean;
  inventory: boolean;
  goodsLedger: boolean;
  employees: boolean;
  timesheets: boolean;
  payroll: boolean;
  letters: boolean;
  docStamper: boolean;
  sealStamping: boolean;
  team: boolean;
  canManageWorkforce: boolean;
  matches: (spec?: CapabilitySpec) => boolean;
}

/**
 * Pure capability derivation driven strictly by enabled modules, feature flags, and role.
 * Never gates behavior on `business_type === "retail"`.
 */
export function deriveCapabilities(
  enabledModules: readonly string[],
  organization?: Pick<Organization, "meta_json"> | null,
  role?: Role,
): WorkspaceCapabilities {
  const has = (id: string) => moduleVisible(id, enabledModules, role);
  const feat = (id: string) => orgHasFeature(organization, id);

  const quotes = has("quotes");
  const invoices = has("invoices");
  const payments = has("payments");
  const invoicePayments = invoices && payments;
  const clients = has("clients");
  const projects = has("projects");
  const progressiveBilling = projects && feat("milestone_billing");
  const customerAccounts = has("customer_accounts") && clients;
  const sales = has("sales") && customerAccounts;
  const priceBook = has("price_book");
  const inventory = has("inventory") && priceBook;
  const goodsLedger = has("goods_ledger") && clients;
  const employees = has("employees");
  const timesheets = has("timesheets") && employees;
  const payroll = has("payroll") && employees;
  const letters = has("letters");
  const docStamper = has("doc_stamper");
  const paymentApplications = has("payment_applications") && projects && invoices;

  return {
    quotes,
    invoices,
    payments,
    invoicePayments,
    clients,
    projects,
    projectQuotes: projects && quotes,
    projectInvoices: projects && invoices,
    progressiveBilling,
    progressiveQuotes: progressiveBilling && quotes,
    progressiveInvoices: progressiveBilling && invoices,
    multiColumnBoq: progressiveBilling,
    paymentApplications,
    counterAccounts: customerAccounts,
    counterSales: sales,
    counterOrAccounts: customerAccounts || sales,
    priceBook,
    inventory,
    goodsLedger,
    employees,
    timesheets,
    payroll,
    letters,
    docStamper,
    sealStamping: docStamper || feat("seal_stamping"),
    team: role === undefined || canReadBackOffice(role),
    canManageWorkforce: employees || timesheets || payroll,
    matches: (spec?: CapabilitySpec) =>
      matchesCapability(spec, enabledModules, organization, role),
  };
}

export function useOptionalWorkspaceCapabilities(): WorkspaceCapabilities | null {
  const workspace = useContext(WorkspaceContext);
  return useMemo(
    () =>
      workspace
        ? deriveCapabilities(
            workspace.modules,
            workspace.organization,
            workspace.role,
          )
        : null,
    [workspace],
  );
}

export function useWorkspaceCapabilities(): WorkspaceCapabilities {
  const { modules, organization, role } = useWorkspace();
  return useMemo(
    () => deriveCapabilities(modules, organization, role),
    [modules, organization, role],
  );
}
