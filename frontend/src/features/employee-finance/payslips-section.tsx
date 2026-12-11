import { Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  CurrencyAmount,
  DataTable,
  DateText,
  ErrorState,
  LoadingState,
  StatusBadge,
  tableAmountColumn,
  tableTokenColumn,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { normalizeCurrency } from "../../domain/money";
import { safeMessage } from "../../api/errors";
import type { Payslip } from "../payroll/public";
import { useEmployeePayslips } from "./hooks";

/**
 * Payslip history for the Financial Hub. Newest pay period first (the API
 * orders by period end); each row deep-links to the payslip page, where the
 * branded PDF lives.
 */
export function PayslipsSection({
  employeeId,
  currency,
}: {
  employeeId: number;
  currency: string;
}) {
  const { context } = useWorkspace();
  const slips = useEmployeePayslips(employeeId);
  return (
    <PayslipsTable
      slips={slips}
      currency={currency}
      payslipPath={(slip) =>
        `/org/${context.orgId}/payroll/${slip.payroll_run_id}/payslips/${slip.id}`
      }
    />
  );
}

/** Table and states separated from data sourcing so tests can drive it directly. */
export function PayslipsTable({
  slips,
  currency,
  payslipPath,
}: {
  slips: Pick<
    UseQueryResult<Payslip[]>,
    "isPending" | "data" | "error" | "refetch"
  >;
  currency: string;
  payslipPath: (slip: Payslip) => string;
}) {
  if (slips.isPending) return <LoadingState label="Loading payslips" />;
  if (!slips.data)
    return (
      <ErrorState
        title="Could not load payslips"
        description={safeMessage(slips.error)}
        onRetry={() => void slips.refetch()}
      />
    );
  return (
    <DataTable<Payslip>
      mode="client"
      label="Employee payslips"
      data={slips.data}
      getRowId={(row) => String(row.id)}
      emptyTitle="No payslips yet"
      emptyDescription="Payslips appear here once a pay run is calculated for this worker."
      columns={[
        tableTokenColumn(
          {
            accessorKey: "payslip_number",
            header: "Payslip",
            cell: ({ row }) => (
              <Link to={payslipPath(row.original)}>
                {row.original.payslip_number}
              </Link>
            ),
          },
          "reference",
        ),
        tableTokenColumn({
          id: "period",
          header: "Period",
          accessorFn: (row) => `${row.period_start}–${row.period_end}`,
          cell: ({ row }) => (
            <>
              <DateText value={row.original.period_start} /> –{" "}
              <DateText value={row.original.period_end} />
            </>
          ),
        }),
        tableTokenColumn({
          accessorKey: "pay_date",
          header: "Pay date",
          cell: ({ row }) => <DateText value={row.original.pay_date} />,
        }),
        tableTokenColumn({
          accessorKey: "status",
          header: "Status",
          cell: ({ row }) => (
            <StatusBadge domain="payroll" value={row.original.status} />
          ),
        }),
        tableAmountColumn({
          id: "net_pay",
          header: "Net pay",
          accessorFn: (row) => row.net_pay_minor,
          cell: ({ row }) => (
            <CurrencyAmount
              minor={row.original.net_pay_minor}
              currency={
                normalizeCurrency(row.original.currency) ?? currency
              }
            />
          ),
        }),
      ]}
    />
  );
}
