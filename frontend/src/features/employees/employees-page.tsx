import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { financeApi } from "../../api/employee-finance";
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
} from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  DateText,
  EmptyState,
  ErrorState,
  FilterBar,
  FilterChips,
  FilterField,
  ListHeader,
  ListingPanel,
  MoneyText,
  RowActions,
  SearchBar,
  Select,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  readTableState,
  statusLabel,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useRegisterListingSearch,
  writeTableState,
  type DataTableState,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { ListPage } from "../../layouts";
import { ModuleReportPage } from "../../layouts/module-report";
import { useWorkspace } from "../../app/workspace-context";
import { moduleVisible } from "../../app/module-registry";
import { canEditNonRetail } from "../../auth/permissions";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import { localCalendarDate } from "../../domain/dates";
import {
  workforceObligation,
  employeeDisplayName,
  employeeCurrency,
  piiHidden,
  workerTypeLabels,
  type Employee,
} from "./model";
import { useEmployees } from "./hooks";
import { useMonthlyTimesheets } from "../timesheets/public";
import { EmployeeDialog, QuickAddEmployeeDialog } from "./employee-dialog";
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
type WorkerFilter = "employee" | "contractor";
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
        : row.employment_type?.toUpperCase() === "HOURLY"
          ? "/hr"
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
  const comp = row.active_compensation;
  const exp = exponentForCurrency(cur);
  const minor =
    comp?.rate_minor != null && comp.rate_minor > 0
      ? comp.rate_minor
      : row.salary != null && row.salary > 0
        ? toMinor(row.salary, exp)
        : 0;
  if (minor > 0)
    return (
      <div className="inline-flex items-baseline justify-end gap-1">
        <CurrencyAmount minor={minor} currency={cur} />
        <span className="text-secondary text-xs whitespace-nowrap">
          {payPeriod(row)}
        </span>
      </div>
    );
  return <span className="text-muted">Not configured</span>;
}

