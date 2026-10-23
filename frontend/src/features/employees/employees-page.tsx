import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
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
  RotateCcw,
  Building2,
} from "lucide-react";
import {
  Button,
  buttonVariants,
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
import { cn } from "../../design-system/utils";
import { ListPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import {
  workforceObligation,
  employeeDisplayName,
  employeeCurrency,
  employeeInitials,
  piiHidden,
  type Employee,
} from "./model";
import { useEmployees } from "./hooks";
import { EmployeeDialog, QuickAddEmployeeDialog } from "./employee-dialog";
import { EmployeeActions, EmployeeOverview } from "./employee-page";

export function WorkerAvatar({
  name,
  status,
  size = "md",
}: {
  name: string;
  status: string;
  size?: "sm" | "md" | "lg";
}) {
  const initials = employeeInitials(name);
  const statusColor =
    status === "Active"
      ? "bg-emerald-500"
      : status === "On leave" || status === "Notice Period"
        ? "bg-amber-500"
        : "bg-slate-400";

  const sizeClasses =
    size === "lg"
      ? "w-14 h-14 text-base"
      : size === "md"
        ? "w-10 h-10 text-xs"
        : "w-8 h-8 text-[11px]";

  const dotClasses =
    size === "lg"
      ? "w-3.5 h-3.5 ring-2"
      : size === "md"
        ? "w-2.5 h-2.5 ring-2"
        : "w-2 h-2 ring-1";

  return (
    <div className="relative inline-flex shrink-0">
      <div
        className={cn(
          "rounded-full font-bold uppercase flex items-center justify-center bg-surface-subtle text-text-primary border border-border/80 shadow-xs select-none",
          sizeClasses,
        )}
      >
        {initials}
      </div>
      <span
        className={cn(
          "absolute bottom-0 right-0 rounded-full ring-surface",
          statusColor,
          dotClasses,
        )}
        title={status}
      />
    </div>
  );
}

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
  const [view, setView] = useState<"table" | "directory">("table");

  const all = query.data ?? [];
  const obligation = workforceObligation(all, organization.currency);

  const activeCount = all.filter((r) => r.status === "Active").length;
  const onLeaveCount = all.filter((r) => r.status === "On leave").length;
  const noticeCount = all.filter((r) => r.status === "Notice Period").length;

  const directStaff = all.filter((r) => r.worker_type === "employee");
  const activeDirectCount = directStaff.filter((r) => r.status === "Active").length;

  const contractorStaff = all.filter((r) => r.worker_type !== "employee");
  const activeContractorCount = contractorStaff.filter((r) => r.status === "Active").length;

  const hasActiveFilters = Boolean(search || department || status || worker);

  const rows = all.filter(
    (r) =>
      (!search ||
        [r.name, r.role, r.department, r.email, r.employee_code].some((s) =>
          s.toLowerCase().includes(search.toLowerCase()),
        )) &&
      (!department || r.department === department) &&
      (!status || r.status === status) &&
      (!worker ||
        (worker === "employee"
          ? r.worker_type === "employee"
          : r.worker_type !== "employee")),
  );

  const resetFilters = () => {
    setSearch("");
    setDepartment("");
    setStatus("");
    setWorker("");
  };

  const columns: ColumnDef<Employee>[] = [
    {
      id: "name",
      accessorFn: employeeDisplayName,
      header: "Worker",
      cell: ({ row }) => {
        const emp = row.original;
        const displayName = employeeDisplayName(emp);
        return (
          <div className="flex items-center gap-3 min-w-[220px]">
            <WorkerAvatar name={displayName} status={emp.status} size="md" />
            <div className="min-w-0 flex flex-col">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Link
                  to={`/org/${context.orgId}/employees/${emp.id}`}
                  className="font-semibold text-text-primary hover:underline truncate text-sm"
                >
                  {displayName}
                </Link>
                {emp.employee_code && (
                  <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle border border-border text-text-secondary font-medium">
                    {emp.employee_code}
                  </span>
                )}
                {emp.worker_type !== "employee" && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 uppercase tracking-wide">
                    {emp.worker_type === "subcontractor" ? "SUB" : "CONTRACTOR"}
                  </span>
                )}
              </div>
              {emp.email && (
                <span className="text-xs text-text-secondary truncate mt-0.5">
                  {emp.email}
                </span>
              )}
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: "role",
      header: "Role & Department",
      cell: ({ row }) => {
        const emp = row.original;
        return (
          <div className="flex flex-col min-w-[140px]">
            <span className="font-medium text-text-primary text-sm">
              {emp.role || "Team Member"}
            </span>
            {emp.department && (
              <span className="text-xs text-text-secondary flex items-center gap-1 mt-0.5">
                <Building2 className="h-3 w-3 shrink-0 text-text-muted" />
                {emp.department}
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "contact",
      header: "Contact",
      cell: ({ row }) => {
        const emp = row.original;
        return (
          <div className="flex flex-col text-xs text-text-secondary gap-1">
            {emp.phone ? (
              <a
                href={`tel:${emp.phone}`}
                className="hover:text-text-primary inline-flex items-center gap-1.5 truncate"
              >
                <Phone className="h-3 w-3 shrink-0 text-text-muted" />
                <span>{emp.phone}</span>
              </a>
            ) : (
              <span className="text-text-muted">—</span>
            )}
            {emp.work_location && (
              <span className="text-[11px] text-text-muted truncate">
                {emp.work_location}
              </span>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "joining_date",
      header: "Joined",
      cell: ({ row }) => (
        <span className="tabular-nums text-xs text-text-secondary">
          <DateText value={row.original.joining_date} />
        </span>
      ),
    },
    {
      id: "salary",
      header: "Salary / Rate",
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        const cur = employeeCurrency(r, organization.currency);
        if (piiHidden(r)) {
          return (
            <span className="text-xs text-text-muted italic">Hidden (PII)</span>
          );
        }
        if (r.salary != null && r.salary > 0) {
          const type = r.active_compensation?.pay_type.toLowerCase();
          const period =
            type === "annual_salary"
              ? "/yr"
              : type === "hourly"
                ? "/hr"
                : type === "daily"
                  ? "/day"
                  : "/mo";
          return (
            <div className="flex flex-col items-end">
              <span className="font-semibold tabular-nums text-sm text-text-primary">
                <MoneyText
                  minor={toMinor(r.salary, exponentForCurrency(cur))}
                  currency={cur}
                />
              </span>
              <span className="text-[10.5px] text-text-secondary">{period}</span>
            </div>
          );
        }
        return <span className="text-xs text-text-muted">Not configured</span>;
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
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs gap-1 text-text-secondary hover:text-text-primary"
            onClick={() => setOverview(row.original)}
            aria-label={`Quick overview for ${employeeDisplayName(row.original)}`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Overview</span>
          </Button>
          <EmployeeActions employee={row.original} compact />
        </div>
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
      description="Manage workforce records, roles, compensation, and compliance records."
      actions={
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            to={`/org/${context.orgId}/payroll`}
            className={cn(buttonVariants({ variant: "secondary" }), "gap-2")}
          >
            <Banknote className="h-4 w-4" />
            Payroll & Payslips
          </Link>

          {/* Table / Directory View Toggle */}
          <div className="inline-flex items-center rounded-lg border border-border bg-surface-subtle p-0.5 shadow-xs">
            <button
              type="button"
              onClick={() => setView("table")}
              className={cn(
                "px-2.5 py-1 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5",
                view === "table"
                  ? "bg-surface text-text-primary shadow-xs font-semibold"
                  : "text-text-secondary hover:text-text-primary",
              )}
              title="Table view"
              aria-label="Table view"
            >
              <TableIcon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Table</span>
            </button>
            <button
              type="button"
              onClick={() => setView("directory")}
              className={cn(
                "px-2.5 py-1 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5",
                view === "directory"
                  ? "bg-surface text-text-primary shadow-xs font-semibold"
                  : "text-text-secondary hover:text-text-primary",
              )}
              title="Directory cards view"
              aria-label="Directory cards view"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Cards</span>
            </button>
          </div>

          {role !== "viewer" && (
            <Button onClick={() => setAdding("quick")} className="gap-2">
              <Plus className="h-4 w-4" />
              Add employee
            </Button>
          )}
        </div>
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
          onResetFilters={resetFilters}
          filters={
            <>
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
                  {[
                    ...new Set(all.map((r) => r.department).filter(Boolean)),
                  ].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </Select>
              </label>
              <label>
                Status
                <Select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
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
            </>
          }
        />
      )}

      {view === "directory" && !query.isPending && !query.isError && (
        <div className="space-y-4">
          <FilterBar onReset={resetFilters}>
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
                {[
                  ...new Set(all.map((r) => r.department).filter(Boolean)),
                ].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </label>
            <label>
              Status
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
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
            <label htmlFor="workforce-worker-type-dir">
              Worker type
              <Select
                id="workforce-worker-type-dir"
                value={worker}
                onChange={(e) => setWorker(e.target.value)}
              >
                <option value="">All workers</option>
                <option value="employee">Direct staff</option>
                <option value="contractor">Contractors</option>
              </Select>
            </label>
            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={resetFilters}
                className="gap-1.5 text-xs text-text-secondary hover:text-text-primary"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset filters
              </Button>
            )}
          </FilterBar>

          {rows.length === 0 ? (
            <EmptyState
              title="No matching employees"
              description="Try adjusting your workforce search filters."
              filtered={hasActiveFilters}
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {rows.map((r) => {
                const displayName = employeeDisplayName(r);
                const cur = employeeCurrency(r, organization.currency);
                return (
                  <div
                    key={r.id}
                    className="rounded-xl border border-border bg-surface p-4 flex flex-col justify-between hover:border-border-hover transition-all duration-150 shadow-xs group"
                  >
                    <div>
                      {/* Card Header: Avatar + Status + Action Menu */}
                      <div className="flex items-start justify-between gap-2">
                        <WorkerAvatar
                          name={displayName}
                          status={r.status}
                          size="lg"
                        />
                        <div className="flex items-center gap-1.5">
                          <StatusBadge domain="employee" value={r.status} />
                          <EmployeeActions employee={r} compact />
                        </div>
                      </div>

                      {/* Name & Worker Badges */}
                      <div className="mt-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Link
                            to={`/org/${context.orgId}/employees/${r.id}`}
                            className="font-semibold text-text-primary hover:underline text-base truncate block"
                          >
                            {displayName}
                          </Link>
                          {r.employee_code && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle border border-border text-text-secondary font-medium">
                              {r.employee_code}
                            </span>
                          )}
                          {r.worker_type !== "employee" && (
                            <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 uppercase tracking-wide">
                              {r.worker_type === "subcontractor" ? "SUB" : "CONTRACTOR"}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-medium text-text-secondary mt-0.5 truncate">
                          {r.role || "Team Member"}
                        </p>
                        {r.department && (
                          <p className="text-xs text-text-muted flex items-center gap-1 mt-1 truncate">
                            <Building2 className="h-3 w-3 shrink-0" />
                            {r.department}
                          </p>
                        )}
                      </div>

                      {/* Contact Details */}
                      <div className="mt-3.5 pt-3 border-t border-border/60 space-y-1.5 text-xs text-text-secondary">
                        {r.email && (
                          <a
                            href={`mailto:${r.email}`}
                            className="flex items-center gap-2 hover:text-text-primary truncate"
                          >
                            <Mail className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                            <span className="truncate">{r.email}</span>
                          </a>
                        )}
                        {r.phone && (
                          <a
                            href={`tel:${r.phone}`}
                            className="flex items-center gap-2 hover:text-text-primary truncate"
                          >
                            <Phone className="h-3.5 w-3.5 shrink-0 text-text-muted" />
                            <span>{r.phone}</span>
                          </a>
                        )}
                        {r.joining_date && (
                          <div className="flex items-center gap-2 text-text-muted">
                            <Calendar className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Joined <DateText value={r.joining_date} />
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Financial Snippet */}
                      <div className="mt-3 pt-2.5 border-t border-border/40 flex items-center justify-between text-xs">
                        <span className="text-text-muted">Compensation:</span>
                        {piiHidden(r) ? (
                          <span className="text-text-muted italic">Hidden</span>
                        ) : r.salary != null && r.salary > 0 ? (
                          <span className="font-semibold tabular-nums text-text-primary">
                            <MoneyText
                              minor={toMinor(r.salary, exponentForCurrency(cur))}
                              currency={cur}
                            />
                          </span>
                        ) : (
                          <span className="text-text-muted">Not set</span>
                        )}
                      </div>
                    </div>

                    {/* Card Footer CTAs */}
                    <div className="mt-4 pt-3 border-t border-border/60 flex items-center justify-between gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2.5 text-xs gap-1 text-text-secondary hover:text-text-primary"
                        onClick={() => setOverview(r)}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Overview
                      </Button>
                      <Link
                        to={`/org/${context.orgId}/employees/${r.id}`}
                        className={cn(
                          buttonVariants({ variant: "secondary", size: "sm" }),
                          "h-8 px-3 text-xs gap-1.5 font-medium",
                        )}
                      >
                        View profile
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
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
          description={employeeDisplayName(overview)}
          onOpenChange={(open) => {
            if (!open) setOverview(undefined);
          }}
        >
          <div className="space-y-4">
            <EmployeeOverview key={overview.id} employee={overview} />
            <div className="flex justify-end pt-2 border-t border-border">
              <Link
                to={`/org/${context.orgId}/employees/${overview.id}`}
                onClick={() => setOverview(undefined)}
                className={cn(buttonVariants({ variant: "primary" }), "gap-2")}
              >
                Open full profile
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </Dialog>
      )}
    </ListPage>
  );
}
