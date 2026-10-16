import { useState } from "react";
import { EmployeeFinancialHub } from "../employee-finance/financial-hub";
import { Link as TimesheetLink } from "react-router-dom";
import { FilesPanel } from "./files-panel";
import { CompensationPanel } from "./compensation-panel";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Button,
  DateText,
  MoneyText,
  StatusBadge,
  InlineAlert,
  LoadingState,
  ErrorState,
  DetailPanel,
  DataTable,
} from "../../design-system";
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
  employeeLabels,
  employeeTextFields,
  employeeDates,
  employeeMetaFields,
  type Employee,
} from "./model";
export function EmployeeActions({ employee }: { employee: Employee }) {
  const { role, context } = useWorkspace();
  const navigate = useNavigate();
  const [edit, setEdit] = useState(false);
  const [kind, setKind] =
    useState<ReturnType<typeof lifecycleActions>[number]>();
  return (
    <>
      <div className="page-actions">
        {role !== "viewer" && (
          <Button variant="secondary" onClick={() => setEdit(true)}>
            Edit employee
          </Button>
        )}
        {lifecycleActions(role, employee.status).map((k) => (
          <Button key={k} variant="ghost" onClick={() => setKind(k)}>
            {k[0]!.toUpperCase() + k.slice(1)}
          </Button>
        ))}
      </div>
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
    <div className="page-content">
      <DetailPanel title="Personal and contact">
        <dl className="metric-grid">
          {employeeTextFields
            .filter((k) => !["national_id", "passport_number"].includes(k))
            .map((k) => (
              <div key={k}>
                <dt className="text-secondary">{employeeLabels[k]}</dt>
                <dd>{row[k] || "Not set"}</dd>
              </div>
            ))}
        </dl>
      </DetailPanel>
      <DetailPanel title="Employment and identity">
        <dl className="metric-grid">
          <div>
            <dt className="text-secondary">Status</dt>
            <dd>
              <StatusBadge domain="employee" value={row.status} />
            </dd>
          </div>
          <div>
            <dt className="text-secondary">Worker type</dt>
            <dd>{row.worker_type}</dd>
          </div>
          <div>
            <dt className="text-secondary">Employment type</dt>
            <dd>{row.employment_type}</dd>
          </div>
          <div>
            <dt className="text-secondary">Manager</dt>
            <dd>{row.manager_name || "None"}</dd>
          </div>
          <div>
            <dt className="text-secondary">Salary / base rate</dt>
            <dd>
              {hidden ? (
                "Hidden"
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
          {(["national_id", "passport_number"] as const).map((k) => (
            <div key={k}>
              <dt className="text-secondary">{employeeLabels[k]}</dt>
              <dd>{hidden ? "Hidden" : row[k] || "Not set"}</dd>
            </div>
          ))}
          {employeeDates.map((k) => (
            <div key={k}>
              <dt className="text-secondary">{employeeLabels[k]}</dt>
              <dd>
                {k === "date_of_birth" && hidden ? (
                  "Hidden"
                ) : (
                  <DateText value={row[k]} />
                )}
              </dd>
            </div>
          ))}
        </dl>
        {employee.pii_unavailable && (
          <InlineAlert tone="error">
            Stored personal details are unavailable. A server encryption
            configuration repair is required.
          </InlineAlert>
        )}
        {piiHidden(employee) &&
          canManage(role) &&
          !employee.pii_unavailable &&
          (pii.revealed ? (
            <Button onClick={pii.hide}>Hide personal details</Button>
          ) : (
            <Button pending={pii.pending} onClick={() => void pii.reveal()}>
              Reveal personal details
            </Button>
          ))}
        {pii.error && <InlineAlert tone="error">{pii.error}</InlineAlert>}
      </DetailPanel>
      <DetailPanel title="Emergency contacts and payout">
        <dl className="metric-grid">
          {employeeMetaFields.map((k) => (
            <div key={k}>
              <dt className="text-secondary">{employeeLabels[k]}</dt>
              <dd>{String(row.meta_json[k] || "Not set")}</dd>
            </div>
          ))}
        </dl>
      </DetailPanel>
    </div>
  );
}
function ReportingLines({ employee }: { employee: Employee }) {
  const { context } = useWorkspace();
  const query = useEmployees();
  const reports = (query.data ?? []).filter(
    (r) => r.manager_id === employee.id,
  );
  return (
    <DetailPanel title="Reporting lines">
      {employee.manager_id ? (
        <p>
          Reports to{" "}
          <Link to={`/org/${context.orgId}/employees/${employee.manager_id}`}>
            {employee.manager_name || `Employee ${employee.manager_id}`}
          </Link>
        </p>
      ) : (
        <p>No reporting manager.</p>
      )}
      <p>{reports.length} direct report(s)</p>
      {query.isPending ? (
        <LoadingState label="Loading direct reports" />
      ) : query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <ul>
          {reports.map((r) => (
            <li key={r.id}>
              <Link to={`/org/${context.orgId}/employees/${r.id}`}>
                {employeeDisplayName(r)}
              </Link>{" "}
              · {r.role} · <StatusBadge domain="employee" value={r.status} />
            </li>
          ))}
        </ul>
      )}
      <p>
        Termination date: <DateText value={employee.termination_date} />
      </p>
    </DetailPanel>
  );
}
function Assignments({ id }: { id: number }) {
  const query = useEmployeeResource("assignments", id);
  return (
    <DetailPanel title="Employment & history">
      <p>
        Changes to role, department, location, employment type and reporting
        manager in Edit employee create assignment history on the server.
      </p>
      <DataTable
        mode="client"
        label="Assignment history"
        data={query.data ?? []}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        columns={[
          { accessorKey: "job_title", header: "Role" },
          { accessorKey: "department", header: "Department" },
          { accessorKey: "manager_name", header: "Manager" },
          { accessorKey: "location", header: "Location" },
          { accessorKey: "employment_type", header: "Employment type" },
          {
            accessorKey: "effective_from",
            header: "From",
            cell: ({ row }) => <DateText value={row.original.effective_from} />,
          },
          {
            accessorKey: "effective_to",
            header: "To",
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
  if (query.isPending) return <LoadingState label="Loading employee" />;
  if (!query.data)
    return (
      <ErrorState
        description={safeMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  const row = query.data;
  return (
    <DetailPage
      title={employeeDisplayName(row)}
      description={`${row.employee_code} · ${row.role} · ${row.department}`}
      breadcrumbs={
        <Link to={`/org/${context.orgId}/employees`}>Employees</Link>
      }
      actions={<EmployeeActions employee={row} />}
      summary={<StatusBadge domain="employee" value={row.status} />}
      tabs={
        <div
          className="page-actions"
          role="group"
          aria-label="Employee profile sections"
        >
          {[
            "Overview",
            "Employment & history",
            ...(canManage(role) ? ["Compensation"] : []),
            "Documents & compliance",
            "Financial hub",
          ].map((t) => (
            <Button
              variant={tab === t ? "primary" : "secondary"}
              key={t}
              onClick={() => setTab(t)}
            >
              {t}
            </Button>
          ))}
        </div>
      }
    >
      {query.isError && (
        <InlineAlert tone="error">{safeMessage(query.error)}</InlineAlert>
      )}
      {tab === "Overview" && (
        <>
          <EmployeeOverview employee={row} />
          <ReportingLines employee={row} />
        </>
      )}
      {tab === "Employment & history" && <Assignments id={id} />}
      {tab === "Compensation" && <CompensationPanel employeeId={id} />}
      {tab === "Documents & compliance" && <FilesPanel employeeId={id} />}
      {tab === "Financial hub" && (
        <EmployeeFinancialHub
          employeeId={id}
          currency={employeeCurrency(row, organization.currency)}
        />
      )}
      <TimesheetLink to={`/org/${context.orgId}/timesheets?employee_id=${id}`}>
        View worker timesheets
      </TimesheetLink>
    </DetailPage>
  );
}
export default function EmployeePage() {
  const { employeeId } = useParams();
  const { context } = useWorkspace();
  const id = Number(employeeId);
  if (!Number.isSafeInteger(id) || id <= 0)
    return <ErrorState description="Invalid employee." />;
  return (
    <Profile
      key={`${context.sessionKey}:${context.userId}:${context.generation}:${context.orgId}:${id}`}
      id={id}
    />
  );
}
