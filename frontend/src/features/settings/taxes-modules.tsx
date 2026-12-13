import { formatPercentagePoints, formatNumber } from "../../domain/number-format";
import { mapFormError } from "../../auth/form-errors";
import { useState, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { useForm, type Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ColumnDef } from "@tanstack/react-table";
import {
  LayoutDashboard,
  FolderKanban,
  Users,
  FileSpreadsheet,
  Receipt,
  DollarSign,
  HardHat,
  Clock,
  Calculator,
  Mail,
  Stamp,
  ShieldCheck,
  Laptop,
  Scale,
  ShoppingBag,
  Tags,
  HandCoins,
  Boxes,
  PackageOpen,
  ShoppingCart,
  Sparkles,
  Plus,
  Trash2,
  Pencil,
  Check,
} from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  FormDialog,
  ConfirmDialog,
  RHFField,
  RHFCheckbox,
  RowActions,
  InlineAlert,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type RowActionItem,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { orgHasFeature } from "../../app/capabilities";
import { useAuth } from "../../auth/provider";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationsApi } from "../../api/organizations";
import { canManage } from "../../auth/permissions";
import { ApiError, safeMessage } from "../../api/errors";
import type { TaxRate } from "../../api/resource-schemas";
import {
  taxFormSchema,
  organizationPayload,
  normalizeProfileCountry,
  orgTaxJurisdiction,
  type TaxForm,
} from "./schemas";
import { moduleLabels, presets } from "../organizations/public";
import { moduleDescription } from "../organizations/public";
import { businessProfileConfig, groupModules } from "./module-groups";
import {
  autoEnabledNotice,
  blockedOffNotice,
  enabledDependents,
  moduleRequires,
  withRequirements,
} from "../organizations/public";
import { cn } from "../../design-system/utils";
import { SettingsSection } from "../../layouts";
import { SalesTaxSection } from "./sales-tax-section";

/* =========================================================================
   Tax Dialog
   ========================================================================= */
