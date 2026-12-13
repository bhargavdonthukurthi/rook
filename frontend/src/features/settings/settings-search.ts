import type { Organization, Role } from "../../api/contracts";
import { matchesCapability, orgHasFeature, type CapabilitySpec } from "../../app/capabilities";
import { canManage } from "../../auth/permissions";
import { orgTaxJurisdiction, type TaxJurisdiction } from "../../domain/sales-tax";
import {
  SETTINGS_REGISTRY,
  isSettingAvailable,
  localizeSettingsSection,
} from "./settings-registry";

export interface SettingsSearchItem {
  id: string;
  sectionId: string;
  anchorId: string;
  title: string;
  description: string;
  synonyms: readonly string[];
  jurisdictions?: readonly TaxJurisdiction[];
  requiredModules?: readonly string[];
  requiredCapabilities?: CapabilitySpec;
  allowed?: (role: Role) => boolean;
  /** Optional business_type filter; bypassed if the linked feature flag is already enabled. */
  businessTypes?: readonly string[];
  featureFlag?: "milestone_billing" | "seal_stamping";
}

export interface SettingsSearchResult extends SettingsSearchItem {
  sectionLabel: string;
  href: string;
}

export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  // Organization Profile
  {
    id: "profile-identity",
    sectionId: "profile",
    anchorId: "profile-identity",
    title: "Legal company name & business identity",
    description: "Registered entity name, commercial registration number, and display name.",
    synonyms: [
      "company name",
      "legal name",
      "display name",
      "commercial registration",
      "trade licence",
      "tagline",
      "industry",
      "organization profile",
    ],
  },
  {
    id: "profile-trn",
    sectionId: "profile",
    anchorId: "profile-identity",
    title: "FTA TRN (Tax Registration Number)",
    description: "15-digit UAE Federal Tax Authority registration number printed on Tax Invoices.",
    jurisdictions: ["uae"],
    synonyms: ["trn", "vat number", "fta", "tax registration", "uae vat", "15 digit"],
  },
  {
    id: "profile-gstin",
    sectionId: "profile",
    anchorId: "profile-identity",
    title: "GSTIN & Composition Scheme",
    description: "15-character Indian GSTIN and composition dealer status.",
    jurisdictions: ["india"],
    synonyms: ["gstin", "gst number", "composition dealer", "state code", "india gst"],
  },
  {
    id: "profile-address",
    sectionId: "profile",
    anchorId: "profile-address",
    title: "Headquarters address, country & timezone",
    description: "Registered street address, city, Emirate/State, country, and workspace timezone.",
    synonyms: [
      "address",
      "headquarters",
      "country",
      "emirate",
      "state",
      "postal code",
      "pin code",
      "timezone",
      "phone",
      "email",
    ],
  },

  // Branding & Assets
  {
    id: "branding-appearance",
    sectionId: "branding",
    anchorId: "branding-appearance",
    title: "Brand color & default PDF template",
    description: "Primary document accent color and default PDF layout.",
    synonyms: ["brand color", "theme", "accent", "pdf template", "letterhead", "layout"],
  },
  {
    id: "branding-arabic",
    sectionId: "branding",
    anchorId: "branding-appearance",
    title: "Company name (Arabic)",
    description: "Arabic business title printed alongside English on bilingual UAE templates.",
    jurisdictions: ["uae"],
    synonyms: ["arabic name", "bilingual", "name_arabic", "uae arabic"],
  },
  {
    id: "branding-assets",
    sectionId: "branding",
    anchorId: "branding-assets",
    title: "Logo, official stamp, signature & letterhead",
    description: "Upload organization logo, company seal stamp, authorized signature, and letterhead PDF.",
    synonyms: ["logo", "stamp", "seal", "signature", "letterhead", "upload asset", "branding"],
  },

  // General Preferences
  {
    id: "general-sequences",
    sectionId: "general",
    anchorId: "general-sequences",
    title: "Currency, round-off & document numbering prefixes",
    description: "Primary reporting currency, rounding policy, and next quote / invoice numbers.",
    synonyms: [
      "currency",
      "round off",
      "rounding",
      "quote prefix",
      "invoice prefix",
      "numbering series",
      "next invoice number",
      "prefix",
    ],
  },
  {
    id: "general-operations",
    sectionId: "general",
    anchorId: "general-operations",
    title: "Payment terms, due days & fiscal year start",
    description: "Default invoice due days, payment terms, financial year start month, and standard contract terms.",
    synonyms: [
      "due days",
      "payment terms",
      "net 30",
      "fiscal year",
      "financial year",
      "terms and conditions",
    ],
  },
  {
    id: "workforce-workweek",
    sectionId: "workforce",
    anchorId: "workforce-workweek",
    title: "Workweek calendar, week start & rest days",
    description: "Choose 5-day/6-day/Sun–Thu schedules, first day of the week (Sunday or Monday), and rest-day logging rules.",
    requiredCapabilities: { anyOf: ["timesheets", "payroll", "employees"] },
    synonyms: [
      "work week",
      "workweek",
      "working days",
      "sun thu",
      "sunday thursday",
      "gulf work week",
      "rest day",
      "weekend",
      "week start",
      "how many days",
    ],
  },
  {
    id: "workforce-hours-caps",
    sectionId: "workforce",
    anchorId: "workforce-hours-caps",
    title: "Standard daily/weekly hours & max timesheet hour caps",
    description: "Set regular daily/weekly thresholds, maximum daily & weekly limits on timesheets, and strict vs admin override enforcement.",
    requiredCapabilities: { anyOf: ["timesheets", "payroll", "employees"] },
    synonyms: [
      "standard hours",
      "hours per day",
      "hours per week",
      "max hours",
      "maximum hours",
      "daily limit",
      "weekly limit",
      "hour cap",
      "timesheet cap",
      "admin override",
      "half day",
    ],
  },
  {
    id: "workforce-overtime",
    sectionId: "workforce",
    anchorId: "workforce-overtime",
    title: "Overtime multiplier, rest-day rates & approvals",
    description: "Configure daily vs weekly overtime triggers, overtime & weekend multipliers, and team-lead approval.",
    requiredCapabilities: { anyOf: ["timesheets", "payroll", "employees"] },
    synonyms: [
      "overtime",
      "overtime multiplier",
      "weekend multiplier",
      "rest day multiplier",
      "team lead approval",
      "timesheet approval",
      "payroll",
    ],
  },
  {
    id: "general-bank-uae",
    sectionId: "general",
    anchorId: "general-bank",
    title: "Settlement bank account (IBAN & SWIFT)",
    description: "Bank name, IBAN, SWIFT/BIC, and account name printed on invoices & portal.",
    jurisdictions: ["uae"],
    requiredModules: ["invoices", "quotes", "payment_applications", "sales", "customer_accounts"],
    synonyms: ["iban", "swift", "bic", "bank details", "settlement account", "wire transfer", "bank account"],
  },
  {
    id: "general-bank-india",
    sectionId: "general",
    anchorId: "general-bank",
    title: "Settlement bank account (IFSC & Account No.)",
    description: "Account number, IFSC code, bank branch, and VPA printed on invoices & statements.",
    jurisdictions: ["india", "other"],
    requiredModules: ["invoices", "quotes", "payment_applications", "sales", "customer_accounts"],
    synonyms: ["ifsc", "bank details", "bank account", "settlement account", "account number", "neft", "rtgs", "wire"],
  },
  {
    id: "general-bill-numbers",
    sectionId: "general",
    anchorId: "general-bill-numbers",
    title: "Counter bill & receipt prefixes",
    description: "Sale, receipt, and return numbering series plus default thermal/A4 receipt print size.",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts"] },
    synonyms: ["bill numbers", "receipt size", "thermal 80mm", "58mm", "sale prefix", "pos receipt"],
  },
  {
    id: "general-customer-credit",
    sectionId: "general",
    anchorId: "general-customer-credit",
    title: "Customer credit policy & default terms",
    description: "Default customer account credit limits and enforcement behavior at checkout.",
    requiredCapabilities: { anyOf: ["customer_accounts"] },
    synonyms: ["customer credit", "credit limit", "on account", "overdue block", "credit terms"],
  },

  // Email
  {
    id: "email-smtp",
    sectionId: "email",
    anchorId: "email-settings",
    title: "Outbound email & custom SMTP",
    description: "Sender name, reply-to email, and custom SMTP relay configuration.",
    allowed: canManage,
    synonyms: ["email", "smtp", "reply to", "sender address", "mail server", "tls", "port"],
  },

  // Outlets
  {
    id: "outlets-locations",
    sectionId: "outlets",
    anchorId: "outlets-counters",
    title: "Outlets, counters & sales attendants",
    description: "Manage store locations, billing terminals, staff attendants, and delivery vehicles.",
    requiredCapabilities: { anyOf: ["sales", "customer_accounts", "price_book", "inventory", "goods_ledger"] },
    synonyms: ["outlets", "store", "counters", "workstation", "sales staff", "delivery vehicles"],
  },

  // Counter Payments
  {
    id: "payments-modes",
    sectionId: "payments",
    anchorId: "payment-modes",
    title: "Cash, Card, Bank Transfer & Credit channels",
    description: "Enable or disable payment channels accepted at the point of sale counter.",
    requiredModules: ["sales", "customer_accounts"],
    synonyms: ["payment modes", "cash", "card", "bank transfer", "customer credit", "pos payment"],
  },
  {
    id: "payments-upi",
    sectionId: "payments",
    anchorId: "payment-modes",
    title: "UPI / QR Code & Store VPA",
    description: "Accept PhonePe, Google Pay, Paytm, BHIM via QR code and print Store VPA on receipts.",
    jurisdictions: ["india"],
    requiredModules: ["sales", "customer_accounts"],
    synonyms: ["upi", "qr code", "vpa", "phonepe", "gpay", "paytm", "bhim"],
  },

  // Taxes
  {
    id: "taxes-uae-vat",
    sectionId: "taxes",
    anchorId: "taxes-rates",
    title: "UAE VAT rates (0% / 5% Standard & Exempt)",
    description: "Configure UAE Federal Tax Authority VAT rates applied to documents.",
    jurisdictions: ["uae"],
    requiredModules: ["invoices", "quotes", "sales", "customer_accounts"],
    synonyms: ["vat", "5%", "zero rated", "exempt", "fta", "tax rates", "uae vat"],
  },
  {
    id: "taxes-india-gst",
    sectionId: "taxes",
    anchorId: "taxes-rates",
    title: "Indian GST slabs (0%, 5%, 12%, 18%, 28%)",
    description: "Configure Indian CGST, SGST, and IGST rate slabs for documents and sales.",
    jurisdictions: ["india", "other"],
    requiredModules: ["invoices", "quotes", "sales", "customer_accounts"],
    synonyms: ["gst", "cgst", "sgst", "igst", "slabs", "tax rates", "18%", "hsn"],
  },
  {
    id: "taxes-retail",
    sectionId: "taxes",
    anchorId: "taxes-retail",
    title: "Counter sales tax & tax-inclusive pricing",
    description: "Toggle counter tax calculation, override rate, and tax-inclusive item pricing.",
    requiredModules: ["sales", "customer_accounts"],
    synonyms: ["inclusive tax", "prices include tax", "counter tax", "sales tax override"],
  },

  // Apps & Features
  {
    id: "modules-solutions",
    sectionId: "modules",
    anchorId: "modules-solutions",
    title: "Business solutions & industry presets",
    description: "Turn platform solutions and business presets on or off without deleting saved records.",
    synonyms: ["apps", "modules", "solutions", "presets", "subcontracting", "retail", "enable module"],
  },
  {
    id: "modules-retention",
    sectionId: "modules",
    anchorId: "modules-features",
    title: "Retention & Progress Billing (BOQ tables)",
    description: "Enable milestone billing, retention percentage withholding, and multi-column BOQ tables.",
    featureFlag: "milestone_billing",
    businessTypes: ["subcontractor", "agency", "custom"],
    synonyms: ["retention", "progress billing", "boq", "milestone", "ipc", "payment applications"],
  },
  {
    id: "modules-seals",
    sectionId: "modules",
    anchorId: "modules-features",
    title: "Digital Seal & Signature Boxes",
    description: "Enable company stamp stamping and signature placement boxes on PDFs and templates.",
    featureFlag: "seal_stamping",
    synonyms: ["seal", "stamp", "signature box", "doc stamper", "digital stamp"],
  },

  // Accounting
  {
    id: "accounting-vat-201",
    sectionId: "accounting",
    anchorId: "accounting-exports",
    title: "UAE VAT 201 Daybook & Voucher XML Export",
    description: "Download UAE VAT 201 daybook CSVs with TRN columns and standard accounting voucher XML.",
    jurisdictions: ["uae"],
    allowed: canManage,
    requiredModules: ["sales", "customer_accounts"],
    synonyms: ["vat 201", "fta return", "daybook", "voucher xml", "accounting export", "uae audit"],
  },
  {
    id: "accounting-tally-gst",
    sectionId: "accounting",
    anchorId: "accounting-exports",
    title: "Tally Prime XML & GSTR-1 Daybook Export",
    description: "Download Tally Prime import vouchers and GSTR-1 sales registers with GSTIN breakdowns.",
    jurisdictions: ["india", "other"],
    allowed: canManage,
    requiredModules: ["sales", "customer_accounts"],
    synonyms: ["tally", "tally prime", "gstr-1", "daybook", "ca audit", "voucher xml"],
  },
  {
    id: "accounting-b2b",
    sectionId: "accounting",
    anchorId: "accounting-b2b",
    title: "Xero, QuickBooks & Ledger CSV Exports",
    description: "Export B2B invoices, credit notes, payments, and supplier purchases CSVs.",
    allowed: canManage,
    requiredModules: ["invoices", "payments"],
    synonyms: ["xero", "quickbooks", "invoices csv", "payments csv", "purchases csv", "credit notes csv"],
  },

  // Security, API & Data
  {
    id: "security-audit",
    sectionId: "security",
    anchorId: "security-audit",
    title: "Tamper-evident audit trail & access logs",
    description: "Inspect security events, actor actions, and compliance audit history.",
    allowed: canManage,
    synonyms: ["audit log", "security events", "activity trail", "compliance", "sessions"],
  },
  {
    id: "api-keys",
    sectionId: "api",
    anchorId: "api-keys",
    title: "Scoped API keys & integrations",
    description: "Create, copy, or revoke programmatic API tokens for integrations.",
    allowed: canManage,
    synonyms: ["api key", "token", "secret", "integration", "webhooks", "developer"],
  },
  {
    id: "data-export",
    sectionId: "data",
    anchorId: "data-export",
    title: "Workspace backup export & organization deletion",
    description: "Download full workspace JSON archive or schedule organization deletion.",
    allowed: (role) => role === "owner",
    synonyms: ["export workspace", "backup json", "delete organization", "archive", "danger zone"],
  },
];

