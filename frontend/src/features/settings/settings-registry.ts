/**
 * SoloHQ Settings Registry & Module Entitlement Single Source of Truth.
 *
 * Explicitly tags every settings section, card, and preference into:
 * - "common": Available to all organizations (e.g. Profile, Branding, Modules, Security, Data, General Regional Defaults)
 * - "module": Gated by one or more required modules (e.g. Outlets, Bill Numbers, Customer Credit, Invoices/Quotes)
 */

import type { LucideIcon } from "lucide-react";
import {
  Archive,
  Building2,
  Clock,
  CreditCard,
  Database,
  FileCode2,
  FileSpreadsheet,
  Fingerprint,
  KeyRound,
  LayoutGrid,
  Mail,
  Palette,
  Receipt,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Store,
} from "lucide-react";
import type { Organization, Role } from "../../api/contracts";
import { matchesCapability, type CapabilitySpec } from "../../app/capabilities";
import { canManage } from "../../auth/permissions";
import { orgTaxJurisdiction } from "../../domain/sales-tax";

export type SettingsScope = "common" | "module";

export type SettingsGroupKey =
  | "personal"
  | "business"
  | "operations"
  | "workspace";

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
  requiredCapabilities?: CapabilitySpec;
  allowed?: (role: Role) => boolean;
  keywords: string;
}

/** Check whether a setting or section is entitled based on active modules and capabilities. */
export function isSettingEnabled(
  setting: {
    requiredModules?: readonly string[];
    requiredCapabilities?: CapabilitySpec;
  },
  activeModules: readonly string[],
  organization?: Pick<Organization, "meta_json"> | null,
): boolean {
  if (setting.requiredCapabilities) {
    return matchesCapability(
      { ...setting.requiredCapabilities, allowed: undefined },
      activeModules,
      organization,
    );
  }
  if (!setting.requiredModules || setting.requiredModules.length === 0) return true;
  return setting.requiredModules.some((m) => activeModules.includes(m));
}

/** Check whether a user's role can access this setting. */
export function isSettingPermitted(
  setting: { allowed?: (role: Role) => boolean },
  role: Role | undefined,
): boolean {
  const effectiveAllowed = setting.allowed;
  if (!effectiveAllowed) return true;
  if (!role) return false;
  return effectiveAllowed(role);
}

/** Combined module, capability, and role availability check for a settings section. */
export function isSettingAvailable(
  setting: SettingsSectionDefinition,
  activeModules: readonly string[],
  organization?: Pick<Organization, "meta_json"> | null,
  role?: Role,
): boolean {
  if (!isSettingPermitted(setting, role)) return false;
  if (setting.requiredCapabilities) {
    return matchesCapability(
      setting.requiredCapabilities,
      activeModules,
      organization,
      role,
    );
  }
  return isSettingEnabled(setting, activeModules, organization);
}

