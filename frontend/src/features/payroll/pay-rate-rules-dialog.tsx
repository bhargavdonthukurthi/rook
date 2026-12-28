import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  CurrencyAmount,
  Combobox,
  DataTable,
  DateText,
  Dialog,
  FormField,
  InlineAlert,
  Input,
  MoneyInput,
  Select,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { usePayRateRules, payrollApi, type PayRateRule } from "../../api/payroll";
import { useResourceAction } from "../../api/resource-hooks";
import { useProjectSearch } from "../../api/record-search";
import { projectsApi } from "../../api/projects";
import { queryKey } from "../../auth/session";
import { useEmployees } from "../employees/public";

const RULE_TYPES = [
  { value: "WORKER_PROJECT", label: "Worker + Project override" },
  { value: "PROJECT_ROLE", label: "Project role rate" },
  { value: "SITE_OVERRIDE", label: "Site / Location override" },
  { value: "ROLE_BASE", label: "Trade / Designation rate" },
] as const;

export function PayRateRulesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  const toast = useOptionalToast();
  const canEdit = role !== "viewer";
  const canDelete = canManage(role);
  const currency = organization.currency;

  const rulesQuery = usePayRateRules(open);
  const employeesQuery = useEmployees(open && modules.includes("employees"));
  const action = useResourceAction();

  const [ruleType, setRuleType] = useState<string>("WORKER_PROJECT");
  const [rateScope, setRateScope] = useState<"COST" | "PAY" | "BOTH">("COST");
  const [confirmAffectsPay, setConfirmAffectsPay] = useState(false);
  const [employeeId, setEmployeeId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [location, setLocation] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [rateMinor, setRateMinor] = useState<number | null>(null);
  const [overtimeRateMinor, setOvertimeRateMinor] = useState<number | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const projectsQuery = useProjectSearch(open && modules.includes("projects"), Number(projectId) || undefined);
  const ruleProjectIds = [...new Set((rulesQuery.data ?? []).map((rule) => rule.project_id).filter((id): id is number => id != null))].sort((a, b) => a - b).join(",");
  const ruleProjects = useQuery({
    queryKey: queryKey(context, "projects", "pay-rule-labels", ruleProjectIds),
    queryFn: async ({ signal }) => {
      const ids = ruleProjectIds.split(",");
      const pages = await Promise.all(Array.from({ length: Math.ceil(ids.length / 100) }, (_, index) =>
        projectsApi.search(store.api, context, { ids: ids.slice(index * 100, (index + 1) * 100).join(","), include_archived: true, limit: 100 }, signal),
      ));
      return pages.flatMap((page) => page.data);
    },
    enabled: open && modules.includes("projects") && !!ruleProjectIds,
    retry: false,
  });

  const employees = employeesQuery.data ?? [];
  const projects = projectsQuery.data;
  const rules = rulesQuery.data ?? [];

  const empNames = new Map(employees.map((e) => [e.id, e.name]));
  const projNames = new Map([...(ruleProjects.data ?? []), ...projects].map((p) => [p.id, p.name]));

  const columns: ColumnDef<PayRateRule>[] = [
    tableTokenColumn({
      id: "rule_type",
      header: "Rule",
      accessorKey: "rule_type",
      cell: ({ row }) => <Badge tone="info">{row.original.rule_type}</Badge>,
    }),
    tableTokenColumn({
      id: "rate_scope",
      header: "Purpose",
      accessorKey: "rate_scope",
      cell: ({ row }) => {
        const s = row.original.rate_scope ?? "BOTH";
        return (
          <Badge tone={s === "COST" ? "neutral" : "warning"}>
            {s === "COST"
              ? "Project cost"
              : s === "PAY"
                ? "Employee pay"
                : "Cost & pay"}
          </Badge>
        );
      },
    }),
    tableTextColumn({
      id: "target",
      header: "Scope",
      cell: ({ row }) => {
        const r = row.original;
        const parts = [
          r.employee_id ? empNames.get(r.employee_id) ?? `Worker #${r.employee_id}` : "",
          r.project_id ? projNames.get(r.project_id) ?? `Project #${r.project_id}` : "",
          r.location,
          r.role,
        ].filter(Boolean);
        return parts.join(" · ") || "Default";
      },
    }),
    tableAmountColumn({
      id: "rate_minor",
      header: "Hourly rate",
      accessorKey: "rate_minor",
      cell: ({ row }) => (
        <CurrencyAmount
          minor={row.original.rate_minor}
          currency={row.original.currency || currency}
        />
      ),
    }),
    tableAmountColumn({
      id: "overtime_rate_minor",
      header: "OT rate",
      accessorKey: "overtime_rate_minor",
      cell: ({ row }) => (
        <CurrencyAmount
          minor={row.original.overtime_rate_minor}
          currency={row.original.currency || currency}
        />
      ),
    }),
    tableTokenColumn({
      id: "effective_from",
      header: "Effective",
      accessorKey: "effective_from",
      cell: ({ row }) =>
        row.original.effective_from ? (
          <DateText value={row.original.effective_from} />
        ) : (
          "Always"
        ),
    }),
    ...(canDelete
      ? [
          {
            id: "actions",
            header: "",
            cell: ({ row }) => (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={`Delete rate rule ${row.original.id}`}
                onClick={() => {
                  void action.run(
                    () =>
                      payrollApi.deletePayRateRule(
                        store.api,
                        context,
                        row.original.id,
                      ),
                    ["pay-rate-rules"],
                    "Pay rate rule deleted.",
                  );
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            ),
          } satisfies ColumnDef<PayRateRule>,
        ]
      : []),
  ];

  async function handleAddRule() {
    if (!rateMinor || rateMinor <= 0) {
      setFormError("Enter a standard hourly rate greater than 0.");
      return;
    }
    if (rateScope !== "COST" && !confirmAffectsPay) {
      setFormError(
        "Confirm that this rule should override employee payable compensation before saving.",
      );
      return;
    }
    setFormError(null);
    const ok = await action.run(
      () =>
        payrollApi.savePayRateRule(store.api, context, {
          rule_type: ruleType,
          rate_scope: rateScope,
          employee_id: employeeId ? Number(employeeId) : null,
          project_id: projectId ? Number(projectId) : null,
          location: location.trim(),
          role: roleTitle.trim(),
          rate_minor: rateMinor,
          overtime_rate_minor: overtimeRateMinor ?? undefined,
          currency,
          effective_from: effectiveFrom || undefined,
          notes: notes.trim(),
        }),
      ["pay-rate-rules"],
      "",
    );
    if (!ok) {
      setFormError("Could not save pay rate rule.");
      return;
    }
    setRateMinor(null);
    setOvertimeRateMinor(null);
    setNotes("");
    setConfirmAffectsPay(false);
    toast?.notify({ tone: "success", title: "Pay rate rule added" });
  }

  return (
    <Dialog
      open={open}
      size="lg"
      onOpenChange={onOpenChange}
      title="Pay Rate & Site Override Rules"
      description="Configure hierarchical hourly and overtime rates by worker, project, trade role, or job site."
      footer={
        <Button
          type="button"
          variant="primary"
          onClick={() => onOpenChange(false)}
        >
          Close
        </Button>
      }
    >
      <div className="space-y-4">
        {formError && <InlineAlert tone="error">{formError}</InlineAlert>}
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

        {canEdit && (
          <div className="space-y-3 border border-border p-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <FormField label="Rule type">
                <Select
                  value={ruleType}
                  onChange={(e) => setRuleType(e.target.value)}
                >
                  {RULE_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField
                label="Rate purpose"
                hint={
                  rateScope === "COST"
                    ? "Affects internal project costing only; employee pay stays on their agreement."
                    : rateScope === "PAY"
                      ? "Overrides employee payable payroll rate only; project costing stays separate."
                      : "Overrides both internal project costing and employee payable payroll."
                }
              >
                <Select
                  value={rateScope}
                  onChange={(e) => {
                    setRateScope(e.target.value as "COST" | "PAY" | "BOTH");
                    setConfirmAffectsPay(false);
                  }}
                >
                  <option value="COST">Internal project cost only</option>
                  <option value="PAY">Employee payable rate only</option>
                  <option value="BOTH">Both project cost and employee pay</option>
                </Select>
              </FormField>
              {modules.includes("employees") && (
                <FormField label="Worker (optional)">
                  <Select
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                  >
                    <option value="">Any worker</option>
                    {employees.map((e) => (
                      <option key={e.id} value={String(e.id)}>
                        {e.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
              )}
              {modules.includes("projects") && (
                <FormField label="Project (optional)">
                  <Combobox
                    aria-label="Project (optional)"
                    value={projectId || null}
                    onValueChange={(value) => setProjectId(value ?? "")}
                    options={projects.map((project) => ({ value: String(project.id), label: project.name }))}
                    onQueryChange={projectsQuery.setQuery}
                    filterOptions={false}
                    loading={projectsQuery.isFetching}
                    emptyText={projectsQuery.isError ? "Projects could not be loaded." : "No matching projects."}
                    placeholder="Any project"
                    clearable
                  />
                </FormField>
              )}
              <FormField label="Site / Location">
                <Input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Optional site"
                />
              </FormField>
              <FormField label="Role / Trade">
                <Input
                  value={roleTitle}
                  onChange={(e) => setRoleTitle(e.target.value)}
                  placeholder="e.g. Welder"
                />
              </FormField>
              <FormField label="Effective from">
                <Input
                  type="date"
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                />
              </FormField>
              <FormField label="Hourly rate" required>
                <MoneyInput
                  currency={currency}
                  value={rateMinor}
                  onChange={setRateMinor}
                />
              </FormField>
              <FormField label="Overtime hourly rate">
                <MoneyInput
                  currency={currency}
                  value={overtimeRateMinor}
                  onChange={setOvertimeRateMinor}
                />
              </FormField>
              <FormField label="Notes">
                <Input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional contract note"
                />
              </FormField>
            </div>
            {rateScope !== "COST" && (
              <Checkbox
                checked={confirmAffectsPay}
                onCheckedChange={setConfirmAffectsPay}
                label="I confirm this rule should override employee payable compensation"
              />
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                pending={action.pending}
                disabled={rateScope !== "COST" && !confirmAffectsPay}
                onClick={() => void handleAddRule()}
              >
                <Plus size={14} aria-hidden="true" />
                Add pay rate rule
              </Button>
            </div>
          </div>
        )}

        <DataTable<PayRateRule>
          mode="client"
          variant="embedded"
          label="Pay rate rules"
          itemLabel={["rule", "rules"]}
          data={rules}
          columns={columns}
          loading={rulesQuery.isPending}
          error={rulesQuery.isError ? safeMessage(rulesQuery.error) : undefined}
          onRetry={() => void rulesQuery.refetch()}
          getRowId={(r) => String(r.id)}
        />
      </div>
    </Dialog>
  );
}
