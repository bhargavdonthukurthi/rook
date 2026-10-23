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

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-border/60">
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
        </div>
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
          <div className="font-medium text-text-primary">
            {row.original.name}
          </div>
        ),
      },
      {
        accessorKey: "percent",
        header: "Percentage",
        meta: { align: "right" },
        cell: ({ row }) => (
          <span className="font-mono text-xs">
            {Number(row.original.percent).toFixed(2)}%
          </span>
        ),
      },
      {
        accessorKey: "is_default",
        header: "Default Status",
        cell: ({ row }) =>
          row.original.is_default ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-[10px] font-medium text-success">
              <Check className="h-3 w-3" /> Default Rate
            </span>
          ) : (
            <span className="text-text-tertiary text-xs">-</span>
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
                className="h-7 w-7 p-0 text-text-tertiary hover:text-destructive"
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
    <div className="space-y-6">
      <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-2 border-b border-border/60">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
              <Receipt className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text-primary">
                Taxes & VAT Rates
              </h2>
              <p className="text-xs text-text-tertiary">
                Define regional sales tax, VAT, or GST applied to commercial
                documents.
              </p>
            </div>
          </div>
          {role !== "viewer" && (
            <Button
              size="sm"
              onClick={() => setEditing("new")}
              className="gap-1.5 shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add tax rate
            </Button>
          )}
        </div>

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
      </section>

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
          description={`Permanently delete "${removal.name}" (${Number(removal.percent).toFixed(2)}%)? Historical documents retain their recorded calculations.`}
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
    <div className="space-y-6">
      {/* Industry Presets Card */}
      {canManage(role) && (
        <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
            <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-text-primary">
                Industry Preset Bundles
              </h2>
              <p className="text-xs text-text-tertiary">
                Activate pre-tuned module bundles for your business model with
                one click.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {Object.entries(presets).map(([id, preset]) => {
              const Icon = PRESET_ICONS[id] ?? Sparkles;
              const isMatch =
                preset.modules.length === modules.length &&
                preset.modules.every((m) => modules.includes(m));

              return (
                <div
                  key={id}
                  className={cn(
                    "rounded-xl border p-3.5 flex flex-col justify-between space-y-3 transition-colors",
                    isMatch
                      ? "border-primary/50 bg-primary/5 ring-1 ring-primary/20"
                      : "border-border/80 bg-surface hover:border-border hover:bg-surface-subtle/50",
                  )}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <div className="h-6 w-6 rounded-md bg-surface-subtle flex items-center justify-center text-text-secondary">
                        <Icon className="h-3.5 w-3.5" />
                      </div>
                      <h3 className="text-xs font-semibold text-text-primary">
                        {preset.label}
                      </h3>
                    </div>
                    <p className="text-[11px] text-text-tertiary line-clamp-2">
                      {preset.terms
                        ? preset.terms
                        : "Custom module selection with all capabilities available."}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-border/40">
                    <span className="text-[10px] text-text-tertiary">
                      {preset.modules.length} modules
                    </span>
                    <Button
                      size="sm"
                      aria-label={preset.label}
                      variant={isMatch ? "secondary" : "ghost"}
                      className="h-6 px-2 text-[11px]"
                      disabled={action.pending || isMatch}
                      onClick={() => void save([...preset.modules])}
                    >
                      {preset.label}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-text-tertiary">
            Applying a preset configures the enabled module list. Saved
            currency, terms, branding, and existing document records are safely
            preserved.
          </p>
        </section>
      )}

      {/* Modules Grid */}
      <section className="bg-surface rounded-2xl border border-border/80 p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2.5 pb-2 border-b border-border/60">
          <div className="h-8 w-8 rounded-lg bg-info/10 flex items-center justify-center text-info">
            <FolderKanban className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-text-primary">
              Platform Modules
            </h2>
            <p className="text-xs text-text-tertiary">
              Non-destructive toggling: Disabling a module hides its menus and
              forms, while preserving all underlying data.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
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
              <div
                key={id}
                onClick={toggle}
                className={cn(
                  "rounded-xl border p-4 flex items-start justify-between gap-3 transition-colors",
                  isEnabled
                    ? "border-primary/40 bg-primary/5 shadow-xs"
                    : "border-border/80 bg-surface opacity-75 hover:opacity-100 hover:border-border",
                  !canManage(role) || isCore
                    ? "cursor-default"
                    : "cursor-pointer",
                )}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={cn(
                      "h-8 w-8 rounded-lg flex items-center justify-center shrink-0 transition-colors",
                      isEnabled
                        ? "bg-primary/10 text-primary"
                        : "bg-surface-subtle text-text-tertiary",
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-text-primary truncate">
                        {label}
                      </span>
                      {isCore && (
                        <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-[9px] font-semibold text-text-tertiary uppercase tracking-wider">
                          Core
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-text-tertiary leading-relaxed mt-0.5 line-clamp-2">
                      {config.description}
                    </p>
                  </div>
                </div>

                {/* Switch Toggle */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={isEnabled}
                  disabled={!canManage(role) || action.pending || isCore}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle();
                  }}
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                    isEnabled ? "bg-primary" : "bg-border",
                    (!canManage(role) || isCore) &&
                      "cursor-not-allowed opacity-60",
                  )}
                >
                  <span
                    className={cn(
                      "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition duration-200 ease-in-out",
                      isEnabled ? "translate-x-4" : "translate-x-0",
                    )}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </div>
  );
}
