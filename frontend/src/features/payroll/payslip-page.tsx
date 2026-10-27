import { useParams, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Calendar,
  FileDown,
  Clock,
} from "lucide-react";
import {
  Button,
  StatusBadge,
  MoneyText,
  DateText,
  InlineAlert,
  LoadingState,
  ErrorState,
  DataTable,
  RHFTextarea,
  StatCard,
} from "../../design-system";
import { DetailPage, FormPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { payrollApi } from "../../api/payroll";
import { useOwnedAction } from "../employee-finance/hooks";
import { usePayslip, payrollResources } from "./hooks";
import type { Payslip } from "./model";
import { baseLetterSpec } from "../letters/model";
import type { PdfBlock } from "../../document-engine";

export function payslipSpec(
  org: { id: number; name: string; currency: string },
  row: Payslip,
) {
  const text = (text: string): PdfBlock => ({ type: "text", text });
  const blocks: PdfBlock[] = [
    text(
      `Employee: ${row.employee_name} (${row.employee_code || row.employee_id})`,
    ),
    text(`Department: ${row.department} · Designation: ${row.employee_role}`),
    text(
      `Period: ${row.period_start} to ${row.period_end} · Pay date: ${row.pay_date}`,
    ),
    text(
      `Logged hours: ${row.regular_hours} regular / ${row.overtime_hours} overtime`,
    ),
  ];
  for (const category of ["EARNING", "DEDUCTION", "REIMBURSEMENT"] as const) {
    blocks.push({ type: "text", text: category, bold: true });
    for (const i of row.line_items.filter((i) => i.category === category)) {
      blocks.push({
        type: "money",
        label: i.name,
        minor: i.amount_minor,
        currency: row.currency,
      });
      blocks.push(
        text(
          `${i.quantity} ${i.unit} · Rate source: ${i.rate_source} · Rule: ${i.rule_used} · Source: ${i.source_type} ${i.source_ids.join(", ")} · Work dates: ${i.work_dates.join(", ")}`,
        ),
      );
    }
  }
  for (const [label, minor] of [
    ["Basic salary", row.basic_salary_minor],
    ["Gross earnings", row.gross_pay_minor],
    ["Deductions", row.total_deductions_minor],
    ["Reimbursements", row.reimbursements_minor],
    ["Net pay", row.net_pay_minor],
  ] as const)
    blocks.push({ type: "money", label, minor, currency: row.currency });
  if (row.notes) blocks.push(text(`Remarks: ${row.notes}`));
  return {
    ...baseLetterSpec(org, "PAYSLIP", blocks),
    reference: row.payslip_number,
  };
}

const notesSchema = z.object({ notes: z.string() });

export default function PayslipPage() {
  const { payslipId, runId } = useParams(),
    { context } = useWorkspace();
  return (
    <Owner
      key={`${context.sessionKey}:${context.generation}:${context.orgId}:${payslipId}:${runId}`}
      id={Number(payslipId)}
      runId={Number(runId)}
    />
  );
}

function Owner({ id, runId }: { id: number; runId: number }) {
  const q = usePayslip(id);
  if (q.isLoading) return <LoadingState />;
  if (!q.data || q.isError || q.data.payroll_run_id !== runId)
    return <ErrorState onRetry={() => void q.refetch()} />;
  return <PayslipDetail key={q.data.id} row={q.data} />;
}

function PayslipDetail({ row }: { row: Payslip }) {
  const { context, organization, role } = useWorkspace(),
    { store } = useAuth(),
    action = useOwnedAction(`payslip:${row.id}`, payrollResources),
    form = useForm<z.infer<typeof notesSchema>>({
      resolver: zodResolver(notesSchema),
      defaultValues: { notes: row.notes },
    });
  const editable =
    role !== "viewer" && !["APPROVED", "PAID"].includes(row.status);

  // Check if basic pay was prorated by hours from timesheet
  const isHourlyProrated = row.line_items.some(
    (i) =>
      i.category === "EARNING" &&
      (i.rate_source.includes("hourly") ||
        i.rule_used.includes("hourly") ||
        i.unit === "hours"),
  );

  return (
    <DetailPage
      title={row.payslip_number || `Payslip #${row.id}`}
      description={`Official salary disbursement slip for ${row.employee_name}`}
      breadcrumbs={
        <Link to={`/org/${context.orgId}/payroll/${row.payroll_run_id}`}>
          Payroll Run
        </Link>
      }
      actions={
        <Button
          pending={action.pending}
          className="gap-2 shadow-xs"
          onClick={() =>
            void action.run(async () => {
              const { renderBrandedPdf, saveLocalPdf } =
                await import("../../api/render-branded");
              const blob = await renderBrandedPdf(
                organization,
                payslipSpec(organization, row),
                "modern",
                context,
                (c) => action.current() && store.isCurrent(c),
              );
              if (action.current())
                await saveLocalPdf(blob, `${row.payslip_number}.pdf`);
            })
          }
        >
          <FileDown className="h-4 w-4" />
          Download Payslip PDF
        </Button>
      }
    >
      <div className="space-y-6 w-full">
        {/* Payslip Header Card */}
        <div className="p-6 rounded-2xl bg-surface border border-border shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border/80">
            <div>
              <div className="flex items-center gap-3">
                <StatusBadge domain="payroll" value={row.status} />
                <h3 className="text-base font-semibold text-text-primary">
                  {row.employee_name}
                </h3>
                {row.employee_code && (
                  <span className="text-xs px-2 py-0.5 rounded font-mono bg-surface-subtle border border-border/70 text-text-secondary">
                    {row.employee_code}
                  </span>
                )}
              </div>
              <p className="text-xs text-text-secondary mt-1 flex items-center gap-2">
                <span>{row.employee_role}</span>
                <span>·</span>
                <span>{row.department}</span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-text-secondary">
              <span className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-surface-subtle border border-border/70">
                <Calendar className="h-3.5 w-3.5 text-text-tertiary" />
                <DateText value={row.period_start} /> –{" "}
                <DateText value={row.period_end} />
              </span>
              <span className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-surface-subtle border border-border/70 font-mono">
                <Clock className="h-3.5 w-3.5 text-text-tertiary" />
                {row.regular_hours}h reg / {row.overtime_hours}h OT
              </span>
            </div>
          </div>

          {/* Hourly Proration Notice */}
          {isHourlyProrated && (
            <div className="p-3.5 rounded-xl bg-primary/5 border border-primary/20 text-xs text-text-secondary flex items-start gap-2.5">
              <Clock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div>
                <strong className="text-text-primary font-semibold">
                  Timesheet Hours Proration Applied:
                </strong>{" "}
                Basic salary is calculated on an hourly-equivalent basis (Monthly
                base ÷ standard period work hours × {row.regular_hours} approved
                timesheet hours).
              </div>
            </div>
          )}

          {/* 5-Card Financial Breakdown */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pt-2">
            <StatCard
              label="Basic Pay"
              value={
                <MoneyText
                  minor={row.basic_salary_minor}
                  currency={row.currency}
                />
              }
              scope={isHourlyProrated ? "Prorated by hours" : "Monthly base"}
            />
            <StatCard
              label="Gross Earnings"
              value={
                <MoneyText
                  minor={row.gross_pay_minor}
                  currency={row.currency}
                />
              }
              scope={`Includes OT & allowances`}
            />
            <StatCard
              label="Deductions"
              value={
                <span className="text-destructive">
                  {row.total_deductions_minor > 0 ? "-" : ""}
                  <MoneyText
                    minor={row.total_deductions_minor}
                    currency={row.currency}
                  />
                </span>
              }
              scope="Taxes & LOP"
            />
            <StatCard
              label="Reimbursements"
              value={
                <MoneyText
                  minor={row.reimbursements_minor}
                  currency={row.currency}
                />
              }
              scope="Non-taxable expenses"
            />
            <StatCard
              label="Net Disbursed"
              value={
                <span className="text-(--success-fg) font-bold">
                  <MoneyText
                    minor={row.net_pay_minor}
                    currency={row.currency}
                  />
                </span>
              }
              scope="Final bank disbursement"
            />
          </div>
        </div>

        {/* Line Items Card */}
        <div className="rounded-2xl bg-surface border border-border shadow-xs overflow-hidden">
          <div className="p-5 border-b border-border">
            <h3 className="text-base font-semibold text-text-primary">
              Calculation Trace & Line Items
            </h3>
            <p className="text-xs text-text-secondary">
              Auditable breakdown of rates, multipliers, overtime rules, and
              source dates.
            </p>
          </div>
          <DataTable<Payslip["line_items"][number] & { key: number }>
            mode="client"
            label="Payslip calculation trace"
            getRowId={(r) => String(r.key)}
            data={row.line_items.map((i, key) => ({ ...i, key }))}
            columns={[
              {
                accessorKey: "name",
                header: "Line item",
                cell: ({ row: r }) => (
                  <span className="font-medium text-text-primary text-xs">
                    {r.original.name}
                  </span>
                ),
              },
              {
                accessorKey: "category",
                header: "Category",
                cell: ({ row: r }) => (
                  <span className="text-(length:--font-small) px-2 py-0.5 rounded font-mono bg-surface-subtle border border-border/60 uppercase">
                    {r.original.category}
                  </span>
                ),
              },
              {
                accessorKey: "amount_minor",
                header: "Amount",
                meta: { align: "right" },
                cell: ({ row: r }) => (
                  <div
                    className={`font-semibold tabular-nums text-xs ${
                      r.original.category === "DEDUCTION"
                        ? "text-destructive"
                        : "text-text-primary"
                    }`}
                  >
                    {r.original.category === "DEDUCTION" ? "-" : ""}
                    <MoneyText
                      minor={r.original.amount_minor}
                      currency={row.currency}
                    />
                  </div>
                ),
              },
              {
                id: "trace",
                header: "Calculation Trace",
                cell: ({ row: r }) => (
                  <div className="text-xs text-text-secondary">
                    <span className="font-medium text-text-primary font-mono">
                      {r.original.quantity} {r.original.unit}
                    </span>{" "}
                    ·{" "}
                    <MoneyText
                      minor={r.original.effective_rate_minor}
                      currency={row.currency}
                    />{" "}
                    × {r.original.multiplier}
                    <p className="text-(length:--font-small) text-text-tertiary mt-0.5">
                      {r.original.rate_source} · {r.original.rule_used} ·{" "}
                      {r.original.source_type}{" "}
                      {r.original.source_ids.join(", ")}
                    </p>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>

      <FormPage
        noValidate
        title="Remarks and notes"
        unsaved={editable && form.formState.isDirty}
        onSubmit={form.handleSubmit((v) =>
          action
            .run(
              () =>
                payrollApi.notes(store.api, context, row.id, {
                  notes: v.notes,
                  meta_json: row.meta_json,
                }),
              (saved) => form.reset({ notes: saved.notes }),
            )
            .then(() => {}),
        )}
        saveActions={
          editable && (
            <Button type="submit" pending={action.pending}>
              Save notes
            </Button>
          )
        }
      >
        <RHFTextarea
          control={form.control}
          name="notes"
          label="Payslip notes"
          inputProps={{ readOnly: !editable }}
        />
      </FormPage>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
    </DetailPage>
  );
}
