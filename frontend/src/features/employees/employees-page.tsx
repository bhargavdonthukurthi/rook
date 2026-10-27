import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Plus,
  Users,
  Briefcase,
  UserCheck,
  Banknote,
  Table as TableIcon,
  LayoutGrid,
  Mail,
  Phone,
  Calendar,
  Eye,
  ArrowRight,
} from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  buttonVariants,
  DataTable,
  DateText,
  Dialog,
  EmptyState,
  FilterBar,
  FilterField,
  ListHeader,
  MoneyText,
  RowActions,
  SearchBar,
  Select,
  StatCard,
  StatusBadge,
  readTableState,
  statusLabel,
  writeTableState,
  type DataTableState,
  type FilterChip,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import {
  workforceObligation,
  employeeDisplayName,
  employeeCurrency,
  piiHidden,
  workerTypeLabels,
  type Employee,
} from "./model";
import { useEmployees } from "./hooks";
import { EmployeeDialog, QuickAddEmployeeDialog } from "./employee-dialog";
import { EmployeeOverview } from "./employee-page";
import { useEmployeeActions } from "./employee-actions";
import { WorkerAvatar } from "./worker-avatar";
import "./employees.css";

// Re-exported so existing imports of the avatar from this module keep working.
export { WorkerAvatar } from "./worker-avatar";

const STATUSES = [
  "Active",
  "On leave",
  "Notice Period",
  "Terminated",
  "Archived",
] as const;
const WORKER_FILTERS = {
  employee: "Direct staff",
  contractor: "Contractors",
} as const;
type WorkerFilter = keyof typeof WORKER_FILTERS;
const isWorkerFilter = (value: string | null): value is WorkerFilter =>
  value === "employee" || value === "contractor";

/** "Rs 1,200 /mo" style period suffix derived from the active agreement. */
function payPeriod(row: Employee) {
  const type = row.active_compensation?.pay_type.toLowerCase();
  return type === "annual_salary"
    ? "/yr"
    : type === "hourly"
      ? "/hr"
      : type === "daily"
        ? "/day"
        : "/mo";
}

function WorkerBadge({ worker }: { worker: Employee["worker_type"] }) {
  return worker === "employee" ? null : (
    <Badge tone="warning">{workerTypeLabels[worker]}</Badge>
  );
}

function SalaryCell({ row, fallback }: { row: Employee; fallback: string }) {
  const cur = employeeCurrency(row, fallback);
  if (piiHidden(row)) return <span className="text-muted">Hidden (PII)</span>;
  if (row.salary != null && row.salary > 0)
    return (
      <span>
        <MoneyText
          minor={toMinor(row.salary, exponentForCurrency(cur))}
          currency={cur}
        />{" "}
        <span className="text-secondary">{payPeriod(row)}</span>
      </span>
    );
  return <span className="text-muted">Not configured</span>;
}

