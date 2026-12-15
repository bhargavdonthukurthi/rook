import { useState, useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DetailGrid,
  FormDialog,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  MoneyText,
  RelatedList,
  RowActions,
  Select,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { projectsApi, type ProjectBudgetLine } from "../../api/projects";
import { safeMessage } from "../../api/errors";
import { queryKey } from "../../auth/session";
import { canEditNonRetail, canManage, canSeeCost } from "../../auth/permissions";
import { exponentForCurrency, fromMinor, toMinor } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";

const SITE_COST_PRESETS = [
  "Transport",
  "Accommodation",
  "PPE",
  "Tools",
  "Other",
] as const;

const BUDGET_RESOURCES = [
  "project-budget",
  "project",
  "projects",
  "profitability",
  "portfolio",
] as const;

function formatHoursFromMilli(milli: number): string {
  const hours = milli / 1000;
  return `${formatNumber(hours, {
    locale: "en-US",
    minimumFractionDigits: milli % 1000 === 0 ? 0 : 1,
    maximumFractionDigits: 2,
  })} h`;
}

export function ProjectBudgetPanel({ projectId }: { projectId: number }) {
  const { store } = useAuth();
  const { context, role, organization } = useWorkspace();
  const editable = canEditNonRetail(role);
  const showCost = canSeeCost(role);
  const action = useResourceAction();

  const budget = useQuery({
    queryKey: queryKey(context, "project-budget", projectId),
    queryFn: ({ signal }) =>
      projectsApi.budget(store.api, context, projectId, signal),
    enabled: projectId > 0 && showCost,
    retry: false,
  });

  const [editingLine, setEditingLine] = useState<
    ProjectBudgetLine | { kind: "LABOUR" | "SITE_COST" } | null
  >(null);
  const [removingLine, setRemovingLine] = useState<ProjectBudgetLine | null>(
    null,
  );
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState("");

  const labourLines = useMemo(
    () => (budget.data?.lines ?? []).filter((l) => l.line_type === "LABOUR"),
    [budget.data?.lines],
  );
  const siteLines = useMemo(
    () => (budget.data?.lines ?? []).filter((l) => l.line_type === "SITE_COST"),
    [budget.data?.lines],
  );

  if (!showCost) {
    return (
      <InlineAlert tone="info">
        Budget and cost rates are restricted to members, admins, and owners.
      </InlineAlert>
    );
  }

  if (budget.isPending) {
    return <LoadingState label="Loading project budget" />;
  }

  if (budget.isError) {
    return (
      <InlineAlert tone="error">
        {safeMessage(budget.error)}{" "}
        <Button size="sm" variant="secondary" onClick={() => void budget.refetch()}>
          Retry
        </Button>
      </InlineAlert>
    );
  }

  const data = budget.data;
  const currency = data?.summary.currency || organization.currency;

  const labourColumns: ColumnDef<ProjectBudgetLine>[] = [
    tableTextColumn({ accessorKey: "trade", header: "Trade" }),
    tableAmountColumn({ accessorKey: "headcount", header: "Headcount" }),
    tableTokenColumn({
      accessorKey: "planned_hours_milli",
      header: "Hours / worker",
      cell: ({ row }) => formatHoursFromMilli(row.original.planned_hours_milli),
    }),
    tableAmountColumn({
      accessorKey: "cost_rate_minor",
      header: "Cost rate / h",
      cell: ({ row }) => (
        <CurrencyAmount currency={currency} minor={row.original.cost_rate_minor} />
      ),
    }),
    tableAmountColumn({
      accessorKey: "original_amount_minor",
      header: "Budget cost",
      cell: ({ row }) => (
        <CurrencyAmount
          currency={currency}
          minor={row.original.original_amount_minor}
        />
      ),
    }),
    ...(editable
      ? [
          tableTokenColumn<ProjectBudgetLine>(
            {
              id: "actions",
              header: "Actions",
              enableSorting: false,
              cell: ({ row }) => (
                <RowActions
                  subject={`labour line ${row.original.trade}`}
                  primary={{
                    label: "Edit",
                    onSelect: () => setEditingLine(row.original),
                  }}
                  items={
                    canManage(role)
                      ? [
                          {
                            label: "Remove",
                            icon: <Trash2 />,
                            destructive: true,
                            onSelect: () => setRemovingLine(row.original),
                          },
                        ]
                      : []
                  }
                />
              ),
            },
            "actions",
          ),
        ]
      : []),
  ];

  const siteColumns: ColumnDef<ProjectBudgetLine>[] = [
    tableTextColumn({
      id: "item",
      header: "Site item",
      accessorFn: (row) => row.description || row.trade,
    }),
    tableTokenColumn({
      accessorKey: "provided_by",
      header: "Provided by",
      cell: ({ row }) =>
        row.original.provided_by === "CLIENT" ? (
          <Badge tone="neutral">Client</Badge>
        ) : (
          <Badge tone="brand">Our company</Badge>
        ),
    }),
    tableAmountColumn({
      accessorKey: "original_amount_minor",
      header: "Budget cost",
      cell: ({ row }) =>
        row.original.provided_by === "CLIENT" ? (
          <span className="text-muted">Client supplied (0)</span>
        ) : (
          <CurrencyAmount
            currency={currency}
            minor={row.original.original_amount_minor}
          />
        ),
    }),
    ...(editable
      ? [
          tableTokenColumn<ProjectBudgetLine>(
            {
              id: "actions",
              header: "Actions",
              enableSorting: false,
              cell: ({ row }) => (
                <RowActions
                  subject={`site cost ${row.original.description || row.original.trade}`}
                  primary={{
                    label: "Edit",
                    onSelect: () => setEditingLine(row.original),
                  }}
                  items={
                    canManage(role)
                      ? [
                          {
                            label: "Remove",
                            icon: <Trash2 />,
                            destructive: true,
                            onSelect: () => setRemovingLine(row.original),
                          },
                        ]
                      : []
                  }
                />
              ),
            },
            "actions",
          ),
        ]
      : []),
  ];

  return (
    <div className="project-tab-panel">
      <DetailGrid
        aria-label="Project budget summary"
        items={[
          {
            label: "Original budget",
            value: (
              <MoneyText
                currency={currency}
                minor={data.summary.original_cost_minor}
              />
            ),
          },
          {
            label: "Approved variations",
            value: (
              <MoneyText
                currency={currency}
                minor={data.summary.approved_variation_delta_minor}
              />
            ),
          },
          {
            label: "Revised budget",
            value: (
              <MoneyText
                currency={currency}
                minor={data.summary.revised_cost_minor}
              />
            ),
          },
          {
            label: "Client-supplied items",
            value: String(data.summary.client_supplied_count),
          },
        ]}
      />
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      <RelatedList
        title="Labour by trade"
        count={labourLines.length}
        flush
        onNew={editable ? () => setEditingLine({ kind: "LABOUR" }) : undefined}
        newLabel="Add labour trade"
      >
        <DataTable
          mode="client"
          variant="embedded"
          pageSize={10}
          label="Labour budget by trade"
          itemLabel={["trade", "trades"]}
          data={labourLines}
          columns={labourColumns}
          getRowId={(r) => String(r.id)}
          emptyTitle="No labour trades budgeted"
          emptyDescription="Add planned headcount, hours per worker, and hourly cost rate for each trade."
        />
      </RelatedList>
      <RelatedList
        title="Site costs"
        count={siteLines.length}
        flush
        onNew={editable ? () => setEditingLine({ kind: "SITE_COST" }) : undefined}
        newLabel="Add site cost"
      >
        <DataTable
          mode="client"
          variant="embedded"
          pageSize={10}
          label="Site costs"
          itemLabel={["site cost", "site costs"]}
          data={siteLines}
          columns={siteColumns}
          getRowId={(r) => String(r.id)}
          emptyTitle="No site costs added"
          emptyDescription="Record transport, accommodation, PPE, tools, or other costs and who provides each."
        />
      </RelatedList>
      {editable && (
        <div className="row-actions">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setNotesDraft(data.budget.notes || "");
              setNotesOpen(true);
            }}
          >
            {data.budget.notes ? "Edit budget notes" : "Add budget notes"}
          </Button>
        </div>
      )}
      {editingLine && (
        <BudgetLineDialog
          projectId={projectId}
          currency={currency}
          line={"id" in editingLine ? editingLine : undefined}
          lineType={"id" in editingLine ? editingLine.line_type : editingLine.kind}
          close={() => setEditingLine(null)}
        />
      )}
      {removingLine && (
        <ConfirmDialog
          open
          destructive
          title="Remove budget line"
          description={`Remove ${removingLine.trade || removingLine.description}? Project revised budget will recalculate immediately.`}
          confirmLabel="Remove"
          onOpenChange={(open) => {
            if (!open) setRemovingLine(null);
          }}
          onConfirm={async () => {
            const ok = await action.run(
              () =>
                projectsApi.deleteBudgetLine(
                  store.api,
                  context,
                  projectId,
                  removingLine.id,
                ),
              BUDGET_RESOURCES,
            );
            if (ok) setRemovingLine(null);
          }}
        />
      )}
      {notesOpen && (
        <FormDialog
          open
          title="Budget notes"
          description="Optional assumptions or inclusions for this project budget."
          pending={action.pending}
          error={action.error}
          submitLabel="Save notes"
          onOpenChange={(open) => {
            if (!open && !action.pending) setNotesOpen(false);
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await action.run(
              () =>
                projectsApi.saveBudgetHeader(store.api, context, projectId, {
                  notes: notesDraft,
                }),
              BUDGET_RESOURCES,
            );
            if (ok) setNotesOpen(false);
          }}
        >
          <FormField id="budget-notes" label="Notes">
            <Input
              id="budget-notes"
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
            />
          </FormField>
        </FormDialog>
      )}
    </div>
  );
}

