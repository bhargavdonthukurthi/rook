import { useState } from "react";
import { Link as TimesheetLink, Link, useNavigate, useParams } from "react-router-dom";
import {
  MoreHorizontal,
  Mail,
  Phone,
  Calendar,
  Building2,
  MapPin,
  User,
  Briefcase,
  Clock,
  CreditCard,
  FileText,
  Wallet,
  Lock,
  Unlock,
  ArrowLeft,
  Pencil,
  AlertCircle,
  ExternalLink,
} from "lucide-react";
import {
  Button,
  buttonVariants,
  DateText,
  MoneyText,
  StatusBadge,
  InlineAlert,
  LoadingState,
  ErrorState,
  DetailPanel,
  DataTable,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { DetailPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { canManage } from "../../auth/permissions";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import {
  useEmployee,
  useEmployeeResource,
  usePii,
  useEmployees,
} from "./hooks";
import { EmployeeDialog } from "./employee-dialog";
import { LifecycleDialog } from "./lifecycle-dialog";
import {
  lifecycleActions,
  piiHidden,
  employeeDisplayName,
  employeeCurrency,
  type Employee,
} from "./model";
import { WorkerAvatar } from "./employees-page";
import { CompensationPanel } from "./compensation-panel";
import { FilesPanel } from "./files-panel";
import { EmployeeFinancialHub } from "../employee-finance/financial-hub";

export function EmployeeActions({
  employee,
  compact = false,
}: {
  employee: Employee;
  compact?: boolean;
}) {
  const { role, context } = useWorkspace();
  const navigate = useNavigate();
  const [edit, setEdit] = useState(false);
  const [kind, setKind] =
    useState<ReturnType<typeof lifecycleActions>[number]>();
  const actions = lifecycleActions(role, employee.status);

  return (
    <>
      {compact ? (
        <div className="flex items-center justify-end gap-1">
          {role !== "viewer" && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setEdit(true)}
            >
              Edit
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 text-text-secondary hover:text-text-primary"
                aria-label={`Actions for ${employeeDisplayName(employee)}`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem
                onClick={() =>
                  navigate(`/org/${context.orgId}/employees/${employee.id}`)
                }
              >
                <User className="h-3.5 w-3.5 mr-2" />
                View full profile
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  navigate(
                    `/org/${context.orgId}/timesheets?employee_id=${employee.id}`,
                  )
                }
              >
                <Clock className="h-3.5 w-3.5 mr-2" />
                Worker timesheets
              </DropdownMenuItem>
              {role !== "viewer" && (
                <DropdownMenuItem onClick={() => setEdit(true)}>
                  <Pencil className="h-3.5 w-3.5 mr-2" />
                  Edit details
                </DropdownMenuItem>
              )}
              {actions.length > 0 && <DropdownMenuSeparator />}
              {actions.map((k) => (
                <DropdownMenuItem
                  key={k}
                  variant={
                    ["terminate", "delete", "archive"].includes(k)
                      ? "destructive"
                      : "default"
                  }
                  onClick={() => setKind(k)}
                >
                  {k === "terminate" ? "Terminate employment" : k[0]!.toUpperCase() + k.slice(1)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          {role !== "viewer" && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setEdit(true)}
              className="gap-1.5"
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit employee
            </Button>
          )}
          {actions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2.5 text-xs text-text-secondary hover:text-text-primary gap-1"
                >
                  <MoreHorizontal className="h-4 w-4" />
                  <span>Actions</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {actions.map((k) => (
                  <DropdownMenuItem
                    key={k}
                    variant={
                      ["terminate", "delete", "archive"].includes(k)
                        ? "destructive"
                        : "default"
                    }
                    onClick={() => setKind(k)}
                  >
                    {k === "terminate"
                      ? "Terminate employment"
                      : k[0]!.toUpperCase() + k.slice(1)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      {edit && (
        <EmployeeDialog
          key={employee.id}
          current={employee}
          close={() => setEdit(false)}
        />
      )}
      {kind && (
        <LifecycleDialog
          employee={employee}
          kind={kind}
          close={() => setKind(undefined)}
          onSaved={(row) => {
            if (!row) navigate(`/org/${context.orgId}/employees`);
          }}
        />
      )}
    </>
  );
}

export function EmployeeOverview({ employee }: { employee: Employee }) {
  const { role, organization } = useWorkspace();
  const pii = usePii(employee.id);
  const row = pii.revealed ?? employee;
  const hidden = piiHidden(row);
  const currency = employeeCurrency(row, organization.currency);

  return (
    <div className="space-y-6">
      {/* 1. Personal & Contact Profile */}
      <DetailPanel title="Personal and contact information">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 text-xs">
          <div>
            <dt className="text-text-muted font-medium mb-1">Legal Full Name</dt>
            <dd className="font-semibold text-text-primary text-sm">
              {row.name || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Preferred Name</dt>
            <dd className="font-medium text-text-primary">
              {row.preferred_name || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">First & Last Name</dt>
            <dd className="font-medium text-text-primary">
              {row.first_name || row.last_name
                ? `${row.first_name || ""} ${row.last_name || ""}`.trim()
                : "—"}
            </dd>
          </div>

          <div>
            <dt className="text-text-muted font-medium mb-1">Work Email</dt>
            <dd className="font-medium text-text-primary">
              {row.email ? (
                <a
                  href={`mailto:${row.email}`}
                  className="text-accent hover:underline flex items-center gap-1.5 truncate"
                >
                  <Mail className="h-3 w-3 shrink-0" />
                  <span>{row.email}</span>
                </a>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Personal Email</dt>
            <dd className="font-medium text-text-primary">
              {row.personal_email ? (
                <a
                  href={`mailto:${row.personal_email}`}
                  className="hover:underline flex items-center gap-1.5 truncate"
                >
                  <Mail className="h-3 w-3 shrink-0 text-text-muted" />
                  <span>{row.personal_email}</span>
                </a>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Primary Phone</dt>
            <dd className="font-medium text-text-primary">
              {row.phone ? (
                <a
                  href={`tel:${row.phone}`}
                  className="hover:underline flex items-center gap-1.5"
                >
                  <Phone className="h-3 w-3 shrink-0 text-text-muted" />
                  <span>{row.phone}</span>
                </a>
              ) : (
                "—"
              )}
            </dd>
          </div>

          <div>
            <dt className="text-text-muted font-medium mb-1">Alternate Phone</dt>
            <dd className="font-medium text-text-primary">
              {row.alternate_phone ? (
                <a
                  href={`tel:${row.alternate_phone}`}
                  className="hover:underline flex items-center gap-1.5"
                >
                  <Phone className="h-3 w-3 shrink-0 text-text-muted" />
                  <span>{row.alternate_phone}</span>
                </a>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Nationality</dt>
            <dd className="font-medium text-text-primary">
              {row.nationality || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Work Location</dt>
            <dd className="font-medium text-text-primary">
              {row.work_location || "—"}
            </dd>
          </div>

          {row.address && (
            <div className="sm:col-span-2 md:col-span-3">
              <dt className="text-text-muted font-medium mb-1">
                Residential Address
              </dt>
              <dd className="font-medium text-text-primary flex items-start gap-1.5">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-text-muted mt-0.5" />
                <span>{row.address}</span>
              </dd>
            </div>
          )}
        </div>
      </DetailPanel>

      {/* 2. Employment, Statutory & Identity Compliance */}
      <DetailPanel title="Employment and statutory identity">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 text-xs">
          <div>
            <dt className="text-text-muted font-medium mb-1">Current Status</dt>
            <dd>
              <StatusBadge domain="employee" value={row.status} />
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Worker Type</dt>
            <dd className="font-medium capitalize text-text-primary">
              {row.worker_type}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Employment Type</dt>
            <dd className="font-mono text-text-primary">
              {row.employment_type}
            </dd>
          </div>

          <div>
            <dt className="text-text-muted font-medium mb-1">Salary / Base Rate</dt>
            <dd className="font-semibold text-text-primary text-sm tabular-nums">
              {hidden ? (
                <span className="text-text-muted italic font-normal text-xs">
                  Hidden (PII Protected)
                </span>
              ) : row.salary == null ? (
                "Not configured"
              ) : (
                <MoneyText
                  minor={toMinor(row.salary, exponentForCurrency(currency))}
                  currency={currency}
                />
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">National ID</dt>
            <dd className="font-medium text-text-primary">
              {hidden ? (
                <span className="text-text-muted italic">Hidden</span>
              ) : (
                row.national_id || "Not set"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Passport Number</dt>
            <dd className="font-medium text-text-primary">
              {hidden ? (
                <span className="text-text-muted italic">Hidden</span>
              ) : (
                row.passport_number || "Not set"
              )}
            </dd>
          </div>

          <div>
            <dt className="text-text-muted font-medium mb-1">Date of Birth</dt>
            <dd className="font-medium text-text-primary tabular-nums">
              {hidden ? (
                <span className="text-text-muted italic">Hidden</span>
              ) : row.date_of_birth ? (
                <DateText value={row.date_of_birth} />
              ) : (
                "Not set"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Passport Expiry</dt>
            <dd className="font-medium text-text-primary tabular-nums">
              {row.passport_expiry ? (
                <DateText value={row.passport_expiry} />
              ) : (
                "Not set"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Joined Date</dt>
            <dd className="font-medium text-text-primary tabular-nums">
              <DateText value={row.joining_date} />
            </dd>
          </div>

          <div>
            <dt className="text-text-muted font-medium mb-1">Probation End Date</dt>
            <dd className="font-medium text-text-primary tabular-nums">
              {row.probation_end_date ? (
                <DateText value={row.probation_end_date} />
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Notice Start Date</dt>
            <dd className="font-medium text-text-primary tabular-nums">
              {row.notice_start_date ? (
                <DateText value={row.notice_start_date} />
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Leaving Date</dt>
            <dd className="font-medium text-text-primary tabular-nums">
              {row.leaving_date ? <DateText value={row.leaving_date} /> : "—"}
            </dd>
          </div>
        </div>

        {employee.pii_unavailable && (
          <div className="mt-4">
            <InlineAlert tone="error">
              Stored personal identification details are unavailable. A server
              encryption configuration repair is required.
            </InlineAlert>
          </div>
        )}

        {piiHidden(employee) &&
          canManage(role) &&
          !employee.pii_unavailable && (
            <div className="mt-4 pt-3 border-t border-border/80 flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Lock className="h-3.5 w-3.5" />
                <span>
                  Statutory identification and compensation figures are masked
                  by privacy policy.
                </span>
              </div>
              {pii.revealed ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={pii.hide}
                  className="gap-1.5"
                >
                  <Lock className="h-3.5 w-3.5" />
                  Hide personal details
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  pending={pii.pending}
                  onClick={() => void pii.reveal()}
                  className="gap-1.5"
                >
                  <Unlock className="h-3.5 w-3.5" />
                  Reveal personal details
                </Button>
              )}
            </div>
          )}
        {pii.error && (
          <div className="mt-3">
            <InlineAlert tone="error">{pii.error}</InlineAlert>
          </div>
        )}
      </DetailPanel>

      {/* 3. Emergency Contacts and Banking */}
      <DetailPanel title="Emergency contacts and payout banking">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 text-xs">
          <div>
            <dt className="text-text-muted font-medium mb-1">
              Emergency Contact Name
            </dt>
            <dd className="font-semibold text-text-primary">
              {String(row.meta_json.emergency_contact_name || "Not set")}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">
              Emergency Contact Phone
            </dt>
            <dd className="font-medium text-text-primary">
              {row.meta_json.emergency_contact_phone ? (
                <a
                  href={`tel:${row.meta_json.emergency_contact_phone}`}
                  className="hover:underline"
                >
                  {String(row.meta_json.emergency_contact_phone)}
                </a>
              ) : (
                "Not set"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Relationship</dt>
            <dd className="font-medium text-text-primary">
              {String(row.meta_json.emergency_contact_relation || "Not set")}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">Bank Name</dt>
            <dd className="font-semibold text-text-primary">
              {String(row.meta_json.bank_name || "Not set")}
            </dd>
          </div>

          <div>
            <dt className="text-text-muted font-medium mb-1">Account Number</dt>
            <dd className="font-mono text-text-primary">
              {String(row.meta_json.account_number || "Not set")}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">
              IFSC / Routing Code
            </dt>
            <dd className="font-mono text-text-primary">
              {String(row.meta_json.ifsc_code || "Not set")}
            </dd>
          </div>
          <div>
            <dt className="text-text-muted font-medium mb-1">UPI ID</dt>
            <dd className="font-mono text-text-primary">
              {String(row.meta_json.upi_id || "Not set")}
            </dd>
          </div>
        </div>
      </DetailPanel>
    </div>
  );
}

function ReportingLines({ employee }: { employee: Employee }) {
  const { context } = useWorkspace();
  const query = useEmployees();
  const allEmployees = query.data ?? [];
  const reports = allEmployees.filter((r) => r.manager_id === employee.id);
  const manager = employee.manager_id
    ? allEmployees.find((m) => m.id === employee.manager_id)
    : null;

  return (
    <DetailPanel title="Reporting lines & organization structure">
      <div className="space-y-6">
        {/* Direct Manager Card */}
        <div>
          <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider mb-2">
            Reports to
          </h3>
          {employee.manager_id ? (
            <div className="p-3.5 rounded-xl border border-border bg-surface flex items-center justify-between gap-3 max-w-md">
              <div className="flex items-center gap-3">
                <WorkerAvatar
                  name={manager ? employeeDisplayName(manager) : employee.manager_name || "M"}
                  status={manager?.status || "Active"}
                  size="md"
                />
                <div>
                  <Link
                    to={`/org/${context.orgId}/employees/${employee.manager_id}`}
                    className="font-semibold text-text-primary hover:underline text-sm block"
                  >
                    {manager ? employeeDisplayName(manager) : employee.manager_name || `Employee #${employee.manager_id}`}
                  </Link>
                  <p className="text-xs text-text-muted">
                    {manager?.role || "Manager"} {manager?.department ? `· ${manager.department}` : ""}
                  </p>
                </div>
              </div>
              <Link
                to={`/org/${context.orgId}/employees/${employee.manager_id}`}
                className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-7 px-2 text-xs gap-1")}
              >
                View
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          ) : (
            <p className="text-xs text-text-muted italic">
              No direct reporting manager assigned (independent or leadership role).
            </p>
          )}
        </div>

        {/* Direct Reports Section */}
        <div>
          <div className="flex items-center gap-2 mb-3">
            <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
              Direct reports
            </h3>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-surface-subtle border border-border text-text-secondary">
              {reports.length}
            </span>
          </div>

          {query.isPending ? (
            <LoadingState label="Loading direct reports" />
          ) : query.isError ? (
            <ErrorState
              description={safeMessage(query.error)}
              onRetry={() => void query.refetch()}
            />
          ) : reports.length === 0 ? (
            <p className="text-xs text-text-muted italic">
              No team members directly reporting to this employee.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {reports.map((r) => {
                const displayName = employeeDisplayName(r);
                return (
                  <div
                    key={r.id}
                    className="p-3 rounded-xl border border-border bg-surface flex items-center justify-between gap-3 hover:border-border-hover transition-colors shadow-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <WorkerAvatar name={displayName} status={r.status} size="sm" />
                      <div className="min-w-0">
                        <Link
                          to={`/org/${context.orgId}/employees/${r.id}`}
                          className="font-medium text-text-primary hover:underline text-xs truncate block"
                        >
                          {displayName}
                        </Link>
                        <p className="text-[11px] text-text-muted truncate">
                          {r.role || "Team Member"}
                        </p>
                      </div>
                    </div>
                    <StatusBadge domain="employee" value={r.status} />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Lifecycle Dates */}
        {(employee.termination_date || employee.termination_reason) && (
          <div className="p-3.5 rounded-xl border border-destructive/20 bg-destructive/5 text-xs text-destructive space-y-1">
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="h-4 w-4" />
              <span>Employment Separation Record</span>
            </div>
            {employee.termination_date && (
              <p>
                Termination effective date:{" "}
                <DateText value={employee.termination_date} />
              </p>
            )}
            {employee.termination_reason && (
              <p>Reason: {employee.termination_reason}</p>
            )}
          </div>
        )}
      </div>
    </DetailPanel>
  );
}

function Assignments({ id }: { id: number }) {
  const query = useEmployeeResource("assignments", id);
  return (
    <DetailPanel
      title="Employment assignment history"
      actions={
        <p className="text-xs text-text-muted">
          Recorded automatically on role, department, or manager adjustments.
        </p>
      }
    >
      <DataTable
        mode="client"
        label="Assignment history"
        data={query.data ?? []}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        columns={[
          {
            accessorKey: "job_title",
            header: "Role",
            cell: ({ row }) => (
              <span className="font-medium text-text-primary">
                {row.original.job_title}
              </span>
            ),
          },
          { accessorKey: "department", header: "Department" },
          { accessorKey: "manager_name", header: "Manager" },
          { accessorKey: "location", header: "Location" },
          {
            accessorKey: "employment_type",
            header: "Type",
            cell: ({ row }) => (
              <span className="font-mono text-xs">
                {row.original.employment_type}
              </span>
            ),
          },
          {
            accessorKey: "effective_from",
            header: "Effective From",
            cell: ({ row }) => <DateText value={row.original.effective_from} />,
          },
          {
            accessorKey: "effective_to",
            header: "Effective To",
            cell: ({ row }) => <DateText value={row.original.effective_to} />,
          },
          { accessorKey: "notes", header: "Notes" },
        ]}
      />
    </DetailPanel>
  );
}

function Profile({ id }: { id: number }) {
  const { role, context, organization } = useWorkspace();
  const query = useEmployee(id);
  const [tab, setTab] = useState("Overview");

  if (query.isPending) return <LoadingState label="Loading employee profile" />;
  if (!query.data)
    return (
      <ErrorState
        description={safeMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );

  const row = query.data;
  const displayName = employeeDisplayName(row);
  const cur = employeeCurrency(row, organization.currency);

  const tabsList = [
    { id: "Overview", label: "Overview", icon: User },
    {
      id: "Employment & history",
      label: "Employment & History",
      icon: Briefcase,
    },
    ...(canManage(role)
      ? [
          {
            id: "Compensation",
            label: "Compensation & Pay",
            icon: CreditCard,
          },
        ]
      : []),
    {
      id: "Documents & compliance",
      label: "Documents & Compliance",
      icon: FileText,
      count: row.documents_count,
      alert: row.expiring_docs_count > 0,
    },
    { id: "Financial hub", label: "Financial Hub", icon: Wallet },
  ];

  return (
    <DetailPage
      title=""
      breadcrumbs={
        <Link
          to={`/org/${context.orgId}/employees`}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary hover:text-text-primary transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Employees
        </Link>
      }
      summary={
        <div className="rounded-xl border border-border bg-surface p-6 shadow-xs space-y-4">
          {/* Header Row: Avatar, Identity, and Action Buttons */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-4">
              <WorkerAvatar name={displayName} status={row.status} size="lg" />
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-2xl font-bold tracking-tight text-text-primary">
                    {displayName}
                  </h1>
                  {row.employee_code && (
                    <span className="text-xs font-mono px-2 py-0.5 rounded-md bg-surface-subtle border border-border text-text-secondary font-semibold">
                      {row.employee_code}
                    </span>
                  )}
                  {row.worker_type !== "employee" ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 uppercase tracking-wide">
                      {row.worker_type === "subcontractor"
                        ? "Subcontractor"
                        : "Contractor"}
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 uppercase tracking-wide">
                      Direct Staff
                    </span>
                  )}
                  <StatusBadge domain="employee" value={row.status} />
                </div>
                <p className="text-sm font-medium text-text-secondary flex items-center gap-2 flex-wrap">
                  <span>{row.role || "Team Member"}</span>
                  {row.department && (
                    <>
                      <span className="text-text-muted">·</span>
                      <span className="flex items-center gap-1">
                        <Building2 className="h-3.5 w-3.5 text-text-muted" />
                        {row.department}
                      </span>
                    </>
                  )}
                  {row.work_location && (
                    <>
                      <span className="text-text-muted">·</span>
                      <span className="flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-text-muted" />
                        {row.work_location}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <TimesheetLink
                to={`/org/${context.orgId}/timesheets?employee_id=${id}`}
                className={cn(
                  buttonVariants({ variant: "secondary", size: "sm" }),
                  "gap-1.5",
                )}
              >
                <Clock className="h-3.5 w-3.5" />
                Timesheets
              </TimesheetLink>
              <EmployeeActions employee={row} />
            </div>
          </div>

          {/* Quick Contact & Info Strip */}
          <div className="pt-3 border-t border-border/60 flex items-center gap-6 flex-wrap text-xs text-text-secondary">
            {row.email && (
              <a
                href={`mailto:${row.email}`}
                className="flex items-center gap-1.5 hover:text-text-primary"
              >
                <Mail className="h-3.5 w-3.5 text-text-muted" />
                <span>{row.email}</span>
              </a>
            )}
            {row.phone && (
              <a
                href={`tel:${row.phone}`}
                className="flex items-center gap-1.5 hover:text-text-primary"
              >
                <Phone className="h-3.5 w-3.5 text-text-muted" />
                <span>{row.phone}</span>
              </a>
            )}
            {row.joining_date && (
              <div className="flex items-center gap-1.5 text-text-muted">
                <Calendar className="h-3.5 w-3.5" />
                <span>
                  Joined <DateText value={row.joining_date} />
                </span>
              </div>
            )}
            {row.manager_name && (
              <div className="flex items-center gap-1.5 text-text-muted">
                <User className="h-3.5 w-3.5" />
                <span>
                  Reports to{" "}
                  {row.manager_id ? (
                    <Link
                      to={`/org/${context.orgId}/employees/${row.manager_id}`}
                      className="text-text-primary font-medium hover:underline"
                    >
                      {row.manager_name}
                    </Link>
                  ) : (
                    row.manager_name
                  )}
                </span>
              </div>
            )}
          </div>
        </div>
      }
      tabs={
        <div className="flex items-center gap-1 p-1 bg-surface-subtle rounded-xl border border-border/80 overflow-x-auto shadow-xs">
          {tabsList.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "flex items-center gap-2 py-2 px-3.5 text-xs font-medium rounded-lg transition-all shrink-0 whitespace-nowrap",
                  active
                    ? "bg-surface text-text-primary shadow-xs font-semibold"
                    : "text-text-secondary hover:text-text-primary hover:bg-surface/50",
                )}
              >
                <Icon
                  className={cn(
                    "h-3.5 w-3.5",
                    active ? "text-accent" : "text-text-muted",
                  )}
                />
                <span>{t.label}</span>
                {t.count != null && t.count > 0 && (
                  <span
                    className={cn(
                      "text-[10px] px-1.5 py-0.2 rounded-full font-bold",
                      t.alert
                        ? "bg-amber-500/20 text-amber-600"
                        : "bg-surface-subtle text-text-secondary border border-border",
                    )}
                  >
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      }
    >
      {query.isError && (
        <InlineAlert tone="error">{safeMessage(query.error)}</InlineAlert>
      )}

      {tab === "Overview" && (
        <div className="space-y-6">
          <EmployeeOverview employee={row} />
          <ReportingLines employee={row} />
        </div>
      )}

      {tab === "Employment & history" && <Assignments id={id} />}

      {tab === "Compensation" && <CompensationPanel employeeId={id} />}

      {tab === "Documents & compliance" && <FilesPanel employeeId={id} />}

      {tab === "Financial hub" && (
        <EmployeeFinancialHub employeeId={id} currency={cur} />
      )}
    </DetailPage>
  );
}

export default function EmployeePage() {
  const { employeeId } = useParams();
  const { context } = useWorkspace();
  const id = Number(employeeId);
  if (!Number.isSafeInteger(id) || id <= 0)
    return <ErrorState description="Invalid employee ID provided." />;
  return (
    <Profile
      key={`${context.sessionKey}:${context.userId}:${context.generation}:${context.orgId}:${id}`}
      id={id}
    />
  );
}
