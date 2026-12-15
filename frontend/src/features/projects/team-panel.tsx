import { useState, useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  DateText,
  ErrorState,
  FormDialog,
  FormField,
  InlineAlert,
  Input,
  LoadingState,
  RelatedList,
  RowActions,
  Select,
  StatusBadge,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import { useResourceAction } from "../../api/resource-hooks";
import { projectsApi, type ProjectAssignment } from "../../api/projects";
import { safeMessage } from "../../api/errors";
import { queryKey } from "../../auth/session";
import { canEditNonRetail } from "../../auth/permissions";
import { useEmployees } from "../employees/public";
import { calendarToday } from "../documents/public";

export function ProjectCrewPanel({ projectId }: { projectId: number }) {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const editable = canEditNonRetail(role);
  const action = useResourceAction();
  const assignments = useQuery({
    queryKey: queryKey(context, "project-assignments", projectId),
    queryFn: ({ signal }) =>
      projectsApi.assignments(store.api, context, projectId, signal),
    retry: false,
  });
  const employees = useEmployees();
  const [editing, setEditing] = useState<ProjectAssignment | "new" | null>(null);
  const [removing, setRemoving] = useState<ProjectAssignment | null>(null);

  const rows = useMemo(() => assignments.data ?? [], [assignments.data]);
  const warningSummary = useMemo(() => {
    let expired = 0;
    let expiring = 0;
    for (const r of rows) {
      if (r.has_expired_docs) expired += 1;
      else if (r.has_expiring_docs) expiring += 1;
    }
    return { expired, expiring };
  }, [rows]);

  const columns = useMemo<ColumnDef<ProjectAssignment>[]>(
    () => [
      tableTextColumn({
        accessorKey: "employee_name",
        header: "Worker",
        cell: ({ row }) => (
          <div>
            <strong>{row.original.employee_name}</strong>
            {row.original.employee_code && (
              <span className="ml-2 text-xs text-muted-foreground">
                {row.original.employee_code}
              </span>
            )}
          </div>
        ),
      }),
      tableTextColumn({
        accessorKey: "trade",
        header: "Trade",
        cell: ({ row }) => row.original.trade || row.original.employee_role || "Crew",
      }),
      tableTokenColumn({
        accessorKey: "start_date",
        header: "Dates",
        cell: ({ row }) => (
          <span>
            <DateText value={row.original.start_date} />
            {" – "}
            {row.original.end_date ? (
              <DateText value={row.original.end_date} />
            ) : (
              "Open"
            )}
          </span>
        ),
      }),
      tableTokenColumn({
        id: "compliance",
        header: "Compliance alerts",
        cell: ({ row }) => {
          const warnings = row.original.expiry_warnings;
          if (!warnings.length) {
            return <Badge tone="success">Clear</Badge>;
          }
          return (
            <div className="flex flex-wrap gap-1.5">
              {warnings.map((w) => (
                <Badge
                  key={w.document_id}
                  tone={w.is_expired ? "danger" : "warning"}
                >
                  {w.document_type}:{" "}
                  {w.is_expired
                    ? `Expired${w.days_remaining != null ? ` (${Math.abs(w.days_remaining)}d ago)` : ""}`
                    : `Expires in ${w.days_remaining ?? 0}d`}
                </Badge>
              ))}
            </div>
          );
        },
      }),
      tableTokenColumn({
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge domain="milestone" value={row.original.status === "ACTIVE" ? "Approved" : "Pending"} />,
      }),
      ...(editable
        ? [
            tableTokenColumn<ProjectAssignment>(
              {
                id: "actions",
                header: "Actions",
                enableSorting: false,
                cell: ({ row }) => (
                  <RowActions
                    subject={row.original.employee_name}
                    primary={{
                      label: "Edit",
                      onSelect: () => setEditing(row.original),
                    }}
                    items={[
                      {
                        label: "Remove from crew",
                        icon: <Trash2 />,
                        destructive: true,
                        onSelect: () => setRemoving(row.original),
                      },
                    ]}
                  />
                ),
              },
              "actions",
            ),
          ]
        : []),
    ],
    [editable],
  );

  if (assignments.isPending) {
    return <LoadingState label="Loading crew assignments" />;
  }
  if (assignments.isError) {
    return (
      <ErrorState
        description={safeMessage(assignments.error)}
        onRetry={() => void assignments.refetch()}
      />
    );
  }

  return (
    <div className="grid gap-4">
      {(warningSummary.expired > 0 || warningSummary.expiring > 0) && (
        <InlineAlert tone={warningSummary.expired > 0 ? "error" : "warning"}>
          Worker compliance alert: {warningSummary.expired} assigned worker(s)
          have expired ID/visa/insurance/site pass documents and{" "}
          {warningSummary.expiring} have documents expiring within 30 days.
        </InlineAlert>
      )}
      <RelatedList
        title="Assigned crew"
        count={rows.length}
        flush
        onNew={editable ? () => setEditing("new") : undefined}
        newLabel="Assign worker"
      >
        <DataTable<ProjectAssignment>
          mode="client"
          variant="embedded"
          pageSize={10}
          label="Assigned crew"
          itemLabel={["assignment", "assignments"]}
          data={rows}
          columns={columns}
          getRowId={(r) => String(r.id)}
          emptyTitle="No workers assigned yet"
          emptyDescription="Assign crew members with trade and date range to link site timesheets and track document expiry alerts."
          emptyAction={
            editable ? (
              <Button size="sm" onClick={() => setEditing("new")}>
                Assign first worker
              </Button>
            ) : undefined
          }
        />
      </RelatedList>

      {editing && (
        <AssignmentDialog
          projectId={projectId}
          current={editing === "new" ? undefined : editing}
          employees={employees.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}

      {removing && (
        <ConfirmDialog
          open
          title="Remove worker assignment"
          description={`Remove ${removing.employee_name} from this project's crew list? Existing timesheets are kept.`}
          confirmLabel="Remove assignment"
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          onConfirm={async () => {
            await action.run(
              () =>
                projectsApi.removeAssignment(
                  store.api,
                  context,
                  projectId,
                  removing.id,
                ),
              ["project-assignments"],
              "Assignment removed.",
            );
            setRemoving(null);
          }}
        />
      )}
    </div>
  );
}

function AssignmentDialog({
  projectId,
  current,
  employees,
  onClose,
}: {
  projectId: number;
  current?: ProjectAssignment;
  employees: { id: number; name: string; role?: string; status?: string }[];
  onClose: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const activeWorkers = employees.filter((e) => e.status !== "Archived");
  const [employeeId, setEmployeeId] = useState<string>(
    String(current?.employee_id ?? activeWorkers[0]?.id ?? ""),
  );
  const [trade, setTrade] = useState(
    current?.trade ??
      activeWorkers.find((e) => e.id === Number(employeeId))?.role ??
      "",
  );
  const [startDate, setStartDate] = useState(
    current?.start_date?.slice(0, 10) ?? calendarToday(),
  );
  const [endDate, setEndDate] = useState(current?.end_date?.slice(0, 10) ?? "");
  const [status, setStatus] = useState<"ACTIVE" | "PAUSED" | "COMPLETED">(
    (current?.status as "ACTIVE" | "PAUSED" | "COMPLETED") ?? "ACTIVE",
  );
  const [notes, setNotes] = useState(current?.notes ?? "");
  const [localError, setLocalError] = useState("");

  return (
    <FormDialog
      open
      title={current ? "Edit crew assignment" : "Assign worker to project"}
      description="Track trade, date range, and compliance document alerts."
      pending={action.pending}
      error={localError || action.error}
      submitLabel={current ? "Save assignment" : "Assign worker"}
      onOpenChange={(open) => {
        if (!open && !action.pending) onClose();
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        setLocalError("");
        const eid = Number(employeeId);
        if (!eid) {
          setLocalError("Select a worker.");
          return;
        }
        const ok = await action.run(
          () =>
            projectsApi.saveAssignment(
              store.api,
              context,
              projectId,
              {
                employee_id: eid,
                trade: trade.trim(),
                start_date: startDate,
                end_date: endDate.trim() ? endDate.trim() : null,
                status,
                notes: notes.trim(),
              },
              current?.id,
            ),
          ["project-assignments"],
          current ? "Assignment updated." : "Worker assigned.",
        );
        if (ok) onClose();
      }}
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormField label="Worker" required>
          <Select
            value={employeeId}
            disabled={Boolean(current) || action.pending}
            onChange={(e) => {
              const id = e.target.value;
              setEmployeeId(id);
              if (!trade.trim()) {
                const picked = activeWorkers.find((w) => String(w.id) === id);
                if (picked?.role) setTrade(picked.role);
              }
            }}
          >
            <option value="">Select worker…</option>
            {activeWorkers.map((w) => (
              <option key={w.id} value={String(w.id)}>
                {w.name}
                {w.role ? ` (${w.role})` : ""}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Trade" required>
          <Input
            value={trade}
            disabled={action.pending}
            placeholder="e.g. Electrician, Mason"
            onChange={(e) => setTrade(e.target.value)}
          />
        </FormField>
        <FormField label="Start date" required>
          <Input
            type="date"
            value={startDate}
            disabled={action.pending}
            onChange={(e) => setStartDate(e.target.value)}
          />
        </FormField>
        <FormField label="End date">
          <Input
            type="date"
            value={endDate}
            disabled={action.pending}
            onChange={(e) => setEndDate(e.target.value)}
          />
        </FormField>
        <FormField label="Status">
          <Select
            value={status}
            disabled={action.pending}
            onChange={(e) =>
              setStatus(e.target.value as "ACTIVE" | "PAUSED" | "COMPLETED")
            }
          >
            <option value="ACTIVE">Active</option>
            <option value="PAUSED">Paused</option>
            <option value="COMPLETED">Completed</option>
          </Select>
        </FormField>
        <FormField label="Notes">
          <Input
            value={notes}
            disabled={action.pending}
            onChange={(e) => setNotes(e.target.value)}
          />
        </FormField>
      </div>
    </FormDialog>
  );
}
