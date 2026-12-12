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