/** Full declarative registry of all SoloHQ Settings sections. */
export const SETTINGS_REGISTRY: readonly SettingsSectionDefinition[] = [
  // Group: Business
  {
    id: "profile",
    label: "Organization Profile",
    subtitle: "Legal identity, commercial registration, tax ID & address",
    icon: Building2,
    scope: "common",
    group: "business",
    groupTitle: "Business",
    keywords:
      "legal company name registration trn vat gst headquarters address country timezone identity structure cr licence commercial register organization",
  },
  {
    id: "branding",
    label: "Branding & Assets",
    subtitle: "Logos, official seals, signatures & PDF templates",
    icon: Palette,
    scope: "common",
    group: "business",
    groupTitle: "Business",
    keywords:
      "branding logo stamp seal signature theme color brand assets pdf document template accent arabic letterhead preview styling",
  },
  {
    id: "general",
    label: "General Preferences",
    subtitle: "Currency, document numbering & settlement bank details",
    icon: SlidersHorizontal,
    scope: "common",
    group: "business",
    groupTitle: "Business",
    keywords:
      "general preferences currency timezone date format numbering series prefix symbol round off bank settlement iban swift payment terms due days",
  },
  {
    id: "email",
    label: "Email & SMTP",
    subtitle: "Sender identity, reply-to address & custom SMTP relay",
    icon: Mail,
    scope: "common",
    group: "business",
    groupTitle: "Business",
    allowed: canManage,
    keywords:
      "email smtp sender identity reply-to outbound mail resend postmark custom server port tls notifications",
  },
  {
    id: "email_templates",
    label: "Email Templates",
    subtitle: "Customer, portal, account and payroll template library",
    icon: FileCode2,
    scope: "common",
    group: "business",
    groupTitle: "Business",
    allowed: canManage,
    keywords:
      "email templates customer portal account security payroll subject preheader message preview variables",
  },
  {
    id: "billing",
    label: "Billing & Plan",
    subtitle: "Subscription tier, quota usage, invoices & online checkout",
    icon: CreditCard,
    scope: "common",
    group: "business",
    groupTitle: "Business",
    allowed: canManage,
    keywords:
      "billing plan subscription invoice payment quota limits upgrade stripe razorpay renewal trial",
  },

  // Group: Operations
  {
    id: "outlets",
    label: "Outlets & Staff",
    subtitle: "Store locations, billing counters & sales attendants",
    icon: Store,
    scope: "module",
    group: "operations",
    groupTitle: "Operations",
    requiredModules: RETAIL_MODULES,
    requiredCapabilities: { anyOf: RETAIL_MODULES },
    keywords:
      "outlets staff branches registers counter cashier pos store location attendants physical counter sales",
  },
  {
    id: "payments",
    label: "Counter Payment Modes",
    subtitle: "Accepted payment channels & counter default methods",
    icon: CreditCard,
    scope: "module",
    group: "operations",
    groupTitle: "Operations",
    requiredModules: ["sales", "customer_accounts"],
    requiredCapabilities: { anyOf: ["sales", "customer_accounts"] },
    keywords:
      "payment modes bank accounts upi cash card methods transfer settlement gateway check channels",
  },
  {
    id: "taxes",
    label: "Taxes & VAT",
    subtitle: "Standard tax rates, default VAT/GST & calculation rules",
    icon: Receipt,
    scope: "module",
    group: "operations",
    groupTitle: "Operations",
    requiredModules: ["invoices", "quotes", "sales", "customer_accounts"],
    requiredCapabilities: {
      anyOf: ["invoices", "quotes", "sales", "customer_accounts"],
    },
    keywords:
      "taxes vat tax rates rules gst exemptions fta zatca 5% 15% 18% calculation taxable",
  },
  {
    id: "workforce",
    label: "Timesheets & Payroll",
    subtitle: "Workweek calendar, daily/weekly hour caps, overtime & approvals",
    icon: Clock,
    scope: "module",
    group: "operations",
    groupTitle: "Operations",
    requiredModules: ["timesheets", "payroll", "employees"],
    requiredCapabilities: {
      anyOf: ["timesheets", "payroll", "employees"],
    },
    keywords:
      "timesheets payroll workweek working days sun thu mon fri mon sat week start standard hours max hours daily cap weekly limit overtime multiplier rest day override approval",
  },

  // Group: Workspace
  {
    id: "modules",
    label: "Apps & Features",
    subtitle: "Business workflows, optional features & modular capabilities",
    icon: LayoutGrid,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    keywords:
      "apps modules features enable disable presets toggle capabilities retail agency subcontracting custom services add-ons",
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
    requiredCapabilities: {
      anyOf: ["invoices", "sales", "payments", "customer_accounts"],
      allowed: canManage,
    },
    keywords:
      "accounting tally prime xml export ledger mapping sync daybook ca audit chartered accountant erp",
  },
  {
    id: "account-security",
    label: "My Sessions & Security",
    subtitle: "Active login sessions, devices & personal security activity",
    icon: Fingerprint,
    scope: "common",
    group: "personal",
    groupTitle: "Personal",
    keywords:
      "sessions devices login security activity revoke logout personal account",
  },
  {
    id: "security",
    label: "Security & Access",
    subtitle: "Tamper-evident audit trail & compliance activity log",
    icon: ShieldCheck,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: canManage,
    keywords:
      "security access audit log sessions activity tamper-evident compliance trace logs actors",
  },
  {
    id: "compliance",
    label: "Compliance Centre",
    subtitle: "Structured audit trail, legal acceptances & consent preferences",
    icon: Scale,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: canManage,
    keywords:
      "compliance audit trail legal documents terms privacy consent retention holds dsar",
  },
  {
    id: "api",
    label: "Integrations & API",
    subtitle: "Scoped programmatic API tokens & developer access",
    icon: KeyRound,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: canManage,
    keywords:
      "api tokens integrations keys developer webhooks endpoints rest programmatic access secret",
  },
  {
    id: "cleanup",
    label: "Cleanup",
    subtitle: "Review archived records",
    icon: Archive,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: (role) => role === "owner",
    keywords: "archive restore delete cleanup records",
  },
  {
    id: "imports",
    label: "Import data",
    subtitle:
      "Bulk CSV/Excel imports, customer/catalog uploads, and document draft imports",
    icon: FileSpreadsheet,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: (role) => role === "owner" || role === "admin" || role === "member",
    keywords:
      "import csv excel bulk upload clients suppliers employees timesheets items price list customers draft quote invoice",
  },
  {
    id: "data",
    label: "Data & Export",
    subtitle:
      "Modular ZIP backup archive, JSON snapshot & organization lifecycle",
    icon: Database,
    scope: "common",
    group: "workspace",
    groupTitle: "Workspace",
    allowed: canManage,
    keywords:
      "data export json zip bundle backup download import csv excel bulk lifecycle offboarding archive purge wipe danger",
  },
] as const;