function TaxDialog({
  current,
  close,
}: {
  current?: TaxRate;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const showIndianGst =
    jurisdiction === "india" ||
    (jurisdiction === "other" &&
      (organization.currency === "INR" || organization.currency === "₹"));
  const quickSlabs = isUae
    ? [0, 5]
    : showIndianGst
      ? [0, 5, 12, 18, 28]
      : [0, 5, 10, 15, 20];
  const [registrationRequired, setRegistrationRequired] = useState(false);
  const form = useForm<TaxForm>({
    resolver: zodResolver(taxFormSchema),
    defaultValues: {
      name: current?.name ?? "",
      percent: String(current?.percent ?? ""),
      is_default: current?.is_default ?? false,
    },
  });
  const action = useResourceAction((e) =>
    mapFormError(
      e,
      form.setError,
      Object.keys(form.getValues()) as Path<TaxForm>[],
    ),
  );

  return (
    <FormDialog
      open
      title={current ? "Edit tax rate" : "Add tax rate"}
      description="Configure tax percentage applied by default to invoices and quotes."
      submitLabel="Save tax rate"
      dirty={form.formState.isDirty}
      pending={action.pending}
      error={action.error}
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={form.handleSubmit(async (v) => {
        const country = organization.meta_json?.country;
        const requiresRegistration =
          normalizeProfileCountry(
            typeof country === "string" ? country : "",
          ) === "AE" &&
          Number(v.percent) > 0 &&
          !/^\d{15}$/.test(
            typeof organization.tax_id === "string"
              ? organization.tax_id.trim()
              : "",
          );
        setRegistrationRequired(requiresRegistration);
        if (requiresRegistration) return;
        if (
          await action.run(
            () =>
              settingsApi.saveTax(
                store.api,
                context,
                { ...v, percent: Number(v.percent) },
                current?.id,
              ),
            ["taxes"],
          )
        ) {
          form.reset(v);
          close();
        }
      })}
    >
      <div className="pt-1">
        <span className="field-label text-xs font-semibold text-muted">
          {isUae
            ? "Quick UAE VAT Rates"
            : showIndianGst
              ? "Quick GST Slabs"
              : "Quick Tax Rates"}
        </span>
        <div className="flex flex-wrap gap-1 pt-1">
          {quickSlabs.map((slab) => (
            <Button
              key={slab}
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => {
                const name = isUae
                  ? slab === 0
                    ? "VAT 0% (Zero-rated)"
                    : `VAT ${slab}% (Standard)`
                  : showIndianGst
                    ? slab === 0
                      ? "GST 0% (Exempt)"
                      : `GST ${slab}%`
                    : slab === 0
                      ? "Tax 0% (Exempt)"
                      : `VAT / Tax ${slab}%`;
                form.setValue("name", name, {
                  shouldDirty: true,
                  shouldValidate: true,
                });
                form.setValue("percent", String(slab), {
                  shouldDirty: true,
                  shouldValidate: true,
                });
              }}
            >
              {slab}%
            </Button>
          ))}
        </div>
      </div>
      <RHFField
        control={form.control}
        name="name"
        label="Name"
        required
        inputProps={{
          placeholder: isUae
            ? "e.g. Standard VAT (5%)"
            : showIndianGst
              ? "e.g. GST (18%)"
              : "e.g. Standard VAT (5%)",
        }}
      />
      <RHFField
        control={form.control}
        name="percent"
        label="Percent"
        required
        inputProps={{
          inputMode: "decimal",
          placeholder: showIndianGst ? "18.00" : "5.00",
        }}
      />
      {Number(form.watch("percent")) > 0 && showIndianGst && (
        <div className="p-2 border bg-subtle text-xs text-muted flex flex-col gap-1">
          <span className="font-semibold text-foreground">GST Profile Breakdown:</span>
          <span>• Intra-State (same state): CGST {formatNumber(Number(form.watch("percent")) / 2, { maximumFractionDigits: 2 })}% + SGST {formatNumber(Number(form.watch("percent")) / 2, { maximumFractionDigits: 2 })}%</span>
          <span>• Inter-State (other state): IGST {formatNumber(Number(form.watch("percent")), { maximumFractionDigits: 2 })}%</span>
        </div>
      )}
      {isUae && Number(form.watch("percent")) > 0 && (
        <div className="p-2 border bg-subtle text-xs text-muted flex flex-col gap-1">
          <span className="font-semibold text-foreground">UAE VAT Summary:</span>
          <span>
            • Standard-rated supply at{" "}
            {formatNumber(Number(form.watch("percent")), {
              maximumFractionDigits: 2,
            })}
            %, printed alongside your 15-digit FTA TRN.
          </span>
        </div>
      )}
      <RHFCheckbox
        control={form.control}
        name="is_default"
        label="Default tax rate"
      />
      {registrationRequired && (
        <InlineAlert tone="error">
          Add a valid 15-digit TRN in the organization profile before enabling a
          positive UAE tax rate.{" "}
          <Link to={`/org/${context.orgId}/settings/profile`}>
            Update organization profile
          </Link>
          .
        </InlineAlert>
      )}
    </FormDialog>
  );
}

/* =========================================================================
   Taxes & VAT Section
   ========================================================================= */
