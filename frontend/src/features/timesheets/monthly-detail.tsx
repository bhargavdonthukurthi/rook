import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Button, DataTable, DateText, Dialog, StatusBadge, type DataTableState } from "../../design-system";
import { formatHours } from "../../domain/number-format";
import type { MonthlyEmployeeRow } from "./monthly-model";
import type { Timesheet } from "./model";

export function MonthlyDetail({ row, close, onEditWeek }: {
  row: MonthlyEmployeeRow;
  close: () => void;
  onEditWeek: (entry: Timesheet) => void;
}) {
  const [state, setState] = useState<DataTableState>({ sorting: [], globalFilter: "", pagination: { pageIndex: 0, pageSize: 20 } });
  const columns: ColumnDef<Timesheet>[] = [
    { accessorKey: "work_date", header: "Date", cell: ({ row }) => <DateText value={row.original.work_date} /> },
    { id: "project", header: "Project", cell: ({ row: { original: entry } }) => entry.project_name || (entry.project_id ? `Project #${entry.project_id}` : "General / Overhead") },
    { accessorKey: "regular_hours", header: "Regular", meta: { align: "right" }, cell: ({ row }) => formatHours(row.original.regular_hours) },
    { accessorKey: "overtime_hours", header: "Overtime", meta: { align: "right" }, cell: ({ row }) => formatHours(row.original.overtime_hours) },
    { id: "status", header: "Status", cell: ({ row }) => <StatusBadge domain="timesheet" value={row.original.status} /> },
    { accessorKey: "notes", header: "Notes", cell: ({ row }) => row.original.notes || "—" },
    { id: "actions", header: "Action", cell: ({ row }) => <Button variant="ghost" size="sm" onClick={() => onEditWeek(row.original)}>Open week of <DateText value={row.original.work_date} /></Button> },
  ];
  return <Dialog open title={`${row.name} monthly review`} description={`${formatHours(row.total)} recorded across ${row.entries.length} ${row.entries.length === 1 ? "entry" : "entries"}.`} onOpenChange={(open) => { if (!open) close(); }}>
    <div className="timesheets-detail">
      <DataTable mode="client" label={`${row.name} monthly entries`} variant="embedded" stickyHeader maxBodyHeight="50vh" data={row.entries} getRowId={(entry) => String(entry.id)} columns={columns} state={state} onStateChange={setState} />
    </div>
    <div className="dialog-footer"><Button variant="secondary" onClick={close}>Close</Button></div>
  </Dialog>;
}