export default function EmployeesPage() {
  const { context, organization, role, modules } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const report = params.get("section") === "report";
  const { store } = useAuth();
  const currentMonth = localCalendarDate(
    new Date(),
    organization.timezone,
  ).slice(0, 7);
  const [year, month] = currentMonth.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  const [attentionOpen, setAttentionOpen] = useState(false);
  const submittedTime = useMonthlyTimesheets(
    {
      status: "SUBMITTED",
      start_date: `${currentMonth}-01`,
      end_date: `${currentMonth}-${lastDay}`,
    },
    !report &&
      canManage(role) &&
      attentionOpen &&
      moduleVisible("timesheets", modules, role),
  );
  const claims = useQuery({
    queryKey: queryKey(context, "employee-finance", "all-reimbursements"),
    queryFn: ({ signal }) =>
      financeApi.list(store.api, context, "reimbursements", undefined, signal),
    enabled: !report && canManage(role) && attentionOpen,
    retry: false,
  });
  const query = useEmployees();
  const navigate = useNavigate();
  const [adding, setAdding] = useState<"quick" | "full" | null>(null);
  const actions = useEmployeeActions();

  // react-router's setSearchParams is not queued like setState; one tick can change several
  // params (DataTable resets filters then the search), so compose on the latest pending value.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const commit = (
    mutate: (next: URLSearchParams) => URLSearchParams | void,
  ) => {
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
  const pendingClaims = (claims.data ?? []).filter(
    (claim) => claim.status === "SUBMITTED" || claim.status === "APPROVED",
  );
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

  const renderViewToggle = (trailing: boolean) => (
    <ButtonGroup label="Employee view" className={trailing ? "ms-auto" : undefined}>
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
  );

  const workerPath = (row: Employee) =>
    `/org/${context.orgId}/employees/${row.id}`;

  const columns: ColumnDef<Employee>[] = [
    tableTextColumn({
      id: "name",
      enableHiding: false,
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
                <WorkerBadge worker={emp.worker_type} />
              </span>
              {emp.employee_code && (
                <span className="worker-identity-code">
                  {emp.employee_code}
                </span>
              )}
            </div>
          </div>
        );
      },
    }),
    tableTextColumn({
      accessorKey: "role",
      header: "Role",
      cell: ({ row }) => row.original.role || "Team Member",
    }),
    tableTextColumn({
      accessorKey: "department",
      header: "Department",
      cell: ({ row }) =>
        row.original.department || <span className="text-muted">—</span>,
    }),
    tableTextColumn({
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
    }),
    tableTokenColumn({
      // Hidden: keeps the worker code searchable through the table's search box.
      id: "code",
      accessorFn: (r) => r.employee_code,
      header: "Worker code",
    }),
    tableTokenColumn({
      accessorKey: "joining_date",
      header: "Joined",
      cell: ({ row }) => <DateText value={row.original.joining_date} />,
    }),
    tableAmountColumn({
      id: "salary",
      header: "Salary / Rate",
      cell: ({ row }) => (
        <SalaryCell row={row.original} fallback={organization.currency} />
      ),
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="employee" value={row.original.status} />
      ),
    }),
    tableTokenColumn(
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => (
          <RowActions
            subject={employeeDisplayName(row.original)}
            items={actions.rowItems(row.original)}
          />
        ),
      },
      "actions-inline",
    ),
  ];

  const save = (row: Employee) => {
    setAdding(null);
    navigate(`/org/${context.orgId}/employees/${row.id}`);
  };
  const canAdd = canEditNonRetail(role);
  const addButton = canAdd ? (
    <Button onClick={() => setAdding("quick")}>
      <Plus aria-hidden="true" />
      Add employee
    </Button>
  ) : undefined;
  const showTable = view === "table" || query.isPending || query.isError;
  const headerCardSearchConnected = useRegisterListingSearch(
    {
      label: "Search employees",
      value: search,
      onChange: setSearch,
    },
    !showTable,
  );
  if (report) {
    const obligation = workforceObligation(all, organization.currency);
    const activeCount = all.filter((r) => r.status === "Active").length;
    const onLeaveCount = all.filter((r) => r.status === "On leave").length;
    const noticeCount = all.filter((r) => r.status === "Notice Period").length;
    const directStaff = all.filter((r) => r.worker_type === "employee");
    const activeDirectCount = directStaff.filter((r) => r.status === "Active").length;
    const contractorStaff = all.filter((r) => r.worker_type !== "employee");
    const activeContractorCount = contractorStaff.filter((r) => r.status === "Active").length;
    return (
      <ModuleReportPage title="Workforce report">
        <p className="text-secondary">All workers in the directory, regardless of list filters. Fixed pay is grouped by currency.</p>
        {query.isError ? (
          <ErrorState description={safeMessage(query.error)} onRetry={() => void query.refetch()} />
        ) : (
          <SummaryStrip>
            <SummaryTile
              label="Total workforce"
              pending={query.isPending}
              icon={Users}
              tone="info"
              value={all.length}
              scope={`${activeCount} active · ${onLeaveCount} on leave · ${noticeCount} notice`}
            />
            <SummaryTile
              label="Direct staff"
              pending={query.isPending}
              icon={Briefcase}
              tone="success"
              value={directStaff.length}
              scope={`${activeDirectCount} active full-time/part-time`}
            />
            <SummaryTile
              label="Contractors & Subs"
              pending={query.isPending}
              icon={UserCheck}
              tone="neutral"
              value={contractorStaff.length}
              scope={`${activeContractorCount} active external contractors`}
            />
            <SummaryTile
              label="Monthly base obligation"
              pending={query.isPending}
              icon={Banknote}
              tone="warning"
              value={
                obligation.amounts.length ? (
                  obligation.amounts.map((a) => (
                    <div key={a.currency}>
                      <MoneyText minor={a.minor} currency={a.currency} />
                    </div>
                  ))
                ) : (
                  <span className="summary-tile-empty">No visible fixed pay</span>
                )
              }
              scope={`${obligation.variable} variable/hourly · ${obligation.hidden} hidden PII`}
            />
          </SummaryStrip>
        )}
      </ModuleReportPage>
    );
  }
  const filterChips = [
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
            label: `Worker type: ${
              worker === "employee" ? "Direct staff" : "Contractors"
            }`,
            onRemove: () => setFilter("worker", ""),
          },
        ]
      : []),
  ];
  const sharedFiltersPanel = (
    <ListingPanel title="Filters">
      {(close) => (
        <div className="listing-filter-editor">
          <div className="listing-filter-fields">{filterControls}</div>
          <div className="listing-filter-footer">
            <Button variant="secondary" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </ListingPanel>
  );
  return (
    <ListPage
      operational
      className="employee-directory"
      title="Employees"
      description="Manage workforce records, roles, compensation, and compliance records."
      filters={
        <ListHeader
          icon={<Users />}
          objectLabel="Employees"
          title="Workforce directory"
          primaryAction={addButton}
          actions={
            <>
              {moduleVisible("payroll", modules, role) && (
                <Link
                  to={`/org/${context.orgId}/payroll`}
                  className={cn(buttonVariants({ variant: "secondary" }))}
                >
                  <Banknote aria-hidden="true" />
                  Payroll & Payslips
                </Link>
              )}
            </>
          }
        />
      }
    >
      {canManage(role) && (
        <details
          aria-label="Employee items needing attention"
          className="employee-attention"
          open={attentionOpen}
          onToggle={(event) => setAttentionOpen(event.currentTarget.open)}
        >
          <summary>
            Needs attention
            {claims.isSuccess &&
              pendingClaims.length > 0 &&
              ` · ${pendingClaims.length} reimbursements`}
            {all.some((employee) => employee.expiring_docs_count > 0) &&
              ` · Expiring documents`}
          </summary>
          {claims.isPending ? (
            <p>Loading reimbursements…</p>
          ) : claims.isError ? (
            <p>
              Could not load reimbursements.{" "}
              <Button variant="ghost" onClick={() => void claims.refetch()}>
                Retry
              </Button>
            </p>
          ) : (
            <ul>
              {pendingClaims.map((claim) => (
                <li key={claim.id}>
                  <Link
                    to={`/org/${context.orgId}/employees/${claim.employee_id}?tab=finance&section=reimbursements`}
                  >
                    {all.find((employee) => employee.id === claim.employee_id)
                      ?.name || `Employee #${claim.employee_id}`}{" "}
                    ·{" "}
                    {"claim_number" in claim
                      ? claim.claim_number
                      : `Claim #${claim.id}`}{" "}
                    ·{" "}
                    {claim.status === "SUBMITTED"
                      ? "Awaiting approval"
                      : "Approved, awaiting payment"}
                  </Link>
                </li>
              ))}
              {claims.isSuccess && pendingClaims.length === 0 && (
                <li>No reimbursements need attention.</li>
              )}
            </ul>
          )}
          {all
            .filter((employee) => employee.expiring_docs_count > 0)
            .map((employee) => (
              <p key={employee.id}>
                <Link
                  to={`/org/${context.orgId}/employees/${employee.id}?tab=documents`}
                >
                  {employeeDisplayName(employee)} ·{" "}
                  {employee.expiring_docs_count} expiring documents
                </Link>
              </p>
            ))}
          {moduleVisible("timesheets", modules, role) && (
            <p>
              {submittedTime.isError ? (
                <>
                  Could not load submitted hours.{" "}
                  <Button
                    variant="ghost"
                    onClick={() => void submittedTime.refetch()}
                  >
                    Retry
                  </Button>
                </>
              ) : (
                <Link to={`/org/${context.orgId}/timesheets?view=monthly&month=${currentMonth}`}>
                  {submittedTime.isPending
                    ? "Loading submitted hours…"
                    : `${submittedTime.data.length} submitted time entries to review this month`}
                </Link>
              )}
            </p>
          )}
        </details>
      )}
      {showTable && (
        <DataTable
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "employees.list" }}
          mode="client"
          label="Employees"
          data={baseRows}
          columns={columns}
          getRowId={(r) => String(r.id)}
          state={tableState}
          onStateChange={changeTable}
          defaultColumnVisibility={{ code: false, contact: false, department: false }}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
          isFiltered={filtered}
          onResetFilters={resetFilters}
          filterChips={filterChips}
          emptyTitle="No employees yet"
          emptyDescription="Add your first employee to track roles, pay and compliance documents."
          emptyAction={addButton}
          resultCount
          itemLabel={["worker", "workers"]}
          filters={
            <>
              {sharedFiltersPanel}
              {renderViewToggle(false)}
            </>
          }
        />
      )}

      {!showTable && (
        <div className="space-y-4">
          <FilterBar onReset={filtered || search ? clearAll : undefined}>
            {!headerCardSearchConnected && (
              <SearchBar
                label="Search employees"
                value={search}
                onValueChange={setSearch}
              />
            )}
            {sharedFiltersPanel}
            {renderViewToggle(true)}
            <span className="toolbar-count" aria-live="polite">
              {cardRows.length} {cardRows.length === 1 ? "worker" : "workers"}
            </span>
          </FilterBar>
          <FilterChips chips={filterChips} onClearAll={clearAll} />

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
                      <SalaryCell row={r} fallback={organization.currency} />
                    </div>
                    <div className="worker-card-footer">
                      <RowActions
                        subject={displayName}
                        primary={{
                          label: "View profile",
                          icon: <Eye />,
                          onSelect: () => navigate(workerPath(r)),
                        }}
                        items={actions.rowItems(r)}
                      />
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
    </ListPage>
  );
}
