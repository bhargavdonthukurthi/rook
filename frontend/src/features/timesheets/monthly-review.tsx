import { useState } from "react";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  StatusBadge,
  selectionColumn,
  type DataTableState,
} from "../../design-system";
import type { MonthlyEmployeeRow } from "./monthly-model";
export type MonthlyReviewTableProps = {
  rows: MonthlyEmployeeRow[];
  selectedEmployeeIds: readonly number[];
  onSelectedEmployeeIdsChange: (ids: number[]) => void;
  onReview: (row: MonthlyEmployeeRow) => void;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  selectionDisabled?: boolean;
  onFilterChange?: () => void;
};
const hours = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
/** Recorded hour ledger. Parent owns the period/filter scope and clears selection when it changes. */
export function MonthlyReviewTable({
  rows,
  selectedEmployeeIds,
  onSelectedEmployeeIdsChange,
  onReview,
  loading,
  error,
  onRetry,
  selectionDisabled,
  onFilterChange,
}: MonthlyReviewTableProps) {
  const [state, setState] = useState<DataTableState>({
    sorting: [],
    globalFilter: "",
    pagination: { pageIndex: 0, pageSize: 20 },
  });
  const rowSelection: RowSelectionState = Object.fromEntries(
    selectedEmployeeIds.map((id) => [String(id), true]),
  );
  const columns: ColumnDef<MonthlyEmployeeRow>[] = [
    selectionColumn((row) => row.name),
    { accessorKey: "name", header: "Employee" },
    ...(["regular", "overtime", "total"] as const).map((key) => ({
      accessorKey: key,
      header:
        key === "regular"
          ? "Regular hours"
          : key === "overtime"
            ? "Overtime"
            : "Total hours",
      meta: { align: "right" as const },
      cell: ({ row }: { row: { original: MonthlyEmployeeRow } }) =>
        hours.format(row.original[key]),
    })),
    {
      id: "states",
      header: "Entry states",
      cell: ({ row }) =>
        Object.keys(row.original.statusCounts).length
          ? Object.entries(row.original.statusCounts).map(([status, count]) => (
              <span key={status}>
                <StatusBadge domain="timesheet" value={status} /> {count}{" "}
              </span>
            ))
          : "No entries",
    },
    {
      id: "review",
      header: "Review",
      cell: ({ row }) => (
        <Button
          variant="ghost"
          aria-label={`Review ${row.original.name}`}
          onClick={() => onReview(row.original)}
        >
          Review
        </Button>
      ),
    },
  ];
  return (
    <div className="timesheets-monthly-table">
    <DataTable
      mode="client"
      label="monthly employees"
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
