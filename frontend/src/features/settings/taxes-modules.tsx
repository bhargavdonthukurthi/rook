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
import { useAuth } from "../../auth/provider";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationsApi } from "../../api/organizations";
import { canManage } from "../../auth/permissions";
import { ApiError, safeMessage } from "../../api/errors";
import type { TaxRate } from "../../api/resource-schemas";
import {
  taxFormSchema,
  normalizeProfileCountry,
  orgTaxJurisdiction,
  type TaxForm,
} from "./schemas";
import { moduleLabels, presets } from "../organizations/presets";
import { moduleDescription } from "../organizations/module-descriptions";
import { groupModules } from "./module-groups";
import {
  autoEnabledNotice,
  blockedOffNotice,
  enabledDependents,
  moduleRequires,
  withRequirements,
} from "../organizations/module-rules";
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
                    label: "Delete tax rate",
                    icon: <Trash2 />,
                    destructive: true,
                    onSelect: () => setRemoval(rate),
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
          title="Delete tax rate"
          description={`Permanently delete "${removal.name}" (${formatPercentagePoints(Number(removal.percent))})? Historical documents retain their recorded calculations.`}
          confirmLabel="Confirm deletion"
          onOpenChange={(open) => {
            if (!open) setRemoval(null);
          }}
          onConfirm={async () => {
            if (
              !(await action.run(
                () => settingsApi.removeTax(store.api, context, removal.id),
                ["taxes"],
              ))
            )
              throw Error("Delete failed");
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

type ModuleChange =
  | { kind: "hide"; id: string; label: string; enabled: string[] }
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
  const { context, role, modules } = useWorkspace();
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
  const activeModules = optimisticModules ?? modules;
  const manage = canManage(role);
  const isOn = (id: string) =>
    activeModules.includes(id) || CORE_MODULES.includes(id);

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
          Only organization owners and administrators can change modules.
        </InlineAlert>
      )}
      {manage && (
        <SettingsSection
          title="Industry presets"
          description="Choose the modules that fit your business. You can adjust individual modules below."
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
          <p className="settings-muted">
            Applying a preset updates active modules, default due days, payment
            terms, and workflow capabilities. Saved currency, branding, and
            existing document records are safely preserved.
          </p>
        </SettingsSection>
      )}

      <SettingsSection
        title="Platform modules"
        description="Disabling a module hides its menus and forms. All underlying data is preserved."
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

      {change && (
        <ConfirmDialog
          open
          destructive={false}
          title={
            change.kind === "hide"
              ? `Hide ${change.label}?`
              : `Apply preset: ${change.label}?`
          }
          description={
            change.kind === "hide"
              ? `${change.label} will disappear from menus and forms for everyone in this organization. Nothing is deleted: all of its data is kept and returns when you turn the module back on.`
              : `This preset hides ${change.hide.map(moduleName).join(", ")}${
                  change.show.length > 0
                    ? ` and turns on ${change.show.map(moduleName).join(", ")}`
                    : ""
                }, and updates default terms and workflow capabilities. Nothing is deleted: data in hidden modules is kept and returns when you turn them back on.`
          }
          confirmLabel={change.kind === "hide" ? "Hide module" : "Apply preset"}
          onOpenChange={(open) => {
            if (!open) setChange(null);
          }}
          onConfirm={async () => {
            if (change.kind === "preset") {
              await savePreset(change.id, change.enabled);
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