function BudgetLineDialog({
  projectId,
  currency,
  line,
  lineType,
  close,
}: {
  projectId: number;
  currency: string;
  line?: ProjectBudgetLine;
  lineType: "LABOUR" | "SITE_COST";
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const exp = exponentForCurrency(currency);

  const [trade, setTrade] = useState(line?.trade ?? "");
  const [description, setDescription] = useState(
    line?.description ?? (lineType === "SITE_COST" ? "Transport" : ""),
  );
  const [headcount, setHeadcount] = useState(String(line?.headcount ?? 1));
  const [hours, setHours] = useState(
    line ? String(line.planned_hours_milli / 1000) : "200",
  );
  const [costRate, setCostRate] = useState(
    line ? String(fromMinor(line.cost_rate_minor, exp)) : "0",
  );
  const [providedBy, setProvidedBy] = useState<"OUR_COMPANY" | "CLIENT">(
    line?.provided_by ?? "OUR_COMPANY",
  );

  const parsedHeadcount = Number.parseInt(headcount, 10);
  const parsedHoursMilli = Math.round((Number(hours) || 0) * 1000);
  const parsedCostMinor = toMinor(Number(costRate) || 0, exp);
  const previewMinor =
    lineType === "SITE_COST"
      ? providedBy === "CLIENT"
        ? 0
        : parsedCostMinor
      : Math.round(
          ((Number.isFinite(parsedHeadcount) ? Math.max(0, parsedHeadcount) : 0) *
            Math.max(0, parsedHoursMilli) *
            Math.max(0, parsedCostMinor)) /
            1000,
        );

  return (
    <FormDialog
      open
      title={
        line
          ? lineType === "LABOUR"
            ? "Edit labour trade"
            : "Edit site cost"
          : lineType === "LABOUR"
            ? "Add labour trade"
            : "Add site cost"
      }
      description={
        lineType === "LABOUR"
          ? `Budget cost = headcount × hours per worker × hourly cost rate (${currency}).`
          : `Client-supplied items contribute ${currency} 0 cost.`
      }
      pending={action.pending}
      error={action.error}
      submitLabel="Save line"
      onOpenChange={(open) => {
        if (!open && !action.pending) close();
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        const hc = Number.parseInt(headcount, 10);
        const hMilli = Math.round((Number(hours) || 0) * 1000);
        const cMinor =
          lineType === "SITE_COST" && providedBy === "CLIENT"
            ? 0
            : toMinor(Number(costRate) || 0, exp);
        const ok = await action.run(
          () =>
            projectsApi.saveBudgetLine(
              store.api,
              context,
              projectId,
              {
                line_type: lineType,
                trade: lineType === "LABOUR" ? trade.trim() : "",
                description: lineType === "SITE_COST" ? description.trim() : "",
                headcount: lineType === "LABOUR" && Number.isFinite(hc) ? hc : 1,
                planned_hours_milli: lineType === "LABOUR" ? hMilli : 0,
                cost_rate_minor: cMinor,
                provided_by: lineType === "LABOUR" ? "OUR_COMPANY" : providedBy,
              },
              line?.id,
            ),
          BUDGET_RESOURCES,
        );
        if (ok) close();
      }}
    >
      {lineType === "LABOUR" ? (
        <>
          <FormField id="budget-trade" label="Trade" required>
            <Input
              id="budget-trade"
              value={trade}
              onChange={(e) => setTrade(e.target.value)}
              placeholder="e.g. Electrician"
            />
          </FormField>
          <FormField id="budget-headcount" label="Headcount" required>
            <Input
              id="budget-headcount"
              inputMode="numeric"
              value={headcount}
              onChange={(e) => setHeadcount(e.target.value)}
            />
          </FormField>
          <FormField id="budget-hours" label="Hours per worker" required>
            <Input
              id="budget-hours"
              inputMode="decimal"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            />
          </FormField>
          <FormField
            id="budget-cost-rate"
            label={`Hourly cost rate (${currency})`}
            required
          >
            <Input
              id="budget-cost-rate"
              inputMode="decimal"
              value={costRate}
              onChange={(e) => setCostRate(e.target.value)}
            />
          </FormField>
        </>
      ) : (
        <>
          <FormField id="site-preset" label="Category">
            <Select
              id="site-preset"
              aria-label="Site cost category"
              value={
                (SITE_COST_PRESETS as readonly string[]).includes(description)
                  ? description
                  : "Other"
              }
              onChange={(e) => {
                const val = e.target.value;
                if (val !== "Other") setDescription(val);
              }}
            >
              {SITE_COST_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="site-desc" label="Description" required>
            <Input
              id="site-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Transport, Accommodation, PPE, Tools..."
            />
          </FormField>
          <FormField id="site-provided-by" label="Provided by" required>
            <Select
              id="site-provided-by"
              aria-label="Provided by"
              value={providedBy}
              onChange={(e) =>
                setProvidedBy(e.target.value === "CLIENT" ? "CLIENT" : "OUR_COMPANY")
              }
            >
              <option value="OUR_COMPANY">Our company</option>
              <option value="CLIENT">Client (zero cost)</option>
            </Select>
          </FormField>
          {providedBy === "OUR_COMPANY" && (
            <FormField id="site-cost" label={`Cost (${currency})`} required>
              <Input
                id="site-cost"
                inputMode="decimal"
                value={costRate}
                onChange={(e) => setCostRate(e.target.value)}
              />
            </FormField>
          )}
        </>
      )}
      <p className="table-total-line">
        Line budget:{" "}
        <MoneyText
          currency={currency}
          minor={Number.isFinite(previewMinor) ? previewMinor : 0}
        />
      </p>
    </FormDialog>
  );
}
