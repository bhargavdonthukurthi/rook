import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  FilterBar,
  Select,
  SearchBar,
  MoneyText,
  StatusBadge,
  DateText,
  Dialog,
  StatCard,
  EmptyState,
} from "../../design-system";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import {
  workforceObligation,
  employeeDisplayName,
  employeeCurrency,
  piiHidden,
  type Employee,
} from "./model";
import { useEmployees } from "./hooks";
import { EmployeeDialog, QuickAddEmployeeDialog } from "./employee-dialog";
import { EmployeeActions, EmployeeOverview } from "./employee-page";
export default function EmployeesPage() {
  const { context, organization, role } = useWorkspace();
  const query = useEmployees();
  const navigate = useNavigate();
  const [adding, setAdding] = useState<"quick" | "full" | null>(null);
  const [overview, setOverview] = useState<Employee>();
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [status, setStatus] = useState("");
  const [worker, setWorker] = useState("");
  const [view, setView] = useState("table");
  const all = query.data ?? [];
  const obligation = workforceObligation(all, organization.currency);
  const rows = all.filter(
    (r) =>
      (!search ||
        [r.name, r.role, r.department, r.email].some((s) =>
          s.toLowerCase().includes(search.toLowerCase()),
        )) &&
      (!department || r.department === department) &&
      (!status || r.status === status) &&
      (!worker ||
        (worker === "employee"
          ? r.worker_type === "employee"
          : r.worker_type !== "employee")),
  );
  const columns: ColumnDef<Employee>[] = [
    {
      id: "name",
      accessorFn: employeeDisplayName,
      header: "Worker",
      cell: ({ row }) => (
        <Link to={`/org/${context.orgId}/employees/${row.original.id}`}>
          {employeeDisplayName(row.original)}
        </Link>
      ),
    },
    { accessorKey: "role", header: "Role" },
    { accessorKey: "department", header: "Department" },
    { accessorKey: "email", header: "Email" },
    { accessorKey: "phone", header: "Phone" },
    {
      accessorKey: "joining_date",
      header: "Joined",
      cell: ({ row }) => <DateText value={row.original.joining_date} />,
    },
    {
      id: "salary",
      header: "Salary / rate",
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original,
          cur = employeeCurrency(r, organization.currency);
        return piiHidden(r) ? (
          "Hidden"
        ) : r.salary != null ? (
          <MoneyText
            minor={toMinor(r.salary, exponentForCurrency(cur))}
            currency={cur}
          />
        ) : (
          "Not configured"
        );
      },
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="employee" value={row.original.status} />
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      cell: ({ row }) => (
        <>
          <Button variant="ghost" onClick={() => setOverview(row.original)}>
            Quick overview
          </Button>
          <EmployeeActions employee={row.original} />
        </>
      ),
    },
  ];
  const save = (row: Employee) => {
    setAdding(null);
    navigate(`/org/${context.orgId}/employees/${row.id}`);
  };
  return (
    <ListPage
      title="Employees"
      description="Manage workforce, assignments and compliance."
      actions={
        role !== "viewer" && (
          <Button onClick={() => setAdding("quick")}>Add employee</Button>
        )
      }
      metrics={
        <div className="metric-grid">
          <div className="detail-panel">
            <h2>Total workforce</h2>
            <p>
              {all.length} workers ·{" "}
              {all.filter((r) => r.status === "Active").length} active
            </p>
          </div>
          <div className="detail-panel">
            <h2>Direct staff</h2>
            <p>{all.filter((r) => r.worker_type === "employee").length}</p>
          </div>
          <StatCard
            label="Monthly base obligation"
            pending={query.isPending}
            value={
              obligation.amounts.length ? (
                <>
                  {obligation.amounts.map((a) => (
                    <div key={a.currency}>
                      <MoneyText minor={a.minor} currency={a.currency} />
                    </div>
                  ))}
                </>
              ) : (
                "No visible fixed pay"
              )
            }
            scope={`${obligation.variable} variable worker(s) · ${obligation.hidden} hidden · annual pay shown as monthly equivalent`}
          />
          <div className="detail-panel">
            <h2>Contractors</h2>
            <p>{all.filter((r) => r.worker_type !== "employee").length}</p>
          </div>
        </div>
      }
      filters={
        <FilterBar
          onReset={() => {
            setSearch("");
            setDepartment("");
            setStatus("");
            setWorker("");
          }}
        >
          <SearchBar
            label="Search employees"
            value={search}
            onValueChange={setSearch}
          />
          <label>
            Department
            <Select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            >
              <option value="">All departments</option>
              {[...new Set(all.map((r) => r.department).filter(Boolean))].map(
                (s) => (
                  <option key={s}>{s}</option>
                ),
              )}
            </Select>
          </label>
          <label>
            Status
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {[
                "Active",
                "On leave",
                "Notice Period",
                "Terminated",
                "Archived",
              ].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          </label>
          <label htmlFor="workforce-worker-type">
            Worker type
            <Select
              id="workforce-worker-type"
              value={worker}
              onChange={(e) => setWorker(e.target.value)}
            >
              <option value="">All workers</option>
              <option value="employee">Direct staff</option>
              <option value="contractor">Contractors</option>
            </Select>
          </label>
          <Button
            variant="secondary"
            onClick={() => setView(view === "table" ? "directory" : "table")}
          >
            {view === "table" ? "Directory view" : "Table view"}
          </Button>
        </FilterBar>
      }
    >
      {(view === "table" || query.isPending || query.isError) && (
        <DataTable
          mode="client"
          label="Employees"
          data={rows}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />
      )}
      {view === "directory" && !query.isPending && !query.isError && (
        <div className="metric-grid">
          {rows.length === 0 && (
            <EmptyState
              title="No matching employees"
              description="Try changing the workforce filters."
              filtered
            />
          )}
          {rows.map((r) => (
            <div key={r.id} className="detail-panel">
              <h2>
                <Link to={`/org/${context.orgId}/employees/${r.id}`}>
                  {employeeDisplayName(r)}
                </Link>
              </h2>
              <p>
                {r.role} · {r.department}
              </p>
              <p>
                {r.email} · {r.phone}
              </p>
              <StatusBadge domain="employee" value={r.status} />
              <Button variant="ghost" onClick={() => setOverview(r)}>
                Quick overview
              </Button>
            </div>
          ))}
        </div>
      )}
      {adding === "quick" && (
        <QuickAddEmployeeDialog
          close={() => setAdding(null)}
          full={() => setAdding("full")}
          onSaved={save}
        />
      )}
      {adding === "full" && (
        <EmployeeDialog close={() => setAdding(null)} onSaved={save} />
      )}
      {overview && (
        <Dialog
          open
          title="Quick overview"
          description={overview.name}
          onOpenChange={(open) => {
            if (!open) setOverview(undefined);
          }}
        >
          <EmployeeOverview key={overview.id} employee={overview} />
          <Link
            to={`/org/${context.orgId}/employees/${overview.id}`}
            onClick={() => setOverview(undefined)}
          >
            Open full profile
          </Link>
        </Dialog>
      )}
    </ListPage>
  );
}