export default function EmployeesPage() {
  const { context, organization, role } = useWorkspace();
  const query = useEmployees();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState<"quick" | "full" | null>(null);
  const [overview, setOverview] = useState<Employee>();
  const actions = useEmployeeActions();

  // react-router's setSearchParams is not queued like setState; one tick can change several
  // params (DataTable resets filters then the search), so compose on the latest pending value.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const commit = (mutate: (next: URLSearchParams) => URLSearchParams | void) => {
    const draft = new URLSearchParams(latest.current);
    const next = mutate(draft) ?? draft;
    latest.current = next;
    setParams(next, { replace: true });
  };

  const department = params.get("department") ?? "";
  const status = STATUSES.find((s) => s === params.get("status")) ?? "";
  const workerParam = params.get("worker");
  const worker: WorkerFilter | "" = isWorkerFilter(workerParam)
    ? workerParam
    : "";
  const view = params.get("view") === "cards" ? "cards" : "table";
  const tableState = readTableState(params);
  const search = tableState.globalFilter;

  const setFilter = (key: string, value: string) =>
    commit((next) => {
      if (value) next.set(key, value);
      else next.delete(key);
      next.set("table.page", "0");
    });
  const setView = (next: "table" | "cards") =>
    commit((draft) => {
      if (next === "cards") draft.set("view", "cards");
      else draft.delete("view");
    });
  const resetFilters = () =>
    commit((next) => {
      for (const key of ["department", "status", "worker"]) next.delete(key);
      next.set("table.page", "0");
    });
  const setSearch = (value: string) =>
    commit((next) => {
      next.set("table.q", value);
      next.set("table.page", "0");
    });
  const clearAll = () =>
    commit((next) => {
      for (const key of ["department", "status", "worker"]) next.delete(key);
      next.set("table.q", "");
      next.set("table.page", "0");
    });
  const changeTable = (state: DataTableState) =>
    commit((next) => writeTableState(next, state));

  const all = query.data ?? [];
  const obligation = workforceObligation(all, organization.currency);

  const activeCount = all.filter((r) => r.status === "Active").length;
  const onLeaveCount = all.filter((r) => r.status === "On leave").length;
  const noticeCount = all.filter((r) => r.status === "Notice Period").length;

  const directStaff = all.filter((r) => r.worker_type === "employee");
  const activeDirectCount = directStaff.filter(
    (r) => r.status === "Active",
  ).length;

  const contractorStaff = all.filter((r) => r.worker_type !== "employee");
  const activeContractorCount = contractorStaff.filter(
    (r) => r.status === "Active",
  ).length;

  const departments = [
    ...new Set(all.map((r) => r.department).filter(Boolean)),
  ].sort();
  const filtered = Boolean(department || status || worker);
  const baseRows = all.filter(
    (r) =>
      (!department || r.department === department) &&
      (!status || r.status === status) &&
      (!worker ||
        (worker === "employee"
          ? r.worker_type === "employee"
          : r.worker_type !== "employee")),
  );
  const needle = search.trim().toLowerCase();
  // Card view applies the same search the table's own box applies through TanStack.
  const cardRows = needle
    ? baseRows.filter((r) =>
        [r.name, r.role, r.department, r.email, r.employee_code].some((s) =>
          s.toLowerCase().includes(needle),
        ),
      )
    : baseRows;

  const chips: FilterChip[] = [
    ...(department
      ? [
          {
            id: "department",
            label: `Department: ${department}`,
            onRemove: () => setFilter("department", ""),
          },
        ]
      : []),
    ...(status
      ? [
          {
            id: "status",
            label: `Status: ${statusLabel("employee", status)}`,
            onRemove: () => setFilter("status", ""),
          },
        ]
      : []),
    ...(worker
      ? [
          {
            id: "worker",
            label: `Worker type: ${WORKER_FILTERS[worker]}`,
            onRemove: () => setFilter("worker", ""),
          },
        ]
      : []),
  ];

  // One filter set, rendered by both the table toolbar and the directory toolbar.
  const filterControls = (
    <>
      <FilterField label="Department">
        <Select
          value={department}
          onChange={(e) => setFilter("department", e.target.value)}
        >
          <option value="">All departments</option>
          {departments.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </FilterField>
      <FilterField label="Status">
        <Select
          value={status}
          onChange={(e) => setFilter("status", e.target.value)}
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusLabel("employee", s)}
            </option>
          ))}
        </Select>
      </FilterField>
      <FilterField label="Worker type">
        <Select
          value={worker}
          onChange={(e) => setFilter("worker", e.target.value)}
        >
          <option value="">All workers</option>
          <option value="employee">Direct staff</option>
          <option value="contractor">Contractors</option>
        </Select>
      </FilterField>
    </>
  );

  const workerPath = (row: Employee) =>
    `/org/${context.orgId}/employees/${row.id}`;

  const columns: ColumnDef<Employee>[] = [
    {
      id: "name",
      accessorFn: employeeDisplayName,
      header: "Worker",
      meta: { mobileLabel: "Worker" },
      cell: ({ row }) => {
        const emp = row.original;
        const displayName = employeeDisplayName(emp);
        return (
          <div className="worker-identity">
            <WorkerAvatar name={displayName} status={emp.status} size="md" />
            <div className="worker-identity-text">
              <span className="worker-identity-name">
                <Link to={workerPath(emp)}>{displayName}</Link>
                {emp.employee_code && (
                  <Badge tone="neutral">{emp.employee_code}</Badge>
                )}
                <WorkerBadge worker={emp.worker_type} />
              </span>
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: "role",
      header: "Role",
      cell: ({ row }) => row.original.role || "Team Member",
    },
    {
      accessorKey: "department",
      header: "Department",
      cell: ({ row }) =>
        row.original.department || <span className="text-muted">—</span>,
    },
    {
      id: "contact",
      accessorFn: (r) => r.email,
      header: "Contact",
      cell: ({ row }) => {
        const emp = row.original;
        if (!emp.email && !emp.phone && !emp.work_location)
          return <span className="text-muted">—</span>;
        return (
          <div className="worker-contact">
            {emp.email && (
              <span className="worker-contact-line">
                <Mail aria-hidden="true" />
                <a href={`mailto:${emp.email}`}>{emp.email}</a>
              </span>
            )}
            {emp.phone && (
              <span className="worker-contact-line">
                <Phone aria-hidden="true" />
                <a href={`tel:${emp.phone}`}>{emp.phone}</a>
              </span>
            )}
            {emp.work_location && (
              <span className="text-muted">{emp.work_location}</span>
            )}
          </div>
        );
      },
    },
    {
      // Hidden: keeps the worker code searchable through the table's search box.
      id: "code",
      accessorFn: (r) => r.employee_code,
      header: "Worker code",
    },
    {
      accessorKey: "joining_date",
      header: "Joined",
      cell: ({ row }) => <DateText value={row.original.joining_date} />,
    },
    {
      id: "salary",
      header: "Salary / Rate",
      meta: { align: "right" },
      cell: ({ row }) => (
        <SalaryCell row={row.original} fallback={organization.currency} />
      ),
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
      meta: { align: "right" },
      cell: ({ row }) => (
        <RowActions
          subject={employeeDisplayName(row.original)}
          primary={{
            label: "Overview",
            icon: <Eye />,
            onSelect: () => setOverview(row.original),
          }}
          items={actions.rowItems(row.original)}
        />
      ),
    },
  ];

  const save = (row: Employee) => {
    setAdding(null);
    navigate(`/org/${context.orgId}/employees/${row.id}`);
  };
  const canAdd = role !== "viewer";
  const addButton = canAdd ? (
    <Button onClick={() => setAdding("quick")}>
      <Plus aria-hidden="true" />
      Add employee
    </Button>
  ) : undefined;
  const showTable = view === "table" || query.isPending || query.isError;

  return (
    <ListPage
      title="Employees"
      description="Manage workforce records, roles, compensation, and compliance records."
      actions={
        <Link
          to={`/org/${context.orgId}/payroll`}
          className={cn(buttonVariants({ variant: "secondary" }))}
        >
          <Banknote aria-hidden="true" />
          Payroll & Payslips
        </Link>
      }
      metrics={
        <div className="metric-grid">
          <StatCard
            label="Total workforce"
            pending={query.isPending}
            icon={Users}
            tone="info"
            value={`${all.length} workers`}
            scope={`${activeCount} active · ${onLeaveCount} on leave · ${noticeCount} notice`}
          />
          <StatCard
            label="Direct staff"
            pending={query.isPending}
            icon={Briefcase}
            tone="success"
            value={`${directStaff.length} direct`}
            scope={`${activeDirectCount} active full-time/part-time`}
          />
          <StatCard
            label="Contractors & Subs"
            pending={query.isPending}
            icon={UserCheck}
            tone="neutral"
            value={`${contractorStaff.length} contractors`}
            scope={`${activeContractorCount} active external contractors`}
          />
          <StatCard
            label="Monthly base obligation"
            pending={query.isPending}
            icon={Banknote}
            tone="warning"
            value={
              obligation.amounts.length ? (
                <div className="flex flex-col gap-0.5">
                  {obligation.amounts.map((a) => (
                    <div key={a.currency}>
                      <MoneyText minor={a.minor} currency={a.currency} />
                    </div>
                  ))}
                </div>
              ) : (
                "No visible fixed pay"
              )
            }
            scope={`${obligation.variable} variable/hourly · ${obligation.hidden} hidden PII`}
          />
        </div>
      }
      filters={
        <ListHeader
          icon={<Users />}
          objectLabel="Employees"
          title="All workers"
          primaryAction={addButton}
          actions={
            <ButtonGroup label="Employee view">
              <Button
                variant="secondary"
                aria-pressed={view === "table"}
                aria-label="Table view"
                onClick={() => setView("table")}
              >
                <TableIcon aria-hidden="true" />
                Table
              </Button>
              <Button
                variant="secondary"
                aria-pressed={view === "cards"}
                aria-label="Cards view"
                onClick={() => setView("cards")}
              >
                <LayoutGrid aria-hidden="true" />
                Cards
              </Button>
            </ButtonGroup>
          }
          resultCount={
            showTable
              ? undefined
              : `${cardRows.length} ${cardRows.length === 1 ? "worker" : "workers"}${search ? ` · Search: “${search}”` : ""}`
          }
          chips={chips}
          onClearChips={resetFilters}
        />
      }
    >
      {showTable && (
        <DataTable
          mode="client"
          label="Employees"
          data={baseRows}
          columns={columns}
          getRowId={(r) => String(r.id)}
          state={tableState}
          onStateChange={changeTable}
          defaultColumnVisibility={{ code: false }}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
          isFiltered={filtered}
          onResetFilters={resetFilters}
          emptyTitle="No employees yet"
          emptyDescription="Add your first employee to track roles, pay and compliance documents."
          emptyAction={addButton}
          resultCount
          itemLabel={["worker", "workers"]}
          filters={filterControls}
        />
      )}

      {!showTable && (
        <div className="space-y-4">
          <FilterBar onReset={filtered || search ? clearAll : undefined}>
            <SearchBar
              label="Search employees"
              value={search}
              onValueChange={setSearch}
            />
            {filterControls}
          </FilterBar>

          {cardRows.length === 0 ? (
            filtered || search ? (
              <EmptyState
                variant="filtered"
                title="No matching employees"
                description="No workers match the current search and filters."
                onClear={clearAll}
              />
            ) : (
              <EmptyState
                title="No employees yet"
                description="Add your first employee to track roles, pay and compliance documents."
                action={addButton}
              />
            )
          ) : (
            <div className="worker-directory">
              {cardRows.map((r) => {
                const displayName = employeeDisplayName(r);
                const cur = employeeCurrency(r, organization.currency);
                return (
                  <article key={r.id} className="worker-card">
                    <div className="worker-card-top">
                      <WorkerAvatar
                        name={displayName}
                        status={r.status}
                        size="lg"
                      />
                      <StatusBadge domain="employee" value={r.status} />
                    </div>
                    <div className="worker-identity-text">
                      <span className="worker-identity-name">
                        <Link to={workerPath(r)}>{displayName}</Link>
                        {r.employee_code && (
                          <Badge tone="neutral">{r.employee_code}</Badge>
                        )}
                        <WorkerBadge worker={r.worker_type} />
                      </span>
                      <span className="worker-card-meta">
                        <span className="worker-card-role">
                          {r.role || "Team Member"}
                        </span>
                        {r.department && <span>{r.department}</span>}
                      </span>
                    </div>
                    <div className="worker-contact">
                      {r.email && (
                        <span className="worker-contact-line">
                          <Mail aria-hidden="true" />
                          <a href={`mailto:${r.email}`}>{r.email}</a>
                        </span>
                      )}
                      {r.phone && (
                        <span className="worker-contact-line">
                          <Phone aria-hidden="true" />
                          <a href={`tel:${r.phone}`}>{r.phone}</a>
                        </span>
                      )}
                      {r.joining_date && (
                        <span className="worker-contact-line">
                          <Calendar aria-hidden="true" />
                          Joined <DateText value={r.joining_date} />
                        </span>
                      )}
                    </div>
                    <div className="worker-card-pay">
                      <span className="text-muted">Compensation</span>
                      {piiHidden(r) ? (
                        <span className="text-muted">Hidden</span>
                      ) : r.salary != null && r.salary > 0 ? (
                        <MoneyText
                          minor={toMinor(r.salary, exponentForCurrency(cur))}
                          currency={cur}
                        />
                      ) : (
                        <span className="text-muted">Not set</span>
                      )}
                    </div>
                    <div className="worker-card-footer">
                      <RowActions
                        subject={displayName}
                        primary={{
                          label: "Overview",
                          icon: <Eye />,
                          onSelect: () => setOverview(r),
                        }}
                        items={actions.rowItems(r)}
                      />
                      <Link
                        to={workerPath(r)}
                        className={cn(
                          buttonVariants({ variant: "ghost", size: "sm" }),
                        )}
                      >
                        View profile
                        <ArrowRight aria-hidden="true" />
                        <span className="sr-only">for {displayName}</span>
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {actions.dialogs}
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
          size="lg"
          title="Quick overview"
          description={employeeDisplayName(overview)}
          onOpenChange={(open) => {
            if (!open) setOverview(undefined);
          }}
          footer={
            <Link
              to={`/org/${context.orgId}/employees/${overview.id}`}
              onClick={() => setOverview(undefined)}
              className={cn(buttonVariants({ variant: "primary" }))}
            >
              Open full profile
              <ArrowRight aria-hidden="true" />
            </Link>
          }
        >
          <EmployeeOverview key={overview.id} employee={overview} />
        </Dialog>
      )}
    </ListPage>
  );
}
