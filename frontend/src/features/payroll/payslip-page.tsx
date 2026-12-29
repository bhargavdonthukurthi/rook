import { useParams, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { FileDown, ReceiptText } from "lucide-react";
import {
  Breadcrumbs,
  Button,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  ErrorState,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
  RHFTextarea,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useTabParam,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import { UnsavedChangesGuard } from "../../layouts/unsaved-changes";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { payrollApi } from "../../api/payroll";
import { withDocumentStyle } from "../../api/org-pdf-branding";
import { useDocumentStyle } from "../documents/public";
import { safeMessage } from "../../api/errors";
import { formatHours, formatNumber } from "../../domain/number-format";
import { useOwnedAction } from "../../api/owned-action";
import { usePayslip, payrollResources } from "./hooks";
import {
  formatDateOnly,
  lineQuantityText,
  payslipCategoryLabel,
  type Payslip,
} from "./model";
import { baseLetterSpec } from "../letters/public";
import type { PdfBlock } from "../../document-engine";

type LineItem = Payslip["line_items"][number];
const PDF_SECTION_TITLES = {
  EARNING: "Earnings",
  DEDUCTION: "Deductions",
  REIMBURSEMENT: "Reimbursements",
} as const;

/** Employee-facing payslip: formatted dates and hours, no internal rate/rule/source trace. */
export function payslipSpec(
  org: { id: number; name: string; currency: string },
  row: Payslip,
) {
  const text = (text: string, bold = false): PdfBlock => ({
    type: "text",
    text,
    ...(bold ? { bold } : {}),
  });
  const blocks: PdfBlock[] = [
    text(
      `Employee: ${row.employee_name} (${row.employee_code || row.employee_id})`,
    ),
    text(`Department: ${row.department} · Designation: ${row.employee_role}`),
    text(
      `Pay period: ${formatDateOnly(row.period_start)} to ${formatDateOnly(row.period_end)} · Pay date: ${formatDateOnly(row.pay_date)}`,
    ),
    text(
      `Logged hours: ${formatHours(row.regular_hours)} regular / ${formatHours(row.overtime_hours)} overtime`,
    ),
  ];
  for (const category of ["EARNING", "DEDUCTION", "REIMBURSEMENT"] as const) {
    const items = row.line_items.filter((i) => i.category === category);
    if (!items.length) continue;
    blocks.push(text(PDF_SECTION_TITLES[category], true));
    for (const i of items) {
      blocks.push({
        type: "money",
        label: i.name,
        minor: i.amount_minor,
        currency: row.currency,
      });
      const quantity = lineQuantityText(i);
      if (quantity) blocks.push(text(quantity));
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
  const q = usePayslip(id),
    { context } = useWorkspace();
  const runPath = `/org/${context.orgId}/payroll/${runId}`;
  const shell = (children: React.ReactNode) => (
    <DetailPage
      title="Payslip"
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Payroll", href: `/org/${context.orgId}/payroll` },
            { label: "Pay run", href: runPath },
            { label: "Payslip" },
          ]}
        />
      }
    >
      {children}
    </DetailPage>
  );
  if (q.isLoading) return shell(<LoadingState label="Loading payslip" />);
  if (!q.data || q.isError || q.data.payroll_run_id !== runId)
    return shell(
      <ErrorState
        title="Could not load this payslip"
        description={
          q.isError
            ? safeMessage(q.error)
            : "This payslip was not found in this pay run."
        }
        onRetry={() => void q.refetch()}
        action={
          <Link
            to={runPath}
            className={buttonVariants({ variant: "secondary" })}
          >
            Back to pay run
          </Link>
        }
      />,
    );
  return <PayslipDetail key={q.data.id} row={q.data} />;
}

function LineTable({
  label,
  items,
  currency,
  negative = false,
}: {
  label: string;
  items: readonly LineItem[];
  currency: string;
  negative?: boolean;
}) {
  return (
    <DetailPanel title={label} count={items.length}>
      <DataTable<LineItem & { key: number }>
        variant="embedded"
        mode="client"
        label={label}
        getRowId={(r) => String(r.key)}
        data={items.map((i, key) => ({ ...i, key }))}
        columns={[
          tableTextColumn({ accessorKey: "name", header: "Description" }),
          tableAmountColumn({
            id: "quantity",
            header: "Quantity",
            cell: ({ row }) =>
              lineQuantityText(row.original) || (
                <span className="text-muted">—</span>
              ),
          }),
          tableAmountColumn({
            accessorKey: "amount_minor",
            header: "Amount",
            cell: ({ row }) => (
              <span className={negative ? "text-destructive" : undefined}>
                <CurrencyAmount
                  minor={row.original.amount_minor}
                  currency={currency}
                  sign={
                    negative && row.original.amount_minor > 0 ? "-" : undefined
                  }
                />
              </span>
            ),
          }),
        ]}
      />
    </DetailPanel>
  );
}

const TAB_VALUES = ["statement", "trace"] as const;

function PayslipDetail({ row }: { row: Payslip }) {
  const { context, organization, role } = useWorkspace(),
    { store } = useAuth(),
    documentStyle = useDocumentStyle(),
    download = useOwnedAction(`payslip:${row.id}:pdf`, payrollResources),
    notes = useOwnedAction(`payslip:${row.id}`, payrollResources),
    [tab, setTab] = useTabParam(TAB_VALUES, "statement"),
    form = useForm<z.infer<typeof notesSchema>>({
      resolver: zodResolver(notesSchema),
      defaultValues: { notes: row.notes },
    });
  const editable =
    role !== "viewer" && !["APPROVED", "PAID", "REVERSED"].includes(row.status);
  const runPath = `/org/${context.orgId}/payroll/${row.payroll_run_id}`;
  const disbursed = row.status === "PAID";

  // Basic pay prorated by approved timesheet hours.
  const isHourlyProrated = row.line_items.some(
    (i) =>
      i.category === "EARNING" &&
      (i.rate_source.includes("hourly") ||
        i.rule_used.includes("hourly") ||
        i.unit === "hours"),
  );
  const byCategory = (category: LineItem["category"]) =>
    row.line_items.filter((i) => i.category === category);
  const earnings = byCategory("EARNING"),
    deductions = byCategory("DEDUCTION"),
    reimbursements = byCategory("REIMBURSEMENT");

  return (
    <RecordPage
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Payroll", href: `/org/${context.orgId}/payroll` },
            { label: "Pay run", href: runPath },
            { label: row.payslip_number || `Payslip #${row.id}` },
          ]}
        />
      }
      highlights={
        <HighlightsPanel
          icon={<ReceiptText />}
          objectLabel="Payslip"
          title={row.payslip_number || `Payslip #${row.id}`}
          status={<StatusBadge domain="payroll" value={row.status} />}
          actions={
            <>
              <Button
                pending={download.pending}
                onClick={() =>
                  void download.run(async () => {
                    const { renderBrandedPdf, saveLocalPdf } =
                      await import("../../api/render-branded");
                    const current = (c: typeof context) =>
                      download.current() && store.isCurrent(c);
                    // The organization's header look, footer line and letterhead (only when its default invoice template sets them).
                    const spec = await withDocumentStyle(
                      payslipSpec(organization, row),
                      organization,
                      context,
                      current,
                      undefined,
                      documentStyle,
                    );
                    const blob = await renderBrandedPdf(
                      organization,
                      spec,
                      "modern",
                      context,
                      current,
                    );
                    if (download.current())
                      await saveLocalPdf(blob, `${row.payslip_number}.pdf`);
                  })
                }
              >
                <FileDown aria-hidden="true" />
                Download PDF
              </Button>
              {download.error && (
                <p role="alert" className="field-error">
                  Could not create the PDF. {download.error}
                </p>
              )}
            </>
          }
          fields={[
            { label: "Net pay", kind: "financial" as const, value: <MoneyText minor={row.net_pay_minor} currency={row.currency} /> },
            {
              label: "Employee",
              value: row.employee_code
                ? `${row.employee_name} (${row.employee_code})`
                : row.employee_name,
            },
            {
              label: "Role and department", omitWhenEmpty: true,
              value: [row.employee_role, row.department]
                .filter(Boolean)
                .join(" · "),
            },
            {
              label: "Pay period",
              value: (
                <>
                  <DateText value={row.period_start} /> –{" "}
                  <DateText value={row.period_end} />
                </>
              ),
            },
            {
              label: "Pay date",
              value: row.pay_date ? <DateText value={row.pay_date} /> : null,
            },
            {
              label: "Logged hours",
              value: `${formatHours(row.regular_hours)} regular · ${formatHours(row.overtime_hours)} overtime`,
            },
            {
              label: "Gross pay",
              value: (
                <MoneyText
                  minor={row.gross_pay_minor}
                  currency={row.currency}
                />
              ),
            },
          ]}
        />
      }
    >
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as (typeof TAB_VALUES)[number])}
      >
        <TabsList label="Payslip sections">
          <TabsTrigger value="statement">Statement</TabsTrigger>
          <TabsTrigger value="trace">Audit trace</TabsTrigger>
        </TabsList>

        <TabsContent value="statement">
          {isHourlyProrated && (
            <InlineAlert tone="info">
              Basic pay is based on approved timesheet hours: the monthly base
              divided by the standard hours for the period, multiplied by{" "}
              {formatHours(row.regular_hours)} approved hours.
            </InlineAlert>
          )}
          {earnings.length > 0 && (
            <LineTable
              label="Earnings"
              items={earnings}
              currency={row.currency}
            />
          )}
          {deductions.length > 0 && (
            <LineTable
              label="Deductions"
              items={deductions}
              currency={row.currency}
              negative
            />
          )}
          {reimbursements.length > 0 && (
            <LineTable
              label="Reimbursements"
              items={reimbursements}
              currency={row.currency}
            />
          )}
          <DetailPanel title="Summary">
            <DetailGrid
              aria-label="Payslip summary"
              items={[
                {
                  label: "Basic salary",
                  value: (
                    <MoneyText
                      minor={row.basic_salary_minor}
                      currency={row.currency}
                    />
                  ),
                },
                {
                  label: "Gross earnings",
                  value: (
                    <MoneyText
                      minor={row.gross_pay_minor}
                      currency={row.currency}
                    />
                  ),
                },
                {
                  label: "Deductions",
                  value: (
                    <span className="text-destructive">
                      {row.total_deductions_minor > 0 ? "-" : ""}
                      <MoneyText
                        minor={row.total_deductions_minor}
                        currency={row.currency}
                      />
                    </span>
                  ),
                },
                {
                  label: "Reimbursements",
                  value: (
                    <MoneyText
                      minor={row.reimbursements_minor}
                      currency={row.currency}
                    />
                  ),
                },
                {
                  label: "Net pay",
                  value: (
                    <strong>
                      <MoneyText
                        minor={row.net_pay_minor}
                        currency={row.currency}
                      />
                    </strong>
                  ),
                },
                {
                  label: "Payment",
                  value: disbursed ? "Recorded paid" : "Not yet recorded paid",
                },
              ]}
            />
          </DetailPanel>
        </TabsContent>

        <TabsContent value="trace">
          {(() => {
            const prov =
              row.meta_json &&
              typeof row.meta_json === "object" &&
              "policy_provenance" in row.meta_json &&
              row.meta_json.policy_provenance &&
              typeof row.meta_json.policy_provenance === "object"
                ? (row.meta_json.policy_provenance as Record<string, unknown>)
                : null;
            return (
              <DetailPanel title="Policy & calculation provenance">
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-foreground">
                    Calculation details &amp; rate provenance
                  </summary>
                  <div className="pt-3">
                    {prov ? (
                      <DetailGrid
                        aria-label="Policy provenance"
                        items={[
                          {
                            label: "Business default",
                            value:
                              typeof prov.org_policy_version_number === "number"
                                ? `Version ${prov.org_policy_version_number}`
                                : "Workspace settings fallback",
                          },
                          {
                            label: "Working hours basis",
                            value: String(prov.working_hours_source ?? "Not recorded"),
                          },
                          {
                            label: "Standard hours",
                            value: `${String(prov.standard_hours_per_day ?? "—")}h/day · ${String(prov.standard_hours_per_week ?? "—")}h/wk`,
                          },
                          {
                            label: "Overtime mode",
                            value: String(prov.overtime_calculation_mode ?? "—"),
                          },
                          {
                            label: "Pay cycle",
                            value: String(prov.pay_cycle_frequency ?? "MONTHLY"),
                          },
                          {
                            label: "Proration strategy",
                            value: String(prov.proration_strategy ?? "NONE"),
                          },
                          ...(prov.compensation_id
                            ? [
                                {
                                  label: "Compensation revision",
                                  value: `#${String(prov.compensation_id)}`,
                                },
                              ]
                            : []),
                        ]}
                      />
                    ) : (
                      <p className="text-secondary">
                        Policy source not recorded (legacy run).
                      </p>
                    )}
                  </div>
                </details>
              </DetailPanel>
            );
          })()}
          <DetailPanel title="Calculation trace" count={row.line_items.length}>
            <p className="text-secondary">
              How each line was calculated: rates, multipliers, rules and the
              work dates they came from.
            </p>
            <DataTable<LineItem & { key: number }>
              mode="client"
              label="Payslip calculation trace"
              getRowId={(r) => String(r.key)}
              data={row.line_items.map((i, key) => ({ ...i, key }))}
              columns={[
                tableTextColumn({ accessorKey: "name", header: "Line item" }),
                tableTokenColumn({
                  accessorKey: "category",
                  header: "Category",
                  cell: ({ row: r }) => payslipCategoryLabel(r.original.category),
                }),
                tableAmountColumn({
                  accessorKey: "amount_minor",
                  header: "Amount",
                  cell: ({ row: r }) => (
                    <span
                      className={
                        r.original.category === "DEDUCTION"
                          ? "text-destructive"
                          : undefined
                      }
                    >
                      <CurrencyAmount
                        minor={r.original.amount_minor}
                        currency={row.currency}
                        sign={
                          r.original.category === "DEDUCTION" ? "-" : undefined
                        }
                      />
                    </span>
                  ),
                }),
                tableTextColumn({
                  id: "trace",
                  header: "Calculation trace",
                  cell: ({ row: r }) => (
                    <div>
                      <span>
                        {formatNumber(r.original.quantity)} {r.original.unit}
                      </span>{" "}
                      ·{" "}
                      <MoneyText
                        minor={r.original.effective_rate_minor}
                        currency={row.currency}
                      />{" "}
                      × {formatNumber(r.original.multiplier)}
                      <p className="text-muted">
                        {r.original.rate_source} · {r.original.rule_used} ·{" "}
                        {r.original.source_type}{" "}
                        {r.original.source_ids.join(", ")}
                      </p>
                      {r.original.work_dates.length > 0 && (
                        <p className="text-muted">
                          Work dates:{" "}
                          {r.original.work_dates.map((date, index) => (
                            <span key={`${date}-${index}`}>
                              {index > 0 && ", "}
                              <DateText value={date} />
                            </span>
                          ))}
                        </p>
                      )}
                    </div>
                  ),
                }),
              ]}
            />
          </DetailPanel>
        </TabsContent>
      </Tabs>

      <DetailPanel title="Remarks and notes">
        <UnsavedChangesGuard unsaved={editable && form.formState.isDirty} />
        <form
          noValidate
          className="field-stack"
          onSubmit={form.handleSubmit((v) =>
            notes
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
        >
          <RHFTextarea
            control={form.control}
            name="notes"
            label="Payslip notes"
            inputProps={{ readOnly: !editable }}
          />
          {notes.error && <InlineAlert tone="error">{notes.error}</InlineAlert>}
          {editable && (
            <div>
              <Button type="submit" pending={notes.pending}>
                Save notes
              </Button>
            </div>
          )}
        </form>
      </DetailPanel>
    </RecordPage>
  );
}