export function isInternalSettingAvailable(
  item: SettingsSearchItem,
  modules: readonly string[],
  organization:
    | (Pick<Organization, "meta_json"> & {
        currency?: string;
        business_type?: string;
      })
    | null
    | undefined,
  role: Role | undefined,
): boolean {
  const sectionDef = SETTINGS_REGISTRY.find((s) => s.id === item.sectionId);
  if (!sectionDef || !isSettingAvailable(sectionDef, modules, organization, role)) {
    return false;
  }
  if (item.allowed && (!role || !item.allowed(role))) {
    return false;
  }
  if (item.requiredCapabilities && !matchesCapability(item.requiredCapabilities, modules, organization, role)) {
    return false;
  }
  if (item.requiredModules && !item.requiredModules.some((m) => modules.includes(m))) {
    return false;
  }

  const jurisdiction = orgTaxJurisdiction(organization);
  if (item.jurisdictions && !item.jurisdictions.includes(jurisdiction)) {
    return false;
  }

  if (item.businessTypes) {
    const bt = typeof organization?.business_type === "string"
      ? organization.business_type.toLowerCase()
      : "custom";
    const featureAlreadyEnabled =
      item.featureFlag ? orgHasFeature(organization, item.featureFlag) : false;
    if (bt !== "custom" && !item.businessTypes.includes(bt) && !featureAlreadyEnabled) {
      return false;
    }
  }

  return true;
}

