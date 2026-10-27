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
  Sparkles,
  Plus,
  Trash2,
  Edit2,
  Check,
} from "lucide-react";
import {
  Button,
  DataTable,
  Dialog,
  ConfirmDialog,
  RHFField,
  RHFCheckbox,
  InlineAlert,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction, useTaxes } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { organizationsApi } from "../../api/organizations";
import { canManage } from "../../auth/permissions";
import { safeMessage } from "../../api/errors";
import type { TaxRate } from "../../api/resource-schemas";
import {
  taxFormSchema,
  normalizeProfileCountry,
  type TaxForm,
} from "./schemas";
import { moduleLabels, presets } from "../organizations/presets";
import { cn } from "../../design-system/utils";
import { SettingsSection, SettingsFormActions } from "../../layouts";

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
    <Dialog
      open
      title={current ? "Edit tax rate" : "Add tax rate"}
      description="Configure tax percentage applied by default to invoices and quotes."
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
    >
      <form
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
        className="space-y-4 pt-2"
      >
        <fieldset disabled={action.pending} className="space-y-4">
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
          <div className="pt-1">
            <RHFCheckbox
              control={form.control}
              name="is_default"
              label="Default tax rate"
            />
          </div>
        </fieldset>

        {registrationRequired && (
          <InlineAlert tone="error">
            Add a valid 15-digit TRN in the organization profile before enabling
            a positive UAE tax rate.{" "}
            <Link to={`/org/${context.orgId}/settings/profile`}>
              Update organization profile
            </Link>
            .
          </InlineAlert>
        )}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

        <SettingsFormActions>
          <Button
            type="button"
            variant="secondary"
            disabled={action.pending}
            onClick={close}
          >
            Cancel
          </Button>
          <Button type="submit" pending={action.pending}>
            Save tax rate
          </Button>
        </SettingsFormActions>
      </form>
    </Dialog>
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
          <div className="font-medium text-primary">{row.original.name}</div>
        ),
      },
      {
        accessorKey: "percent",
        header: "Percentage",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono text-xs">
            {formatPercentagePoints(Number(row.original.percent))}
          </span>
        ),
      },
      {
        accessorKey: "is_default",
        header: "Default Status",
        cell: ({ row }) =>
          row.original.is_default ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-(--success-bg) px-2 py-0.5 text-xs font-medium text-(--success-fg)">
              <Check className="h-3 w-3" /> Default Rate
            </span>
          ) : (
            <span className="text-muted text-xs">-</span>
          ),
      },
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center justify-end gap-1">
            {role !== "viewer" && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setEditing(row.original)}
              >
                <Edit2 className="h-3 w-3 mr-1" />
                Edit
              </Button>
            )}
            {canManage(role) && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 text-muted hover:text-destructive"
                aria-label="Delete tax rate"
                onClick={() => setRemoval(row.original)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        ),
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
            <Button
              size="sm"
              onClick={() => setEditing("new")}
              className="gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add tax rate
            </Button>
          )
        }
      >
        <DataTable
          mode="client"
          label="Tax rates"
          columns={columns}
          data={query.data ?? []}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />

        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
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
  retail: "Clients, invoices, and payments for direct sales.",
  custom: "All available modules, ready for your own configuration.",
};

export function ModulesSection() {
  const { store } = useAuth();
  const { context, role, modules } = useWorkspace();
  const action = useResourceAction();

  async function save(enabled_modules: string[]) {
    await action.run(
      () =>
        organizationsApi.updateModules(store.api, context, {
          enabled_modules: [
            ...new Set([...enabled_modules, "dashboard", "team"]),
          ],
        }),
      ["modules"],
      "Modules updated.",
    );
  }

  return (
    <div className="settings-section-stack">
      {canManage(role) && (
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
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="settings-module-icon">
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </div>
                      <h3 className="text-xs font-semibold text-primary">
                        {preset.label}
                      </h3>
                    </div>
                    <p className="settings-muted">{PRESET_DESCRIPTIONS[id]}</p>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-border/40">
                    <span className="text-xs text-muted">
                      {preset.modules.length} modules
                    </span>
                    <Button
                      size="sm"
                      aria-label={`Apply preset: ${preset.label}`}
                      variant={isMatch ? "secondary" : "ghost"}
                      className="text-xs"
                      disabled={action.pending || isMatch}
                      onClick={() => void save([...preset.modules])}
                    >
                      {isMatch ? "Current preset" : "Apply preset"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-muted">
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
            const isCore = config.isCore || id === "dashboard" || id === "team";
            const isEnabled = modules.includes(id) || isCore;

            const toggle = () => {
              if (!canManage(role) || action.pending || isCore) return;
              void save(
                isEnabled ? modules.filter((m) => m !== id) : [...modules, id],
              );
            };

            return (
              <button
                type="button"
                role="switch"
                aria-checked={isEnabled}
                aria-label={label}
                disabled={!canManage(role) || action.pending || isCore}
                onClick={toggle}
                key={id}
                className={cn("settings-module-row", isEnabled && "is-enabled")}
              >
                <span className="flex items-start gap-3 min-w-0">
                  <span className="settings-module-icon">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-primary">
                        {label}
                      </span>
                      {isCore && (
                        <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-xs font-semibold text-muted uppercase tracking-wider">
                          Core
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-muted leading-relaxed mt-0.5">
                      {config.description}
                    </span>
                  </span>
                </span>

                {/* Switch Toggle */}
                <span
                  aria-hidden="true"
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out",
                    isEnabled ? "bg-primary" : "bg-border",
                    (!canManage(role) || isCore) &&
                      "cursor-not-allowed opacity-60",
                  )}
                >
                  <span
                    className={cn(
                      "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-surface shadow-xs transition duration-200 ease-in-out",
                      isEnabled ? "translate-x-4" : "translate-x-0",
                    )}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </SettingsSection>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </div>
  );
}
