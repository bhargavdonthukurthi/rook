import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { MoreHorizontal, Pencil, Clock, User } from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  buttonVariants,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  ErrorState,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  tableTextColumn,
  tableTokenColumn,
  useTabParam,
  type DetailGridItem,
  type HighlightField,
} from "../../design-system";
import { cn } from "../../design-system/utils";
import { RecordPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { safeMessage } from "../../api/errors";
import { exponentForCurrency, toMinor } from "../../domain/money";
import {
  useEmployee,
  useEmployeeResource,
  usePii,
  useEmployees,
} from "./hooks";
import {
  employeeDisplayName,
  employeeCurrency,
  maskSecret,
  piiHidden,
  workerTypeLabels,
  type Employee,
} from "./model";
import { CompensationPanel } from "./compensation-panel";
import { FilesPanel } from "./files-panel";
import { useEmployeeActions } from "./employee-actions";
import { WorkerAvatar } from "./worker-avatar";
import { EmployeeFinancialHub } from "../employee-finance/public";
import "./employees.css";

const text = (
  label: string,
  value: ReactNode,
  mono?: boolean,
): DetailGridItem => ({ label, value, mono });
const date = (label: string, value?: string | null): DetailGridItem => ({
  label,
  value: value ? <DateText value={value} /> : undefined,
});
const link = (label: string, href: string, value?: string): DetailGridItem => ({
  label,
  value: value ? <a href={href}>{value}</a> : undefined,
});

/** Bank account, IFSC and UPI live in meta_json, which the backend PII vault does not seal. */
function BankingPanel({ row }: { row: Employee }) {
  const { role } = useWorkspace();
  const [shown, setShown] = useState(false);
  const mayReveal = canManage(role);
  const secret = (label: string, key: string): DetailGridItem => {
    const value = row.meta_json[key];
    const plain = typeof value === "string" ? value.trim() : "";
    if (!plain) return { label, empty: true };
    return {
      label,
      kind: "masked",
      mask: maskSecret(plain),
      revealedValue: shown ? plain : undefined,
    };
  };
  const meta = (key: string) => {
    const value = row.meta_json[key];
    return typeof value === "string" && value.trim() ? value : undefined;
  };
  const hasSecret = ["account_number", "ifsc_code", "upi_id"].some((key) =>
    meta(key),
  );
  return (
    <DetailPanel
      title="Emergency contacts and payout banking"
      actions={
        hasSecret && mayReveal ? (
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={shown}
            onClick={() => setShown((value) => !value)}
          >
            {shown ? "Hide bank details" : "Reveal bank details"}
          </Button>
        ) : undefined
      }
    >
      <DetailGrid
        aria-label="Emergency contact and banking details"
        items={[
          text("Emergency contact name", meta("emergency_contact_name")),
          link(
            "Emergency contact phone",
            `tel:${meta("emergency_contact_phone")}`,
            meta("emergency_contact_phone"),
          ),
          text("Relationship", meta("emergency_contact_relation")),
          text("Bank name", meta("bank_name")),
          secret("Account number", "account_number"),
          secret("IFSC / routing code", "ifsc_code"),
          secret("UPI ID", "upi_id"),
        ]}
      />
      {hasSecret && !mayReveal && (
        <p className="text-secondary">
          Bank account details are masked. Only owners and admins can reveal
          them.
        </p>
      )}
    </DetailPanel>
  );
}

export function EmployeeOverview({ employee }: { employee: Employee }) {
  const { role, organization, context } = useWorkspace();
  const pii = usePii(employee.id);
  const row = pii.revealed ?? employee;
  const hidden = piiHidden(row);
  const currency = employeeCurrency(row, organization.currency);
  // Server masks (for example "••1234") are shown as given; otherwise a generic mask.
  const sealed = (label: string, shown: DetailGridItem): DetailGridItem =>
    hidden
      ? {
          label,
          kind: "masked",
          mask: "••••••",
        }
      : shown;

  const personal: DetailGridItem[] = [
    text("Legal full name", row.name),
    text("Preferred name", row.preferred_name),
    text(
      "First & last name",
      row.first_name || row.last_name
        ? `${row.first_name || ""} ${row.last_name || ""}`.trim()
        : undefined,
    ),
    link("Work email", `mailto:${row.email}`, row.email),
    link("Personal email", `mailto:${row.personal_email}`, row.personal_email),
    link("Primary phone", `tel:${row.phone}`, row.phone),
    link("Alternate phone", `tel:${row.alternate_phone}`, row.alternate_phone),
    text("Nationality", row.nationality),
    text("Work location", row.work_location),
    {
      label: "Residential address",
      value: row.address ? (
        <span className="whitespace-pre-line">{row.address}</span>
      ) : undefined,
    },
  ];
  const statutory: DetailGridItem[] = [
    {
      label: "Current status",
      value: <StatusBadge domain="employee" value={row.status} />,
    },
    text("Worker type", workerTypeLabels[row.worker_type]),
    text("Employment type", row.employment_type, true),
    sealed(
      "Salary / base rate",
      text(
        "Salary / base rate",
        row.salary == null ? (
          "Not configured"
        ) : (
          <>
          <MoneyText
            minor={toMinor(row.salary, exponentForCurrency(currency))}
            currency={currency}
          />
            {row.active_compensation?.pay_type && (
              <span className="text-secondary">
                {" "}
                / {row.active_compensation.pay_type.replaceAll("_", " ")}
              </span>
            )}
          </>
        ),
      ),
    ),
    sealed("National ID", text("National ID", row.national_id || "Not set")),
    sealed(
      "Passport number",
      text("Passport number", row.passport_number || "Not set"),
    ),
    sealed("Date of birth", date("Date of birth", row.date_of_birth)),
    date("Passport expiry", row.passport_expiry),
    date("Joined date", row.joining_date),
    date("Probation end date", row.probation_end_date),
    date("Notice start date", row.notice_start_date),
    date("Leaving date", row.leaving_date),
  ];

  return (
    <div className="page-content">
      <DetailPanel title="Personal and contact information">
        <DetailGrid
          aria-label="Personal and contact information"
          items={personal}
        />
      </DetailPanel>

      <DetailPanel title="Employment and statutory identity">
        <DetailGrid
          aria-label="Employment and statutory identity"
          items={statutory}
        />

        {employee.pii_unavailable && (
          <InlineAlert tone="error">
            Stored personal identification details are unavailable. A server
            encryption configuration repair is required.
          </InlineAlert>
        )}

        {piiHidden(employee) &&
          canManage(role) &&
          !employee.pii_unavailable && (
            <InlineAlert
              tone="info"
              action={
                pii.revealed ? (
                  <Button variant="secondary" size="sm" onClick={pii.hide}>
                    Hide personal details
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    pending={pii.pending}
                    onClick={() => void pii.reveal()}
                  >
                    Reveal personal details
                  </Button>
                )
              }
            >
              Statutory identification and compensation figures are masked by
              privacy policy.
            </InlineAlert>
          )}
        {pii.error && <InlineAlert tone="error">{pii.error}</InlineAlert>}
      </DetailPanel>

      {/* Keyed so revealed bank details never survive a session, organization or employee switch. */}
      <BankingPanel
        key={`${context.sessionKey}:${context.userId}:${context.generation}:${context.orgId}:${employee.id}`}
        row={row}
      />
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
  const base = `/org/${context.orgId}/employees`;

  return (
    <DetailPanel title="Reporting lines & organization structure">
      <div className="page-content">
        <div>
          <h3 className="reporting-heading">Reports to</h3>
          {employee.manager_id ? (
            <div className="reporting-line">
              <WorkerAvatar
                name={
                  manager
                    ? employeeDisplayName(manager)
                    : employee.manager_name || "M"
                }
                status={manager?.status || "Active"}
                size="md"
              />
              <div className="reporting-line-text">
                <Link to={`${base}/${employee.manager_id}`}>
                  {manager
                    ? employeeDisplayName(manager)
                    : employee.manager_name ||
                      `Employee #${employee.manager_id}`}
                </Link>
                <span className="text-secondary">
                  {manager?.role || "Manager"}
                  {manager?.department ? ` · ${manager.department}` : ""}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-secondary">
              No direct reporting manager assigned (independent or leadership
              role).
            </p>
          )}
        </div>

        <div>
          <h3 className="reporting-heading">
            Direct reports{" "}
            <Badge variant="count" tone="neutral">
              {reports.length}
            </Badge>
          </h3>
          {query.isPending ? (
            <LoadingState label="Loading direct reports" />
          ) : query.isError ? (
            <ErrorState
              description={safeMessage(query.error)}
              onRetry={() => void query.refetch()}
            />
          ) : reports.length === 0 ? (
            <p className="text-secondary">
              No team members directly reporting to this employee.
            </p>
          ) : (
            <div className="reporting-grid">
              {reports.map((r) => {
                const displayName = employeeDisplayName(r);
                return (
                  <div key={r.id} className="reporting-line">
                    <WorkerAvatar
                      name={displayName}
                      status={r.status}
                      size="sm"
                    />
                    <div className="reporting-line-text">
                      <Link to={`${base}/${r.id}`}>{displayName}</Link>
                      <span className="text-secondary">
                        {r.role || "Team Member"}
                      </span>
                    </div>
                    <StatusBadge domain="employee" value={r.status} />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {(employee.termination_date || employee.termination_reason) && (
          <InlineAlert tone="warning" title="Employment separation record">
            {employee.termination_date && (
              <p>
                Termination effective date:{" "}
                <DateText value={employee.termination_date} />
              </p>
            )}
            {employee.termination_reason && (
              <p>Reason: {employee.termination_reason}</p>
            )}
          </InlineAlert>
        )}
      </div>
    </DetailPanel>
  );
}

function Assignments({ id }: { id: number }) {
  const query = useEmployeeResource("assignments", id);
  const rows = query.data ?? [];
  return (
    <DetailPanel title="Employment assignment history">
      <p className="text-secondary">
        Recorded automatically on role, department, or manager adjustments.
      </p>
      <DataTable<(typeof rows)[number]>
        mode="client"
        variant="embedded"
        label="Assignment history"
        data={rows}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        emptyTitle="No assignment history"
        emptyDescription="Changes to role, department or manager will be recorded here."
        columns={[
          tableTextColumn({ accessorKey: "job_title", header: "Role" }),
          tableTextColumn({ accessorKey: "department", header: "Department" }),
          tableTextColumn({ accessorKey: "manager_name", header: "Manager" }),
          tableTextColumn({ accessorKey: "location", header: "Location" }),
          tableTokenColumn({
            accessorKey: "employment_type",
            header: "Type",
            cell: ({ row }) => (
              <span className="detail-field-mono">
                {row.original.employment_type}
              </span>
            ),
          }),
          tableTokenColumn({
            accessorKey: "effective_from",
            header: "Effective From",
            cell: ({ row }) => <DateText value={row.original.effective_from} />,
          }),
          tableTokenColumn({
            accessorKey: "effective_to",
            header: "Effective To",
            cell: ({ row }) => <DateText value={row.original.effective_to} />,
          }),
          tableTextColumn({ accessorKey: "notes", header: "Notes" }),
        ]}
      />
    </DetailPanel>
  );
}

const TAB_VALUES = [
  "overview",
  "employment",
  "compensation",
  "documents",
  "finance",
] as const;
type ProfileTab = (typeof TAB_VALUES)[number];

function RecordError({
  message,
  onRetry,
  crumb = "Not found",
}: {
  message: string;
  onRetry?: () => void;
  crumb?: string;
}) {
  const { context } = useWorkspace();
  const list = `/org/${context.orgId}/employees`;
  return (
    <div className="page page-detail">
      <Breadcrumbs
        items={[{ label: "Employees", href: list }, { label: crumb }]}
      />
      <ErrorState
        description={message}
        onRetry={onRetry}
        action={
          <Link
            to={list}
            className={cn(buttonVariants({ variant: "secondary" }))}
          >
            Back to employees
          </Link>
        }
      />
    </div>
  );
}

function Profile({ id }: { id: number }) {
  const { role, context, organization, modules } = useWorkspace();
  const query = useEmployee(id);
  const actions = useEmployeeActions();
  const [requested, setTab] = useTabParam<ProfileTab>(TAB_VALUES, "overview");
  const list = `/org/${context.orgId}/employees`;

  if (query.isPending)
    return (
      <div className="page page-detail">
        <Breadcrumbs
          items={[{ label: "Employees", href: list }, { label: "Employee" }]}
        />
        <LoadingState label="Loading employee profile" />
      </div>
    );
  if (!query.data)
    return (
      <RecordError
        message={safeMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );

  const row = query.data;
  const displayName = employeeDisplayName(row);
  const cur = employeeCurrency(row, organization.currency);
  const base = `/org/${context.orgId}`;
  // Compensation is manager-only; a hand-edited ?tab=compensation falls back.
  const tab: ProfileTab =
    requested === "compensation" && !canManage(role) ? "overview" : requested;

  const fields: HighlightField[] = [
    { label: "Worker ID", omitWhenEmpty: true, value: row.employee_code },
    {
      label: "Type",
      value: (
        <Badge tone={row.worker_type === "employee" ? "success" : "warning"}>
          {workerTypeLabels[row.worker_type]}
        </Badge>
      ),
    },
    { label: "Role", omitWhenEmpty: true, value: row.role },
    { label: "Department", omitWhenEmpty: true, value: row.department },
    { label: "Location", omitWhenEmpty: true, value: row.work_location },
    {
      label: "Reports to", omitWhenEmpty: true,
      value: row.manager_name ? (
        row.manager_id ? (
          <Link to={`${base}/employees/${row.manager_id}`}>
            {row.manager_name}
          </Link>
        ) : (
          row.manager_name
        )
      ) : undefined,
    },
    {
      label: "Joined", omitWhenEmpty: true,
      value: row.joining_date ? (
        <DateText value={row.joining_date} />
      ) : undefined,
    },
  ];

  const lifecycle = actions.lifecycleItems(row);
  const regular = lifecycle.filter((item) => !item.destructive);
  const destructive = lifecycle.filter((item) => item.destructive);

  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as ProfileTab)}>
      <RecordPage
        breadcrumbs={
          <Breadcrumbs
            bare
            items={[
              { label: "Employees", href: `${base}/employees` },
              { label: displayName },
            ]}
          />
        }
        highlights={
          <HighlightsPanel
            icon={<User />}
            objectLabel="Employee"
            title={displayName}
            status={<StatusBadge domain="employee" value={row.status} />}
            fields={fields}
            actions={
              <>
                {modules.includes("timesheets") && <Link
                  to={`${base}/timesheets?employee_id=${id}`}
                  className={cn(
                    buttonVariants({ variant: "secondary", size: "sm" }),
                  )}
                >
                  <Clock aria-hidden="true" />
                  Timesheets
                </Link>}
                {canEditNonRetail(role) && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => actions.openEdit(row)}
                  >
                    <Pencil aria-hidden="true" />
                    Edit
                  </Button>
                )}
              </>
            }
            overflow={
              lifecycle.length > 0 ? (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm">
                      <MoreHorizontal aria-hidden="true" />
                      More
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {regular.map((item) => (
                      <DropdownMenuItem
                        key={item.label}
                        onSelect={item.onSelect}
                      >
                        {item.label}
                      </DropdownMenuItem>
                    ))}
                    {regular.length > 0 && destructive.length > 0 && (
                      <DropdownMenuSeparator />
                    )}
                    {destructive.map((item) => (
                      <DropdownMenuItem
                        key={item.label}
                        variant="destructive"
                        onSelect={item.onSelect}
                      >
                        {item.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : undefined
            }
          />
        }
        tabs={
          <TabsList label="Employee sections">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="employment">Employment & History</TabsTrigger>
            {canManage(role) && (
              <TabsTrigger value="compensation">Compensation & Pay</TabsTrigger>
            )}
            <TabsTrigger
              value="documents"
              count={row.documents_count > 0 ? row.documents_count : undefined}
            >
              Documents & Compliance
              {row.expiring_docs_count > 0 && (
                <>
                  {" "}
                  <Badge tone="warning">
                    {row.expiring_docs_count} expiring
                  </Badge>
                </>
              )}
            </TabsTrigger>
            <TabsTrigger value="finance">Financial Hub</TabsTrigger>
          </TabsList>
        }
      >
        {query.isError && (
          <InlineAlert tone="error">{safeMessage(query.error)}</InlineAlert>
        )}

        <TabsContent value="overview" className="page-content">
          <EmployeeOverview employee={row} />
          <ReportingLines employee={row} />
        </TabsContent>

        <TabsContent value="employment" className="page-content">
          <Assignments id={id} />
        </TabsContent>

        {canManage(role) && (
          <TabsContent value="compensation" className="page-content">
            <CompensationPanel employeeId={id} />
          </TabsContent>
        )}

        <TabsContent value="documents" className="page-content">
          <FilesPanel employeeId={id} />
        </TabsContent>

        <TabsContent value="finance" className="page-content">
          <EmployeeFinancialHub employeeId={id} currency={cur} />
        </TabsContent>
      </RecordPage>
      {actions.dialogs}
    </Tabs>
  );
}

export default function EmployeePage() {
  const { employeeId } = useParams();
  const { context } = useWorkspace();
  const id = Number(employeeId);
  if (!Number.isSafeInteger(id) || id <= 0)
    return (
      <RecordError message="Invalid employee ID provided." crumb="Invalid ID" />
    );
  return (
    <Profile
      key={`${context.sessionKey}:${context.userId}:${context.generation}:${context.orgId}:${id}`}
      id={id}
    />
  );
}