export function searchSettings(
  query: string,
  {
    orgId,
    modules,
    organization,
    role,
  }: {
    orgId?: number | null;
    modules: readonly string[];
    organization:
      | (Pick<Organization, "meta_json"> & {
          currency?: string;
          business_type?: string;
        })
      | null
      | undefined;
    role: Role | undefined;
  },
): SettingsSearchResult[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const sectionTitleCache = new Map<string, string>();
  const getSectionLabel = (sectionId: string) => {
    const cached = sectionTitleCache.get(sectionId);
    if (cached) return cached;
    const raw = SETTINGS_REGISTRY.find((s) => s.id === sectionId);
    const label = raw ? localizeSettingsSection(raw, organization).label : sectionId;
    sectionTitleCache.set(sectionId, label);
    return label;
  };

  const results: { item: SettingsSearchResult; score: number }[] = [];
  for (const item of SETTINGS_SEARCH_ITEMS) {
    if (!isInternalSettingAvailable(item, modules, organization, role)) continue;
    const sectionLabel = getSectionLabel(item.sectionId);
    const haystack = [
      item.title,
      item.description,
      sectionLabel,
      ...item.synonyms,
    ]
      .join(" ")
      .toLowerCase();

    if (!tokens.every((token) => haystack.includes(token))) continue;

    const titleLower = item.title.toLowerCase();
    const descLower = item.description.toLowerCase();
    let score = 3;
    if (titleLower.startsWith(normalized)) score = 0;
    else if (titleLower.includes(normalized) || tokens.every((t) => titleLower.includes(t))) score = 1;
    else if (descLower.includes(normalized)) score = 2;

    const href =
      orgId != null
        ? `/org/${orgId}/settings/${item.sectionId}?focus=${encodeURIComponent(item.anchorId)}`
        : item.sectionId;

    results.push({
      item: {
        ...item,
        sectionLabel,
        href,
      },
      score,
    });
  }

  return results
    .sort((a, b) => a.score - b.score || a.item.title.localeCompare(b.item.title))
    .map((entry) => entry.item);
}