export function TaxesSection() {
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const jurisdiction = orgTaxJurisdiction(organization);
  const isUae = jurisdiction === "uae";
  const showIndianGst =
    jurisdiction === "india" ||
    (jurisdiction === "other" &&
      (organization.currency === "INR" || organization.currency === "₹"));
  const query = useTaxes();
  const action = useResourceAction();
  const [editing, setEditing] = useState<TaxRate | "new" | null>(null);
  const [removal, setRemoval] = useState<TaxRate | null>(null);

  const columns = useMemo<ColumnDef<TaxRate>[]>(
    () => [
      tableTextColumn({
        accessorKey: "name",
        header: "Tax Rate Name",
        cell: ({ row }) => (
          <span className="font-medium">{row.original.name}</span>
        ),
      }),
      tableAmountColumn({
        accessorKey: "percent",
        header: "Percentage",
        cell: ({ row }) => formatPercentagePoints(Number(row.original.percent)),
      }),
      ...(showIndianGst
        ? [
            tableTextColumn<TaxRate>({
              id: "gst_profile",
              header: "GST Profile Breakdown",
              cell: ({ row }) => {
                const p = Number(row.original.percent);
                if (p <= 0)
                  return (
                    <span className="text-muted text-xs">
                      Exempt / Zero-rated
                    </span>
                  );
                const half = formatNumber(p / 2, { maximumFractionDigits: 2 });
                return (
                  <div className="text-xs text-muted flex flex-col">
                    <span className="font-medium text-foreground">
                      Intra-State: CGST {half}% + SGST {half}%
                    </span>
                    <span>
                      Inter-State: IGST{" "}
                      {formatNumber(p, { maximumFractionDigits: 2 })}%
                    </span>
                  </div>
                );
              },
            }),
          ]
        : isUae
          ? [
              tableTextColumn<TaxRate>({
                id: "vat_treatment",
                header: "UAE VAT Treatment",
                cell: ({ row }) => {
                  const p = Number(row.original.percent);
                  return (
                    <span className="text-xs text-muted">
                      {p <= 0 ? "Zero-rated / Exempt (0%)" : `Standard VAT (${formatNumber(p, { maximumFractionDigits: 2 })}%)`}
                    </span>
                  );
                },
              }),
            ]
          : []),
      tableTokenColumn({
        accessorKey: "is_default",
        header: "Default Status",
        cell: ({ row }) =>
          row.original.is_default ? (
            <Badge tone="success">
              <Check aria-hidden="true" /> Default Rate
            </Badge>
          ) : (
            <span className="text-muted">-</span>
          ),
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          enableSorting: false,
          cell: ({ row }) => {
            const rate = row.original;
            const items: RowActionItem[] = canManage(role)
              ? [
                  {
                    label: "Archive tax rate",
                    icon: <Trash2 />,
                    destructive: true,
                    onSelect: () => window.setTimeout(() => setRemoval(rate), 0),
                  },
                ]
              : [];
            return (
              <RowActions
                subject={rate.name}
                primary={
                  role !== "viewer"
                    ? {
                        label: "Edit",
                        icon: <Pencil />,
                        onSelect: () => setEditing(rate),
                      }
                    : undefined
                }
                items={items}
              />
            );
          },
        },
        "actions",
      ),
    ],
    [role, showIndianGst, isUae],
  );

  async function populateRegionalRates() {
    if (!isUae && !showIndianGst) return;
    const existing = query.data ?? [];
    const slabs = isUae
      ? [
          { name: "VAT 0% (Zero-rated)", percent: 0, is_default: false },
          { name: "VAT 5% (Standard)", percent: 5, is_default: existing.length === 0 },
        ]
      : [
          { name: "GST 0% (Exempt)", percent: 0, is_default: false },
          { name: "GST 5%", percent: 5, is_default: false },
          { name: "GST 12%", percent: 12, is_default: false },
          { name: "GST 18%", percent: 18, is_default: existing.length === 0 },
          { name: "GST 28%", percent: 28, is_default: false },
        ];
    await action.run(
      async () => {
        for (const slab of slabs) {
          if (!existing.some((r) => Math.abs(Number(r.percent) - slab.percent) < 0.01)) {
            await settingsApi.saveTax(store.api, context, slab);
          }
        }
      },
      ["taxes"],
      isUae ? "Standard UAE VAT rates added." : "Standard Indian GST slabs added.",
    );
  }

  return (
    <div className="settings-section-stack">
      <SettingsSection
        settingId="taxes-rates"
        title="Taxes & VAT rates"
        description={
          isUae
            ? "Define UAE Federal Tax Authority (FTA) VAT rates applied to commercial documents and retail sales."
            : showIndianGst
              ? "Define Indian GST slabs applied to commercial documents and retail sales."
              : "Define regional sales tax or VAT rates applied to commercial documents."
        }
        actions={
          role !== "viewer" && (
            <div className="flex flex-wrap items-center gap-2">
              {(isUae || showIndianGst) && (
                <Button
                  variant="secondary"
                  onClick={() => void populateRegionalRates()}
                  pending={action.pending}
                >
                  {isUae ? "Add standard UAE VAT rates" : "Add standard GST slabs"}
                </Button>
              )}
              <Button onClick={() => setEditing("new")}>
                <Plus aria-hidden="true" />
                Add tax rate
              </Button>
            </div>
          )
        }
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
        <DataTable
          mode="client"
          variant="embedded"
          label="Tax rates"
          columns={columns}
          data={query.data ?? []}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />
      </SettingsSection>

      <SalesTaxSection />

      {editing && (
        <TaxDialog
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}

      {removal && (
        <ConfirmDialog
          open
          title="Archive tax rate"
          description={`Archive "${removal.name}" (${formatPercentagePoints(Number(removal.percent))})? Historical documents retain their calculations. If this is the default, choose another default after archiving.`}
          confirmLabel="Confirm archive"
          onOpenChange={(open) => {
            if (!open) setRemoval(null);
          }}
          onConfirm={async () => {
            if (
              !(await action.run(
                () => settingsApi.archiveTax(store.api, context, removal.id),
                ["taxes"],
              ))
            )
              throw Error("Archive failed");
            setRemoval(null);
          }}
        />
      )}
    </div>
  );
}

/* =========================================================================
   Modules & Features Section
   ========================================================================= */
const MODULE_CONFIG: Record<
  string,
  {
    icon: typeof LayoutDashboard;
    isCore?: boolean;
  }
> = {
  dashboard: {
    icon: LayoutDashboard,
    isCore: true,
  },
  projects: {
    icon: FolderKanban,
  },
  clients: {
    icon: Users,
  },
  quotes: {
    icon: FileSpreadsheet,
  },
  invoices: {
    icon: Receipt,
  },
  payments: {
    icon: DollarSign,
  },
  employees: {
    icon: HardHat,
  },
  timesheets: {
    icon: Clock,
  },
  payroll: {
    icon: Calculator,
  },
  letters: {
    icon: Mail,
  },
  payment_applications: {
    icon: FileSpreadsheet,
  },
  doc_stamper: {
    icon: Stamp,
  },
  price_book: {
    icon: Tags,
  },
  customer_accounts: {
    icon: HandCoins,
  },
  sales: {
    icon: ShoppingCart,
  },
  inventory: {
    icon: Boxes,
  },
  goods_ledger: {
    icon: PackageOpen,
  },
  team: {
    icon: ShieldCheck,
    isCore: true,
  },
};

const PRESET_ICONS: Record<string, typeof HardHat> = {
  subcontractor: HardHat,
  agency: Laptop,
  professional: Scale,
  retail: ShoppingBag,
  custom: Sparkles,
};

const PRESET_DESCRIPTIONS: Record<string, string> = {
  subcontractor:
    "Projects, estimates, invoices, payment applications, payments, and document stamping.",
  agency: "Project delivery, client billing, payments, and employee records.",
  professional: "Client billing, proposals, letters, and document stamping.",
  retail:
    "Clients, invoices, payments, a price book, customer credit accounts, and a sales register.",
  custom: "All available modules, ready for your own configuration.",
};

type SolutionBundle = {
  id: string;
  label: string;
  description: string;
  modules: readonly string[];
  icon: typeof Receipt;
};

const SOLUTION_BUNDLES: readonly SolutionBundle[] = [
  {
    id: "invoicing",
    label: "Invoicing & Quotes",
    description:
      "Create quotes and estimates, issue tax invoices, and record customer payments.",
    modules: ["clients", "quotes", "invoices", "payments"],
    icon: Receipt,
  },
  {
    id: "projects_billing",
    label: "Projects & Progress Billing",
    description:
      "Track project scopes, milestones, contracts, and subcontractor payment applications.",
    modules: ["projects", "clients", "payment_applications"],
    icon: FolderKanban,
  },
  {
    id: "team_hr",
    label: "Team, Timesheets & HR Letters",
    description:
      "Manage employees, work logs, payroll runs, undertaking/HR letters, and PDF stamping.",
    modules: ["employees", "timesheets", "payroll", "letters", "doc_stamper"],
    icon: HardHat,
  },
  {
    id: "retail_pos",
    label: "Retail POS & Inventory",
    description:
      "Run over-the-counter sales with a price book, credit accounts, stock control, and suppliers.",
    modules: [
      "clients",
      "price_book",
      "customer_accounts",
      "sales",
      "inventory",
      "goods_ledger",
      "suppliers",
    ],
    icon: ShoppingCart,
  },
];

const FEATURE_FLAGS: readonly {
  key: "milestone_billing" | "seal_stamping";
  label: string;
  description: string;
  icon: typeof Stamp;
}[] = [
  {
    key: "milestone_billing",
    label: "Retention & Progress Billing",
    description:
      "Unlock milestone invoicing, retention withholding, and multi-column BOQ tables.",
    icon: FileSpreadsheet,
  },
  {
    key: "seal_stamping",
    label: "Digital Seal & Signature Boxes",
    description:
      "Enable company seal stamping and signature field placement on PDFs and templates.",
    icon: Stamp,
  },
];

type ModuleChange =
  | { kind: "hide"; id: string; label: string; enabled: string[] }
  | {
      kind: "solution";
      id: string;
      label: string;
      enabled: string[];
      hide: string[];
    }
  | {
      kind: "preset";
      id: string;
      label: string;
      enabled: string[];
      hide: string[];
      show: string[];
    };

const CORE_MODULES = ["dashboard", "team"];
const moduleName = (id: string) =>
  moduleLabels[id as keyof typeof moduleLabels] ?? id;

export function ModulesSection() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  // A dependency notice belongs to the module row that caused it (`rowId`); one without a row is shown above the list.
  const [ruleNotice, setRuleNotice] = useState<{
    tone: "info" | "warning";
    text: string;
    rowId?: string;
  } | null>(null);
  // The module whose switch started the save in flight, so a refusal is shown beside it.
  const saving = useRef<string | undefined>(undefined);
  // A 422 from the server means the chosen set broke a module dependency the UI rules should have caught.
  const action = useResourceAction((error) => {
    if (error instanceof ApiError && error.status === 422)
      setRuleNotice({
        tone: "warning",
        rowId: saving.current,
        text: "Some of these modules depend on each other: Inventory needs Price book, Customer accounts and Goods held need Clients, and Sales needs Customer accounts. Adjust the selection and try again.",
      });
  });
  const [change, setChange] = useState<ModuleChange | null>(null);
  const [optimisticModules, setOptimisticModules] = useState<string[] | null>(null);
  const [showOtherBusinessModules, setShowOtherBusinessModules] = useState(false);
  const activeModules = optimisticModules ?? modules;
  const manage = canManage(role);
  const isOn = (id: string) =>
    activeModules.includes(id) || CORE_MODULES.includes(id);
  const profileConfig = businessProfileConfig(organization.business_type);
  const jurisdiction = orgTaxJurisdiction(organization);
  const countryBadge =
    jurisdiction === "uae"
      ? "United Arab Emirates (VAT)"
      : jurisdiction === "india"
        ? "India (GST)"
        : "Standard / International";
  const visibleSolutions = SOLUTION_BUNDLES.filter(
    (solution) =>
      showOtherBusinessModules ||
      profileConfig.primarySolutions.includes(solution.id) ||
      solution.modules
        .filter((m) => m !== "clients")
        .some((m) => activeModules.includes(m)),
  );
  const visibleFeatures = FEATURE_FLAGS.filter(
    (feature) =>
      showOtherBusinessModules ||
      profileConfig.primaryFeatures.includes(feature.key) ||
      orgHasFeature(organization, feature.key),
  );
  const hasHiddenCrossIndustry =
    visibleSolutions.length < SOLUTION_BUNDLES.length ||
    visibleFeatures.length < FEATURE_FLAGS.length;

  async function save(enabled_modules: string[], rowId?: string) {
    saving.current = rowId;
    setRuleNotice(null);
    setOptimisticModules(enabled_modules);
    try {
      const success = await action.run(
        () =>
          organizationsApi.updateModules(store.api, context, {
            enabled_modules: [...new Set([...enabled_modules, ...CORE_MODULES])],
          }),
        ["modules"],
        "Modules updated.",
      );
      return success;
    } finally {
      setOptimisticModules(null);
    }
  }

  async function savePreset(businessType: string, enabled_modules: string[]) {
    saving.current = undefined;
    setRuleNotice(null);
    const deduped = [...new Set([...enabled_modules, ...CORE_MODULES])];
    setOptimisticModules(deduped);
    try {
      const success = await action.run(
        () =>
          organizationsApi.applyPreset(store.api, context, {
            business_type: businessType,
            enabled_modules: deduped,
          }),
        ["modules", "organization"],
        "Preset applied.",
      );
      return success;
    } finally {
      setOptimisticModules(null);
    }
  }

  /** Hiding modules is confirmed first (data stays); turning modules on needs no confirmation. */
  function applyPreset(
    id: string,
    label: string,
    presetModules: readonly string[],
  ) {
    const next = new Set([...presetModules, ...CORE_MODULES]);
    const ids = Object.keys(moduleLabels);
    const hide = ids.filter((moduleId) => isOn(moduleId) && !next.has(moduleId));
    const show = ids.filter((moduleId) => !isOn(moduleId) && next.has(moduleId));
    if (hide.length === 0) {
      void savePreset(id, [...presetModules]);
      return;
    }
    setChange({
      kind: "preset",
      id,
      label,
      enabled: [...presetModules],
      hide,
      show,
    });
  }

  function toggleSolution(solution: SolutionBundle) {
    if (!manage || action.pending) return;
    const allEnabled = solution.modules.every((m) => isOn(m));
    if (!allEnabled) {
      const next = withRequirements([...activeModules, ...solution.modules]);
      void save(next);
      return;
    }
    const bundleSet = new Set(solution.modules);
    const externalActive = activeModules.filter((m) => !bundleSet.has(m));
    const next = [...new Set([...withRequirements(externalActive), ...CORE_MODULES])];
    const nextSet = new Set(next);
    const hide = solution.modules.filter((m) => isOn(m) && !nextSet.has(m));
    if (hide.length === 0) return;
    setChange({
      kind: "solution",
      id: solution.id,
      label: solution.label,
      enabled: next,
      hide,
    });
  }

  async function toggleFeatureFlag(
    flag: "milestone_billing" | "seal_stamping",
    enabledNext: boolean,
  ) {
    if (!manage || action.pending) return;
    const existingMeta =
      organization.meta_json &&
      typeof organization.meta_json === "object" &&
      !Array.isArray(organization.meta_json)
        ? organization.meta_json
        : {};
    const existingFeatures =
      existingMeta.features &&
      typeof existingMeta.features === "object" &&
      !Array.isArray(existingMeta.features)
        ? (existingMeta.features as Record<string, unknown>)
        : {};
    await action.run(
      () =>
        settingsApi.saveOrganization(
          store.api,
          context,
          organizationPayload(organization, {
            meta_json: {
              ...existingMeta,
              features: {
                ...existingFeatures,
                [flag]: enabledNext,
              },
            },
          }),
        ),
      ["organization"],
      "Feature updated.",
    );
  }

  /** One module: its switch row with name, sentence, "Needs" chip, and any dependency notice that row caused. */
  function renderModule(id: string) {
    const label = moduleName(id);
    const config = MODULE_CONFIG[id] ?? { icon: FolderKanban };
    const Icon = config.icon;
    const isCore = config.isCore || CORE_MODULES.includes(id);
    const isEnabled = isOn(id);
    const hintId = `settings-module-${id}-hint`;
    const descriptionId = `settings-module-${id}-description`;
    const needs = (moduleRequires[id] ?? []).map(moduleName);
    const notice = ruleNotice?.rowId === id ? ruleNotice : null;

    const toggle = () => {
      if (!manage || action.pending || isCore) return;
      if (isEnabled) {
        // Modules other enabled modules depend on stay on until the dependents are turned off.
        const dependents = enabledDependents(id, activeModules);
        if (dependents.length > 0) {
          setRuleNotice({
            tone: "warning",
            rowId: id,
            text: blockedOffNotice(id, dependents),
          });
          return;
        }
        setRuleNotice(null);
        setChange({
          kind: "hide",
          id,
          label,
          enabled: activeModules.filter((m) => m !== id),
        });
        return;
      }
      // Turning a module on also turns on the modules it needs.
      const next = withRequirements([...activeModules, id]);
      setOptimisticModules(next);
      // Requirements are chained (Sales -> Customer accounts -> Clients): name everything that was added.
      const added = next.filter(
        (need) => need !== id && !activeModules.includes(need),
      );
      void save(next, id).then((saved) => {
        if (saved && added.length > 0)
          setRuleNotice({
            tone: "info",
            rowId: id,
            text: autoEnabledNotice(id, added),
          });
      });
    };

    return (
      <div key={id} className="settings-module-item">
        <Button
          variant="ghost"
          role="switch"
          aria-checked={isEnabled}
          aria-label={label}
          aria-describedby={
            [descriptionId, isCore ? hintId : undefined]
              .filter(Boolean)
              .join(" ")
          }
          disabled={!manage || isCore}
          onClick={toggle}
          className={cn("settings-module-row", isEnabled && "is-enabled")}
        >
          <span className="settings-module-main">
            <span className="settings-module-icon">
              <Icon aria-hidden="true" />
            </span>
            <span className="settings-module-text">
              <span className="settings-module-name">
                {label}
                {isCore && <Badge>Core</Badge>}
              </span>
              <span id={descriptionId} className="settings-module-description">
                {moduleDescription(id)}
                {needs.length > 0 && (
                  <>
                    {" "}
                    <Badge tone="info" className="settings-module-needs">
                      Needs: {needs.join(", ")}
                    </Badge>
                  </>
                )}
              </span>
            </span>
          </span>
          <span className="settings-module-state">
            {isCore && (
              <span id={hintId} className="settings-module-locked">
                Always on
              </span>
            )}
            <span aria-hidden="true" className="settings-switch">
              <span className="settings-switch-thumb" />
            </span>
          </span>
        </Button>
        {notice && (
          <div className="settings-module-notice">
            <InlineAlert tone={notice.tone}>{notice.text}</InlineAlert>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="settings-section-stack">
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {ruleNotice && ruleNotice.rowId === undefined && (
        <InlineAlert tone={ruleNotice.tone}>{ruleNotice.text}</InlineAlert>
      )}
      {!manage && (
        <InlineAlert tone="info">
          Only organization owners and administrators can change apps and features.
        </InlineAlert>
      )}

      <div className="settings-card flex flex-wrap items-center justify-between gap-2 p-4">
        <div className="space-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Active Workspace Profile
          </p>
          <p className="text-sm font-medium text-foreground">
            {profileConfig.label} · {countryBadge}
          </p>
        </div>
        {hasHiddenCrossIndustry && (
          <Badge tone="neutral">Tailored to your setup</Badge>
        )}
      </div>

      <SettingsSection
        settingId="modules-solutions"
        title="Solutions & Capabilities"
        description="Enable the business workflows your team uses. Disabling an app hides its navigation while preserving every saved record."
      >
        <div className="settings-preset-grid">
          {visibleSolutions.map((solution) => {
            const Icon = solution.icon;
            const activeCount = solution.modules.filter((m) => isOn(m)).length;
            const allEnabled = activeCount === solution.modules.length;
            const partial = activeCount > 0 && !allEnabled;

            return (
              <div
                key={solution.id}
                className={cn("settings-preset", allEnabled && "is-active")}
              >
                <div className="settings-preset-heading">
                  <span className="settings-module-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <h3>{solution.label}</h3>
                  <span className="ml-auto">
                    {allEnabled ? (
                      <Badge tone="success">Active</Badge>
                    ) : partial ? (
                      <Badge tone="info">Partial</Badge>
                    ) : (
                      <Badge>Off</Badge>
                    )}
                  </span>
                </div>
                <p className="settings-muted">{solution.description}</p>
                <div className="settings-preset-footer">
                  <span className="settings-muted">
                    {activeCount} / {solution.modules.length} modules
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    role="switch"
                    aria-checked={allEnabled}
                    aria-label={solution.label}
                    variant={allEnabled ? "secondary" : "primary"}
                    disabled={!manage || action.pending}
                    onClick={() => toggleSolution(solution)}
                  >
                    {allEnabled ? "Turn off" : partial ? "Enable all" : "Enable"}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </SettingsSection>

      {visibleFeatures.length > 0 && (
        <SettingsSection
          settingId="modules-features"
          title="Document & Billing Features"
          description="Optional capabilities that adapt forms, document studios, and tables without changing your enabled apps."
        >
          <div className="settings-module-list">
            {visibleFeatures.map((feature) => {
              const Icon = feature.icon;
              const enabledFlag = orgHasFeature(organization, feature.key);
              const descId = `settings-feature-${feature.key}-desc`;
              return (
                <div key={feature.key} className="settings-module-item">
                  <Button
                    type="button"
                    variant="ghost"
                    role="switch"
                    aria-checked={enabledFlag}
                    aria-label={feature.label}
                    aria-describedby={descId}
                    disabled={!manage || action.pending}
                    onClick={() => void toggleFeatureFlag(feature.key, !enabledFlag)}
                    className={cn(
                      "settings-module-row",
                      enabledFlag && "is-enabled",
                    )}
                  >
                    <span className="settings-module-main">
                      <span className="settings-module-icon">
                        <Icon aria-hidden="true" />
                      </span>
                      <span className="settings-module-text">
                        <span className="settings-module-name">
                          {feature.label}
                        </span>
                        <span id={descId} className="settings-module-description">
                          {feature.description}
                        </span>
                      </span>
                    </span>
                    <span className="settings-module-state">
                      <span aria-hidden="true" className="settings-switch">
                        <span className="settings-switch-thumb" />
                      </span>
                    </span>
                  </Button>
                </div>
              );
            })}
          </div>
        </SettingsSection>
      )}

      <details className="settings-card settings-advanced-drawer">
        <summary>Advanced: Industry presets &amp; individual modules</summary>
        <div className="settings-advanced-body">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
            <p className="settings-muted">
              Core platform services (Dashboard, Team &amp; Accounts) remain always on.
            </p>
            {(hasHiddenCrossIndustry || showOtherBusinessModules) && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setShowOtherBusinessModules((v) => !v)}
              >
                {showOtherBusinessModules
                  ? "Show only setup modules"
                  : "Show all business modules"}
              </Button>
            )}
          </div>

          {manage && (
            <SettingsSection
              title="Industry presets"
              description="Apply an industry bundle of modules and default commercial settings."
            >
              <div className="settings-preset-grid">
                {Object.entries(presets).map(([id, preset]) => {
                  const Icon = PRESET_ICONS[id] ?? Sparkles;
                  const isMatch =
                    preset.modules.length === modules.length &&
                    preset.modules.every((m) => modules.includes(m));

                  return (
                    <div
                      key={id}
                      className={cn("settings-preset", isMatch && "is-active")}
                    >
                      <div className="settings-preset-heading">
                        <span className="settings-module-icon">
                          <Icon aria-hidden="true" />
                        </span>
                        <h3>{preset.label}</h3>
                      </div>
                      <p className="settings-muted">{PRESET_DESCRIPTIONS[id]}</p>
                      <div className="settings-preset-footer">
                        <span className="settings-muted">
                          {preset.modules.length} modules
                        </span>
                        <Button
                          size="sm"
                          aria-label={`Apply preset: ${preset.label}`}
                          variant={isMatch ? "secondary" : "ghost"}
                          disabled={action.pending || isMatch}
                          onClick={() => applyPreset(id, preset.label, preset.modules)}
                        >
                          {isMatch ? "Current preset" : "Apply preset"}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </SettingsSection>
          )}

          <SettingsSection
            title="Individual modules"
            description="Fine-tune individual platform modules. Disabling a module hides its navigation while keeping all saved data."
          >
            {groupModules(Object.keys(moduleLabels)).map((group) => (
              <section
                key={group.id}
                className="settings-module-group"
                aria-labelledby={`settings-module-group-${group.id}`}
              >
                <h3
                  id={`settings-module-group-${group.id}`}
                  className="settings-module-group-title"
                >
                  {group.label}
                </h3>
                <div className="settings-module-list">
                  {group.modules.map((id) => renderModule(id))}
                </div>
              </section>
            ))}
          </SettingsSection>
        </div>
      </details>

      {change && (
        <ConfirmDialog
          open
          destructive={false}
          title={
            change.kind === "hide"
              ? `Hide ${change.label}?`
              : change.kind === "solution"
                ? `Turn off ${change.label}?`
                : `Apply preset: ${change.label}?`
          }
          description={
            change.kind === "hide"
              ? `${change.label} will disappear from menus and forms for everyone in this organization. Nothing is deleted: all of its data is kept and returns when you turn the module back on.`
              : change.kind === "solution"
                ? `Turning off ${change.label} hides ${change.hide.map(moduleName).join(", ")} for everyone in this organization. Nothing is deleted: all records remain safe and return if you re-enable them.`
                : `This preset hides ${change.hide.map(moduleName).join(", ")}${
                    change.show.length > 0
                      ? ` and turns on ${change.show.map(moduleName).join(", ")}`
                      : ""
                  }, and updates default terms and workflow capabilities. Nothing is deleted: data in hidden modules is kept and returns when you turn them back on.`
          }
          confirmLabel={
            change.kind === "hide"
              ? "Hide module"
              : change.kind === "solution"
                ? "Turn off"
                : "Apply preset"
          }
          onOpenChange={(open) => {
            if (!open) setChange(null);
          }}
          onConfirm={async () => {
            if (change.kind === "preset") {
              await savePreset(change.id, change.enabled);
            } else if (change.kind === "solution") {
              await save(change.enabled);
            } else {
              await save(change.enabled, change.id);
            }
            setChange(null);
          }}
        />
      )}
    </div>
  );
}
