/**
 * SoloHQ Settings Registry & Module Entitlement Single Source of Truth.
 *
 * Explicitly tags every settings section, card, and preference into:
 * - "common": Available to all organizations (e.g. Profile, Branding, Modules, Security, Data, General Regional Defaults)
 * - "module": Gated by one or more required modules (e.g. Outlets, Bill Numbers, Customer Credit, Invoices/Quotes)
 */

import type { LucideIcon } from "lucide-react";
import {
  Bell,
  Building2,
  CreditCard,
  Database,
  FileSpreadsheet,
  KeyRound,
  LayoutGrid,
  Palette,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  Store,
} from "lucide-react";
import type { Role } from "../../api/contracts";
import { canEditRecords, canManage } from "../../auth/permissions";

export type SettingsScope = "common" | "module";

export type SettingsGroupKey =
  | "organization"
  | "operations"
  | "workspace"
  | "administration"
  | "developer";

export const RETAIL_MODULES = [
  "sales",
  "customer_accounts",
  "price_book",
  "inventory",
  "goods_ledger",
] as const;

export interface SettingsSectionDefinition {
  id: string;
  label: string;
  subtitle: string;
  icon: LucideIcon;
  scope: SettingsScope;
  group: SettingsGroupKey;
  groupTitle: string;
  requiredModules?: readonly string[];
  allowed?: (role: Role) => boolean;
  keywords: string;
}

/** Check whether a setting or section is entitled based on active modules. */
export function isSettingEnabled(
  setting: { requiredModules?: readonly string[] },
  activeModules: readonly string[],
): boolean {
  if (!setting.requiredModules || setting.requiredModules.length === 0) return true;
  return setting.requiredModules.some((m) => activeModules.includes(m));
}

/** Check whether a user's role can access this setting. */
export function isSettingPermitted(
  setting: { allowed?: (role: Role) => boolean },
  role: Role | undefined,
): boolean {
  if (!setting.allowed) return true;
  if (!role) return false;
  return setting.allowed(role);
}

/** Full declarative registry of all SoloHQ Settings sections. */
export const SETTINGS_REGISTRY: readonly SettingsSectionDefinition[] = [
  // Group: Organization
  {
    id: "profile",
    label: "Organization Profile",
    subtitle: "Legal identity, commercial registration, tax ID & address",
    icon: Building2,
    scope: "common",
    group: "organization",
    groupTitle: "Organization",
    keywords:
      "legal company name registration trn vat gst headquarters address country timezone identity structure cr licence commercial register",
  },
  {
    id: "branding",
    label: "Branding & Assets",
    subtitle: "Logos, official seals, signatures & PDF templates",
    icon: Palette,
    scope: "common",
    group: "organization",
    groupTitle: "Organization",
    keywords:
      "branding logo stamp seal signature theme color brand assets pdf document template accent arabic letterhead preview styling",
  },
  {
    id: "general",
    label: "General Preferences",
    subtitle: "Document numbering, work week & settlement bank details",
    icon: SlidersHorizontal,
    scope: "common",
    group: "organization",
    groupTitle: "Organization",
    keywords:
      "general preferences currency timezone date format numbering series prefix symbol round off bank settlement iban swift",
  },

  // Group: Sales & Operations
  {
    id: "outlets",
    label: "Outlets & Staff",
    subtitle: "Store locations, billing counters & sales attendants",
    icon: Store,
    scope: "module",
    group: "operations",
    groupTitle: "Sales & Operations",
    requiredModules: RETAIL_MODULES,
    keywords:
      "outlets staff branches registers counter cashier pos store location attendants physical counter sales",
  },
  {
    id: "payments",
    label: "Payment Modes",
    subtitle: "Accepted payment channels & counter default methods",
    icon: CreditCard,
    scope: "common",
    group: "operations",
    groupTitle: "Sales & Operations",
    requiredModules: ["payments", "invoices", "sales", "customer_accounts"],
    keywords:
      "payment modes bank accounts upi cash card methods transfer settlement gateway check channels",
  },
  {
    id: "taxes",
    label: "Taxes & VAT",
    subtitle: "Standard tax rates, default VAT/GST & calculation rules",
    icon: Receipt,
    scope: "common",
    group: "operations",
    groupTitle: "Sales & Operations",
    keywords:
      "taxes vat tax rates rules gst exemptions fta zatca 5% 15% 18% calculation taxable",
  },

  // Group: Workspace
  {
    id: "modules",
    label: "Modules & Features",
    subtitle: "Industry preset bundles & modular capabilities",
    icon: LayoutGrid,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    keywords:
      "modules features enable disable presets toggle capabilities retail agency subcontracting custom services add-ons",
  },
  {
    id: "accounting",
    label: "Accounting & Tally",
    subtitle: "Tally Prime XML & Daybook Excel export for CA audit",
    icon: FileSpreadsheet,
    scope: "module",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: canManage,
    requiredModules: ["invoices", "sales", "payments", "customer_accounts"],
    keywords:
      "accounting tally prime xml export ledger mapping sync daybook ca audit chartered accountant erp",
  },

  // Group: Administration
  {
    id: "security",
    label: "Security & Access",
    subtitle: "Tamper-evident audit trail & compliance activity log",
    icon: ShieldCheck,
    scope: "common",
    group: "administration",
    groupTitle: "Administration",
    allowed: canManage,
    keywords:
      "security access audit log sessions activity tamper-evident compliance trace logs actors",
  },
  {
    id: "notifications",
    label: "Notifications",
    subtitle: "Client email & SMS drafts, customer receipts & automated outbox",
    icon: Bell,
    scope: "common",
    group: "administration",
    groupTitle: "Administration",
    allowed: canEditRecords,
    requiredModules: [
      "invoices",
      "quotes",
      "sales",
      "customer_accounts",
      "clients",
    ],
    keywords:
      "notifications email sms drafts receipts outbox automation delivery alerts customer messages",
  },

  // Group: Developer tools
  {
    id: "api",
    label: "Integrations & API",
    subtitle: "Scoped programmatic API tokens & developer access",
    icon: KeyRound,
    scope: "common",
    group: "developer",
    groupTitle: "Developer tools",
    allowed: canManage,
    keywords:
      "api tokens integrations keys developer webhooks endpoints rest programmatic access secret",
  },
  {
    id: "data",
    label: "Data & Export",
    subtitle: "Full workspace JSON export & organization lifecycle",
    icon: Database,
    scope: "common",
    group: "developer",
    groupTitle: "Developer tools",
    allowed: (role) => role === "owner",
    keywords:
      "data export json backup download lifecycle offboarding archive purge wipe danger",
  },
] as const;

/** Grouped settings navigation items derived directly from the registry. */
export function getSettingsNavigationGroups(
  activeModules: readonly string[],
  role: Role | undefined,
) {
  const groups: {
    title: string;
    items: SettingsSectionDefinition[];
  }[] = [];

  for (const item of SETTINGS_REGISTRY) {
    if (!isSettingEnabled(item, activeModules)) continue;
    if (!isSettingPermitted(item, role)) continue;

    let group = groups.find((g) => g.title === item.groupTitle);
    if (!group) {
      group = { title: item.groupTitle, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
}