/** Adapts section labels, subtitles, and search keywords to the organization's selected country. */
export function localizeSettingsSection(
  item: SettingsSectionDefinition,
  organization?: Pick<Organization, "meta_json"> | null,
): SettingsSectionDefinition {
  const jurisdiction = orgTaxJurisdiction(organization);
  if (jurisdiction === "uae") {
    switch (item.id) {
      case "profile":
        return {
          ...item,
          subtitle: "Legal identity, trade licence, FTA TRN & address",
          keywords:
            "legal company name registration trn vat uae emirate headquarters address country timezone identity structure cr licence commercial register",
        };
      case "general":
        return {
          ...item,
          keywords:
            "general preferences currency timezone date format numbering series prefix symbol round off bank settlement iban swift due days payment terms gulf sun thu email smtp",
        };
      case "payments":
        return {
          ...item,
          subtitle: "Accepted payment channels (Cash, Card, Bank IBAN & Credit)",
          keywords:
            "payment modes bank accounts iban cash card methods transfer settlement gateway check channels",
        };
      case "taxes":
        return {
          ...item,
          label: "Taxes & VAT",
          subtitle: "UAE VAT rates (0% / 5%) & FTA TRN compliance rules",
          keywords:
            "taxes vat tax rates rules exemptions fta trn 5% 0% calculation taxable",
        };
      case "accounting":
        return {
          ...item,
          label: "Accounting & VAT",
          subtitle: "Voucher XML & UAE VAT 201 Daybook Excel export",
          keywords:
            "accounting vat 201 fta xml export ledger mapping sync daybook audit erp",
        };
      default:
        return item;
    }
  }
  if (jurisdiction === "india") {
    switch (item.id) {
      case "profile":
        return {
          ...item,
          subtitle: "Legal identity, GSTIN, state & registered address",
          keywords:
            "legal company name registration gstin gst india state headquarters address country timezone identity structure organization",
        };
      case "branding":
        return {
          ...item,
          keywords:
            "branding logo stamp seal signature theme color brand assets pdf document template accent letterhead preview styling",
        };
      case "general":
        return {
          ...item,
          keywords:
            "general preferences currency timezone date format numbering series prefix symbol round off bank settlement ifsc account due days fiscal year email smtp",
        };
      case "payments":
        return {
          ...item,
          keywords:
            "payment modes bank accounts upi qr vpa phonepe paytm bhIM cash card methods transfer settlement channels",
        };
      case "taxes":
        return {
          ...item,
          label: "Taxes & GST",
          subtitle: "Indian GST slabs (0–28%), GSTIN & CGST/SGST/IGST rules",
          keywords:
            "taxes gst tax slabs rules gstin cgst sgst igst 0% 5% 12% 18% 28% calculation taxable",
        };
      case "accounting":
        return {
          ...item,
          label: "Accounting & Tally",
          subtitle: "Tally Prime XML & GSTR-1 / Daybook GST Excel export for CA audit",
          keywords:
            "accounting tally prime gstr-1 xml export ledger mapping sync daybook ca audit gst",
        };
      default:
        return item;
    }
  }
  return item;
}

/** Grouped settings navigation items derived directly from the registry. */
export function getSettingsNavigationGroups(
  activeModules: readonly string[],
  role: Role | undefined,
  organization?: Pick<Organization, "meta_json"> | null,
) {
  const groups: {
    title: string;
    items: SettingsSectionDefinition[];
  }[] = [];

  for (const rawItem of SETTINGS_REGISTRY) {
    if (!isSettingAvailable(rawItem, activeModules, organization, role)) continue;

    const item = localizeSettingsSection(rawItem, organization);
    let group = groups.find((g) => g.title === item.groupTitle);
    if (!group) {
      group = { title: item.groupTitle, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
}
