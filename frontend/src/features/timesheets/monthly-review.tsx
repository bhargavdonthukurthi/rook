import { useState } from "react";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import {
  Badge,
  Button,
  DataTable,
  StatusBadge,
  selectionColumn,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type DataTableState,
  type DataTableProps,
} from "../../design-system";
import { formatHours } from "../../domain/number-format";
import { hasCapOverride, hasSignatureWaived } from "./model";
import type { MonthlyEmployeeRow } from "./monthly-model";
export type MonthlyReviewTableProps = {
  operational?: DataTableProps<MonthlyEmployeeRow>["operational"];
  state?: DataTableState;
  onStateChange?: (next: DataTableState) => void;
  rows: MonthlyEmployeeRow[];
  expectedHours?: Readonly<Record<number, number>>;
  selectedEmployeeIds: readonly number[];
  onSelectedEmployeeIdsChange: (ids: number[]) => void;
  onReview: (row: MonthlyEmployeeRow) => void;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  selectionDisabled?: boolean;
  onFilterChange?: () => void;
};
/** Recorded hour ledger. Parent owns the period/filter scope and clears selection when it changes. */
export function MonthlyReviewTable({
  operational,
  state: controlledState,
  onStateChange,
  rows,
  expectedHours,
  selectedEmployeeIds,
  onSelectedEmployeeIdsChange,
  onReview,
  loading,
  error,
  onRetry,
  selectionDisabled,
  onFilterChange,
}: MonthlyReviewTableProps) {
  const [localState, setLocalState] = useState<DataTableState>({
    sorting: [],
    globalFilter: "",
    pagination: { pageIndex: 0, pageSize: 20 },
  });
  const state = controlledState ?? localState;
  const setState = onStateChange ?? setLocalState;
  const rowSelection: RowSelectionState = Object.fromEntries(
    selectedEmployeeIds.map((id) => [String(id), true]),
  );
  const nameCounts = new Map<string, number>();
  for (const row of rows)
    nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
  const employeeLabel = (row: MonthlyEmployeeRow) =>
    (nameCounts.get(row.name) ?? 0) > 1
      ? `${row.name} (ID ${row.employeeId})`
      : row.name;
  const columns: ColumnDef<MonthlyEmployeeRow>[] = [
    selectionColumn(employeeLabel),
    tableTextColumn({
      accessorKey: "name",
      enableHiding: false,
      header: "Employee",
      meta: { mobileLabel: "Employee" },
      cell: ({ row }) => employeeLabel(row.original),
    }),
    ...(["regular", "overtime", "total"] as const).map((key) =>
      tableAmountColumn<MonthlyEmployeeRow>({
        accessorKey: key,
        header:
          key === "regular"
            ? "Regular hours"
            : key === "overtime"
              ? "Overtime"
              : "Total hours",
        cell: ({ row }) => formatHours(row.original[key]),
      }),
    ),
    ...(expectedHours
      ? [
          tableAmountColumn<MonthlyEmployeeRow>({
            id: "expected",
            header: "Expected",
            accessorFn: (row) => expectedHours[row.employeeId] ?? 0,
            cell: ({ row }) =>
              expectedHours[row.original.employeeId] != null
                ? formatHours(expectedHours[row.original.employeeId]!)
                : "—",
          }),
        ]
      : []),
    tableTokenColumn({
      id: "states",
      header: "Entry states",
      meta: { mobileLabel: "Status" },
      cell: ({ row }) => {
        const hasOverride = row.original.entries.some((e) => hasCapOverride(e));
        const hasWaived = row.original.entries.some((e) => hasSignatureWaived(e));
        return Object.keys(row.original.statusCounts).length ? (
          <>
            {Object.entries(row.original.statusCounts).map(([status, count]) => (
              <span key={status} className="timesheets-state">
                <StatusBadge domain="timesheet" value={status} />{" "}
                <span className="timesheets-state-count">{count}</span>
              </span>
            ))}
            {hasWaived && (
              <span className="timesheets-state">
                <Badge tone="info">Signature waived</Badge>
              </span>
            )}
            {hasOverride && (
              <span className="timesheets-state">
                <Badge tone="warning">Cap Override</Badge>
              </span>
            )}
          </>
        ) : (
          <span className="text-muted">No entries</span>
        );
      },
    }),
    tableTokenColumn(
      {
        id: "review",
        header: "Review",
        meta: { mobileLabel: "Review" },
        cell: ({ row }) => (
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Review ${employeeLabel(row.original)}`}
            onClick={() => onReview(row.original)}
          >
            Review
          </Button>
        ),
      },
      "actions",
    ),
  ];
  return (
    <div className="timesheets-monthly-table">
    <DataTable
      operational={operational}
      mode="client"
      label="monthly employees"
      maxBodyHeight="60vh"
      data={rows}
      columns={columns}
      getRowId={(row) => String(row.employeeId)}
      loading={loading}
      error={error}
      onRetry={onRetry}
      selectionDisabled={selectionDisabled}
      state={state}
      onStateChange={(next) => {
        if (next.globalFilter !== state.globalFilter) {
          onSelectedEmployeeIdsChange([]);
          onFilterChange?.();
        }
        setState(next);
      }}
      rowSelection={rowSelection}
      onRowSelectionChange={(update) => {
        const next =
          typeof update === "function" ? update(rowSelection) : update;
        onSelectedEmployeeIdsChange(
          Object.keys(next)
            .filter((id) => next[id])
            .map(Number),
        );
      }}
    />
    </div>
  );
}
