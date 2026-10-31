import { formatPercentagePoints } from "../../domain/number-format";
import { mapFormError } from "../../auth/form-errors";
import { useState, useMemo } from "react";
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
  type TaxForm,
} from "./schemas";
import { moduleLabels, presets } from "../organizations/presets";
import {
  autoEnabledNotice,
  blockedOffNotice,
  enabledDependents,
  missingRequirements,
  withRequirements,
} from "../organizations/module-rules";
import { cn } from "../../design-system/utils";
import { SettingsSection } from "../../layouts";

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
      <RHFField
        control={form.control}
        name="name"
        label="Name"
        required
        inputProps={{ placeholder: "e.g. Standard VAT (5%) or GST (18%)" }}
      />
      <RHFField
        control={form.control}
        name="percent"
        label="Percent"
        required
        inputProps={{
          inputMode: "decimal",
          placeholder: "5.00",
        }}
      />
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
  const { context, role } = useWorkspace();
  const query = useTaxes();
  const action = useResourceAction();
  const [editing, setEditing] = useState<TaxRate | "new" | null>(null);
  const [removal, setRemoval] = useState<TaxRate | null>(null);

  const columns = useMemo<ColumnDef<TaxRate>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Tax Rate Name",
        cell: ({ row }) => (
          <span className="font-medium">{row.original.name}</span>
        ),
      },
      {
        accessorKey: "percent",
        header: "Percentage",
        meta: { align: "right" },
        cell: ({ row }) => formatPercentagePoints(Number(row.original.percent)),
      },
      {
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
      },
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
    ],
    [role],
  );

  return (
    <div className="settings-section-stack">
      <SettingsSection
        title="Taxes & VAT rates"
        description="Define regional sales tax, VAT, or GST applied to commercial documents."
        actions={
          role !== "viewer" && (
            <Button onClick={() => setEditing("new")}>
              <Plus aria-hidden="true" />
              Add tax rate
            </Button>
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
    description: string;
    isCore?: boolean;
  }
> = {
  dashboard: {
    icon: LayoutDashboard,
    description: "Executive KPIs, cashflow runway, and pending approvals.",
    isCore: true,
  },
  projects: {
    icon: FolderKanban,
    description: "Contracts, BOQ milestones, site tracking, and profitability.",
  },
  clients: {
    icon: Users,
    description: "Customer directory, billing addresses, and credit profiles.",
  },
  quotes: {
    icon: FileSpreadsheet,
    description: "Commercial estimates, cost breakdowns, and client proposals.",
  },
  invoices: {
    icon: Receipt,
    description: "Tax invoices, retention withholding, and payment schedules.",
  },
  payments: {
    icon: DollarSign,
    description:
      "Incoming payment recording, bank reconciliation, and receipts.",
  },
  employees: {
    icon: HardHat,
    description:
      "Staff directory, worker contracts, and workforce obligations.",
  },
  timesheets: {
    icon: Clock,
    description: "Daily work logs, project hour allocations, and approvals.",
  },
  payroll: {
    icon: Calculator,
    description: "Monthly salary generation, deductions, and pay slips.",
  },
  letters: {
    icon: Mail,
    description: "Formal correspondence, letters of intent, and memos.",
  },
  doc_stamper: {
    icon: Stamp,
    description: "Official stamp and signature compositing on PDF files.",
  },
  price_book: {
    icon: Tags,
    description: "Items with prices, SKUs, barcodes, categories and CSV import.",
  },
  customer_accounts: {
    icon: HandCoins,
    description:
      "Credit sales, payments, returns and customer statements. Needs Clients.",
  },
  inventory: {
    icon: Boxes,
    description:
      "Stock on hand, movements and automatic deduction on sales. Needs Price book.",
  },
  goods_ledger: {
    icon: PackageOpen,
    description:
      "Goods you hold for customers: received, released, still held. Needs Clients.",
  },
  team: {
    icon: ShieldCheck,
    description:
      "User accounts, role-based access control, and workspace invites.",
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
    "Projects, estimates, invoices, payments, and document stamping.",
  agency: "Project delivery, client billing, payments, and employee records.",
  professional: "Client billing, proposals, letters, and document stamping.",
  retail:
    "Clients, invoices, payments, a price book, and customer credit accounts.",
  custom: "All available modules, ready for your own configuration.",
};

type ModuleChange =
  | { kind: "hide"; id: string; label: string; enabled: string[] }
  | {
      kind: "preset";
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
  const [ruleNotice, setRuleNotice] = useState<{
    tone: "info" | "warning";
    text: string;
  } | null>(null);
  // A 422 from the server means the chosen set broke a module dependency the UI rules should have caught.
  const action = useResourceAction((error) => {
    if (error instanceof ApiError && error.status === 422)
      setRuleNotice({
        tone: "warning",
        text: "Some of these modules depend on each other: Inventory needs Price book, and Customer accounts and Goods held need Clients. Adjust the selection and try again.",
      });
  });
  const [change, setChange] = useState<ModuleChange | null>(null);
  const manage = canManage(role);
  const isOn = (id: string) =>
    modules.includes(id) || CORE_MODULES.includes(id);

  async function save(enabled_modules: string[]) {
    setRuleNotice(null);
    return action.run(
      () =>
        organizationsApi.updateModules(store.api, context, {
          enabled_modules: [...new Set([...enabled_modules, ...CORE_MODULES])],
        }),
      ["modules"],
      "Modules updated.",
    );
  }

  /** Hiding modules is confirmed first (data stays); turning modules on needs no confirmation. */
  function applyPreset(label: string, presetModules: readonly string[]) {
    const next = new Set([...presetModules, ...CORE_MODULES]);
    const ids = Object.keys(moduleLabels);
    const hide = ids.filter((id) => isOn(id) && !next.has(id));
    const show = ids.filter((id) => !isOn(id) && next.has(id));
    if (hide.length === 0) {
      void save([...presetModules]);
      return;
    }
    setChange({
      kind: "preset",
      label,
      enabled: [...presetModules],
      hide,
      show,
    });
  }

  return (
    <div className="settings-section-stack">
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {ruleNotice && (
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
                      onClick={() => applyPreset(preset.label, preset.modules)}
                    >
                      {isMatch ? "Current preset" : "Apply preset"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="settings-muted">
            Applying a preset configures the enabled module list. Saved
            currency, terms, branding, and existing document records are safely
            preserved.
          </p>
        </SettingsSection>
      )}

      <SettingsSection
        title="Platform modules"
        description="Disabling a module hides its menus and forms. All underlying data is preserved."
      >
        <div className="settings-module-list">
          {Object.entries(moduleLabels).map(([id, label]) => {
            const config = MODULE_CONFIG[id] ?? {
              icon: FolderKanban,
              description: "Organization feature module.",
            };
            const Icon = config.icon;
            const isCore = config.isCore || CORE_MODULES.includes(id);
            const isEnabled = isOn(id);
            const hintId = `settings-module-${id}-hint`;

            const toggle = () => {
              if (!manage || action.pending || isCore) return;
              if (isEnabled) {
                // Modules other enabled modules depend on stay on until the dependents are turned off.
                const dependents = enabledDependents(id, modules);
                if (dependents.length > 0) {
                  setRuleNotice({
                    tone: "warning",
                    text: blockedOffNotice(id, dependents),
                  });
                  return;
                }
                setRuleNotice(null);
                setChange({
                  kind: "hide",
                  id,
                  label,
                  enabled: modules.filter((m) => m !== id),
                });
                return;
              }
              // Turning a module on also turns on the modules it needs.
              const added = missingRequirements(id, modules);
              const next = withRequirements([...modules, id]);
              void save(next).then((saved) => {
                if (saved && added.length > 0)
                  setRuleNotice({
                    tone: "info",
                    text: autoEnabledNotice(id, added),
                  });
              });
            };

            return (
              <Button
                key={id}
                variant="ghost"
                role="switch"
                aria-checked={isEnabled}
                aria-label={label}
                aria-describedby={isCore ? hintId : undefined}
                disabled={!manage || action.pending || isCore}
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
                    <span className="settings-module-description">
                      {config.description}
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
            );
          })}
        </div>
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
                }. Nothing is deleted: data in hidden modules is kept and returns when you turn them back on.`
          }
          confirmLabel={change.kind === "hide" ? "Hide module" : "Apply preset"}
          onOpenChange={(open) => {
            if (!open) setChange(null);
          }}
          onConfirm={async () => {
            await save(change.enabled);
            setChange(null);
          }}
        />
      )}
    </div>
  );
}
