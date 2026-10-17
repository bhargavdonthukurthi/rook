import { useParams, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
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
  return (
    <DetailPage
      title={row.payslip_number || `Payslip ${row.id}`}
      description={row.employee_name}
      breadcrumbs={
        <Link to={`/org/${context.orgId}/payroll/${row.payroll_run_id}`}>
          Payroll run
        </Link>
      }
      actions={
        <Button
          pending={action.pending}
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
          Download payslip PDF
        </Button>
      }
    >
      <p>
        <DateText value={row.period_start} /> to{" "}
        <DateText value={row.period_end} />
      </p>
      <StatusBadge domain="payroll" value={row.status} />
      <p>
        {row.employee_name} · {row.employee_code} · {row.department} ·{" "}
        {row.employee_role}
      </p>
      <p>
        Pay date <DateText value={row.pay_date} /> · {row.regular_hours} regular
        / {row.overtime_hours} overtime hours
      </p>
      <DataTable<Payslip["line_items"][number] & { key: number }>
        mode="client"
        label="Payslip calculation trace"
        getRowId={(r) => String(r.key)}
        data={row.line_items.map((i, key) => ({ ...i, key }))}
        columns={[
          { accessorKey: "name", header: "Line item" },
          { accessorKey: "category", header: "Category" },
          {
            accessorKey: "amount_minor",
            header: "Amount",
            meta: { align: "right" },
            cell: ({ row: r }) => (
              <MoneyText
                minor={r.original.amount_minor}
                currency={row.currency}
              />
            ),
          },
          {
            id: "trace",
            header: "Calculation trace",
            cell: ({ row: r }) => (
              <div>
                {r.original.quantity} {r.original.unit} ·{" "}
                <MoneyText
                  minor={r.original.effective_rate_minor}
                  currency={row.currency}
                />{" "}
                × {r.original.multiplier}
                <p>
                  {r.original.rate_source} · {r.original.rule_used} ·{" "}
                  {r.original.source_type} {r.original.source_ids.join(", ")} ·{" "}
                  {r.original.work_dates.map((date, index) => (
                    <span key={`${date}:${index}`}>
                      {index > 0 && ", "}
                      <DateText value={date} />
                    </span>
                  ))}
                </p>
              </div>
            ),
          },
        ]}
      />
      {[
        ["Basic salary", row.basic_salary_minor],
        ["Gross earnings", row.gross_pay_minor],
        ["Deductions", row.total_deductions_minor],
        ["Reimbursements", row.reimbursements_minor],
        ["Net pay", row.net_pay_minor],
      ].map(([label, minor]) => (
        <p key={label}>
          {label}: <MoneyText minor={Number(minor)} currency={row.currency} />
        </p>
      ))}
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
