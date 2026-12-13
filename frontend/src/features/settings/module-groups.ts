/**
 * How Settings > Modules groups the module list. Membership is by module id; an id not listed here lands in "Other",
 * so a module added to the registry later still shows up (and the Modules page tests catch the missing group).
 */
export const moduleGroupDefs: readonly {
  id: string;
  label: string;
  modules: readonly string[];
}[] = [
  {
    id: "billing",
    label: "Billing",
    modules: ["quotes", "invoices", "payments"],
  },
  {
    id: "projects",
    label: "Projects",
    modules: ["projects", "clients", "payment_applications"],
  },
  {
    id: "people",
    label: "People",
    modules: ["team", "employees", "timesheets", "payroll"],
  },
  {
    id: "documents",
    label: "Documents",
    modules: ["letters", "doc_stamper"],
  },
  {
    id: "retail",
    label: "Retail",
    modules: [
      "price_book",
      "customer_accounts",
      "sales",
      "inventory",
      "goods_ledger",
      "suppliers",
    ],
  },
];

export type ModuleGroup = { id: string; label: string; modules: string[] };

export type BusinessProfileConfig = {
  id: string;
  label: string;
  primarySolutions: readonly string[];
  primaryFeatures: readonly ("milestone_billing" | "seal_stamping")[];
  primaryModuleGroups: readonly string[];
};

const BUSINESS_PROFILES: Readonly<Record<string, BusinessProfileConfig>> = {
  subcontractor: {
    id: "subcontractor",
    label: "Subcontracting & Construction",
    primarySolutions: ["invoicing", "projects_billing", "team_hr"],
    primaryFeatures: ["milestone_billing", "seal_stamping"],
    primaryModuleGroups: ["billing", "projects", "people", "documents"],
  },
  retail: {
    id: "retail",
    label: "Direct Sales & Retail POS",
    primarySolutions: ["retail_pos", "invoicing"],
    primaryFeatures: [],
    primaryModuleGroups: ["retail", "billing"],
  },
  agency: {
    id: "agency",
    label: "Digital Agency & Consulting",
    primarySolutions: ["invoicing", "projects_billing", "team_hr"],
    primaryFeatures: ["milestone_billing", "seal_stamping"],
    primaryModuleGroups: ["billing", "projects", "people", "documents"],
  },
  professional: {
    id: "professional",
    label: "Professional Services",
    primarySolutions: ["invoicing", "team_hr"],
    primaryFeatures: ["seal_stamping"],
    primaryModuleGroups: ["billing", "documents", "people"],
  },
  custom: {
    id: "custom",
    label: "Custom Workspace",
    primarySolutions: ["invoicing", "projects_billing", "team_hr", "retail_pos"],
    primaryFeatures: ["milestone_billing", "seal_stamping"],
    primaryModuleGroups: ["billing", "projects", "people", "documents", "retail", "other"],
  },
};

export function businessProfileConfig(businessType: string | null | undefined): BusinessProfileConfig {
  const key = typeof businessType === "string" ? businessType.toLowerCase() : "custom";
  return BUSINESS_PROFILES[key] ?? BUSINESS_PROFILES.custom!;
}

/** `ids` split into the groups above (in group order, each group in its own order); leftovers go to "Other". */
export function groupModules(ids: readonly string[]): ModuleGroup[] {
  const known = new Set(ids);
  const placed = new Set<string>();
  const groups: ModuleGroup[] = moduleGroupDefs.map((group) => {
    const modules = group.modules.filter((id) => known.has(id));
    modules.forEach((id) => placed.add(id));
    return { id: group.id, label: group.label, modules };
  });
  const other = ids.filter((id) => !placed.has(id));
  if (other.length > 0)
    groups.push({ id: "other", label: "Other", modules: [...other] });
  return groups.filter((group) => group.modules.length > 0);
}
