import { useEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Button, FormField, Input, Select, InlineAlert, Dialog, RHFTextarea } from "../../design-system";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ListPage, FormPage } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { localCalendarDate } from "../../domain/dates";
import { useEmployees } from "../employees/hooks";
import { useProjects } from "../../api/resource-hooks";
import { timesheetsApi } from "../../api/timesheets";
import { safeMessage } from "../../api/errors";
import { useWriteRecovery } from "../employee-finance/recovery";
import { useMonthlyTimesheets, timesheetResources } from "./hooks";
import { weekDates, type Timesheet } from "./model";
import { monthRange, buildMonthlyRoster, submittedEntryIds, type MonthlyEmployeeRow } from "./monthly-model";
import { MonthlyReviewTable } from "./monthly-review";
import { MonthlyDetail } from "./monthly-detail";
import { PreparePayrollDialog } from "../payroll/prepare-payroll";
import type { WeeklyNavigation } from "./timesheets-page";

function shiftMonth(month: string, amount: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 7);
}

export function MonthlyTimesheets({ viewSwitch, onEditWeek }: { viewSwitch: ReactNode; onEditWeek: (request: WeeklyNavigation) => void }) {
  const { role, modules, context } = useWorkspace();
  const { store } = useAuth();
  const [month, setMonth] = useState(localCalendarDate(new Date()).slice(0, 7));
  const [project, setProject] = useState("");
  const [status, setStatus] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [detail, setDetail] = useState<MonthlyEmployeeRow>();
  const [action, setAction] = useState<{ kind: "APPROVED" | "REJECTED"; entries: Timesheet[]; scopeEpoch: number }>();
  const [payroll, setPayroll] = useState(false);
  const [notice, setNotice] = useState("");
  const [searchFiltered, setSearchFiltered] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const scopeEpoch = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    const epoch = scopeEpoch;
    mounted.current = true;
    return () => { mounted.current = false; epoch.current++; };
  }, []);
  const statusRecovery = useWriteRecovery(`monthly-status:${month}`);
  const range = monthRange(month);
  const filter = {
    start_date: range.start,
    end_date: range.end,
    project_id: project ? Number(project) : undefined,
    status: status || undefined,
  };
  const query = useMonthlyTimesheets(filter);
  const rosterEnabled = modules.includes("employees");
  const roster = useEmployees(rosterEnabled);
  const projects = useProjects(modules.includes("projects"));
  const ready = !query.isPending && !query.isError && !query.isFetching && rosterEnabled && !roster.isPending && !roster.isError && !roster.isFetching && (!modules.includes("projects") || (!projects.isPending && !projects.isError));
  const rows = buildMonthlyRoster(roster.data ?? [], query.data ?? []);
  const submittedIds = submittedEntryIds(rows, selectedIds);
  const submitted = new Set(submittedIds);
  const selectedEntries = rows.filter((row) => selectedIds.includes(row.employeeId)).flatMap((row) => row.entries.filter((entry) => submitted.has(entry.id)));
  const employeeMap = new Map((roster.data ?? []).map((employee) => [employee.id, employee]));
  const eligible = selectedIds.filter((id) => {
    const employee = employeeMap.get(id);
    return employee?.worker_type === "employee" && employee.status === "Active" && !!employee.joining_date && employee.joining_date <= range.end && (!employee.leaving_date || employee.leaving_date >= range.start);
  });
  const ineligible = selectedIds.filter((id) => !eligible.includes(id));
  const selectedNames = rows.filter((row) => eligible.includes(row.employeeId)).map((row) => row.name);
  const resetScope = () => {
    scopeEpoch.current++;
    setSelectedIds([]);
    setDetail(undefined);
    setAction(undefined);
    setPayroll(false);
    setNotice("");
  };
  const startAction = (kind: "APPROVED" | "REJECTED") => {
    if (ready && !statusRecovery.state.required && selectedEntries.length) setAction({ kind, entries: selectedEntries, scopeEpoch: scopeEpoch.current });
  };
  const reloadPersisted = async () => {
    const epoch = scopeEpoch.current;
    const version = statusRecovery.recovery.snapshot().version;
    try {
      await timesheetsApi.list(store.api, context, { start_date: range.start, end_date: range.end });
      if (!mounted.current || scopeEpoch.current !== epoch || !store.isCurrent(context)) return;
      statusRecovery.recovery.accept(version);
      setRecoveryError("");
      setSelectedIds([]);
      await query.refetch();
    } catch (error) {
      if (mounted.current && scopeEpoch.current === epoch && store.isCurrent(context)) setRecoveryError(`Persisted month could not reload: ${safeMessage(error)}`);
      throw error;
    }
  };
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const regular = rows.reduce((sum, row) => sum + row.regular, 0);
  const overtime = rows.reduce((sum, row) => sum + row.overtime, 0);
  const submittedCount = rows.reduce((sum, row) => sum + (row.statusCounts.SUBMITTED ?? 0), 0);
  return (
    <ListPage
      title="Workforce timesheets"
      description="Review recorded employee hours for the month."
      actions={<div className="timesheets-actions">
        {role !== "viewer" && <Button onClick={() => onEditWeek({ week: weekDates(localCalendarDate(new Date()))[0]! })}>Log week timesheet</Button>}
        <Button variant="secondary" onClick={() => { void query.refetch(); void roster.refetch(); if (modules.includes("projects")) void projects.refetch(); }}>Refresh timesheets</Button>
      </div>}
    >
      {viewSwitch}
      <div className="timesheets-toolbar">
        <div className="timesheets-month-nav">
          <Button variant="secondary" size="sm" aria-label="Previous month" onClick={() => { setMonth(shiftMonth(month, -1)); resetScope(); }}><ChevronLeft className="h-4 w-4" /></Button>
          <FormField label="Month"><Input type="month" value={month} onChange={(event) => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) { setMonth(event.target.value); resetScope(); } }} /></FormField>
          <Button variant="secondary" size="sm" aria-label="Next month" onClick={() => { setMonth(shiftMonth(month, 1)); resetScope(); }}><ChevronRight className="h-4 w-4" /></Button>
          <span className="timesheets-period">{range.start} – {range.end}</span>
        </div>
        <div className="timesheets-filters">
          <FormField label="Project"><Select value={project} onChange={(event) => { setProject(event.target.value); resetScope(); }}>
            <option value="">All projects</option>
            {(projects.data ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select></FormField>
          <FormField label="Status"><Select value={status} onChange={(event) => { setStatus(event.target.value); resetScope(); }}>
            <option value="">All statuses</option>
            {["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "LOCKED"].map((value) => <option key={value} value={value}>{value}</option>)}
          </Select></FormField>
        </div>
      </div>
      <div className="timesheets-metrics" aria-label="Filtered monthly totals">
        <span><strong>{total}h</strong> recorded</span><span><strong>{regular}h</strong> regular</span><span><strong>{overtime}h</strong> overtime</span><span><strong>{submittedCount}</strong> submitted entries</span>
        <small>Totals reflect the current project and status filters.</small>
      </div>
      {notice && <InlineAlert>{notice}</InlineAlert>}
      {!rosterEnabled && <InlineAlert tone="error">The Employees module is needed to review the full roster and use monthly bulk actions.</InlineAlert>}
      {roster.isError && <InlineAlert tone="error">Employee roster could not load: {safeMessage(roster.error)}</InlineAlert>}
      {projects.isError && <InlineAlert tone="error">Projects could not load: {safeMessage(projects.error)}</InlineAlert>}
      <MonthlyReviewTable rows={rows} selectedEmployeeIds={selectedIds} onSelectedEmployeeIdsChange={setSelectedIds}
        onReview={setDetail} loading={query.isPending || (rosterEnabled && roster.isPending)} error={query.isError ? safeMessage(query.error) : rosterEnabled && roster.isError ? `Employee roster: ${safeMessage(roster.error)}` : projects.isError ? `Projects: ${safeMessage(projects.error)}` : undefined}
        onRetry={() => { void query.refetch(); void roster.refetch(); void projects.refetch(); }} selectionDisabled={!ready || role === "viewer"}
        onFilterChange={() => { setSearchFiltered(true); resetScope(); }} />
      {canManage(role) && (selectedIds.length > 0 || statusRecovery.state.required || recoveryError ? <div className="timesheets-selection" role="region" aria-label="Monthly selection">
        <span>{selectedIds.length} employees selected · {submittedIds.length} submitted entries eligible for review</span>
        <Button disabled={!ready || !submittedIds.length || statusRecovery.state.required} onClick={() => startAction("APPROVED")}>Approve submitted hours</Button>
        <Button variant="secondary" disabled={!ready || !submittedIds.length || statusRecovery.state.required} onClick={() => startAction("REJECTED")}>Reject submitted hours</Button>
        {modules.includes("employees") && <Button variant="secondary" disabled={!ready || !eligible.length || !!ineligible.length} onClick={() => setPayroll(true)}>Prepare payroll</Button>}
        {ineligible.length > 0 && <p role="status">{ineligible.length} selected employees cannot be prepared for payroll. Only active direct employees whose employment overlaps this month are eligible. Deselect them before preparing payroll.</p>}
        {selectedIds.length > 0 && eligible.length === 0 && ineligible.length === 0 && <p role="status">Select an eligible employee to prepare payroll.</p>}
        {statusRecovery.state.required && <p role="alert">Review outcome requires a persisted full-month reload before another approval or rejection.</p>}
        {statusRecovery.state.required && <Button variant="secondary" onClick={() => { void reloadPersisted().catch(() => {}); }}>Reload persisted month</Button>}
        {recoveryError && <InlineAlert tone="error">{recoveryError}</InlineAlert>}
        <p>Payroll preparation covers all selected employees’ time for {range.start} through {range.end}, including projects and statuses hidden by table filters. It creates a draft only.</p>
      </div> : <p className="timesheets-selection-hint">Select employees to review submitted hours or prepare payroll.</p>)}
      {detail && <MonthlyDetail row={detail} close={() => setDetail(undefined)} onEditWeek={(entry) => { setDetail(undefined); onEditWeek({ week: weekDates(entry.work_date)[0]!, employee: entry.employee_id, project: entry.project_id ?? undefined }); }} />}
      {action && <MonthlyStatusAction key={`${month}:${action.kind}:${action.entries.map((entry) => entry.id).join(",")}`} selected={action} recovery={statusRecovery.recovery} reloadPersisted={reloadPersisted} isScopeCurrent={() => mounted.current && scopeEpoch.current === action.scopeEpoch && store.isCurrent(context)} onUpdated={(count, nextStatus) => setNotice(`${count} entries updated to ${nextStatus}.`)} close={() => setAction(undefined)} />}
      {payroll && <PreparePayrollDialog periodStart={range.start} periodEnd={range.end} employeeIds={eligible} employeeNames={selectedNames} filteredSource={!!project || !!status || searchFiltered} close={() => setPayroll(false)} />}
    </ListPage>
  );
}

const reasonSchema = z.object({ reason: z.string() });

function MonthlyStatusAction({ selected, recovery, reloadPersisted, isScopeCurrent, onUpdated, close }: {
  selected: { kind: "APPROVED" | "REJECTED"; entries: Timesheet[] };
  recovery: ReturnType<typeof useWriteRecovery>["recovery"];
  reloadPersisted: () => Promise<void>;
  isScopeCurrent: () => boolean;
  onUpdated: (count: number, status: string) => void;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const form = useForm({ resolver: zodResolver(reasonSchema), defaultValues: { reason: "" } });
  const verb = selected.kind === "APPROVED" ? "approve" : "reject";
  // handleSubmit invokes this callback on submit; the scope refs are not read during render.
  // eslint-disable-next-line react-hooks/refs
  const submit = form.handleSubmit(async ({ reason }) => {
    if (selected.kind === "REJECTED" && !reason.trim()) {
      form.setError("reason", { message: "Rejection reason is required." });
      return;
    }
    if (pending || sent || recovery.snapshot().required || !isScopeCurrent()) return;
    setPending(true);
    setSent(true);
    setError("");
    recovery.begin();
    try {
      const result = await timesheetsApi.status(store.api, context, {
        timesheet_ids: selected.entries.map((entry) => entry.id),
        status: selected.kind,
        rejection_reason: reason.trim(),
      });
      recovery.settled();
      await Promise.all(timesheetResources.map((resource) =>
        cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
      ));
      if (!mounted.current || !isScopeCurrent()) return;
      onUpdated(result.updated, result.status);
      try {
        await reloadPersisted();
        if (mounted.current && isScopeCurrent()) close();
      } catch {
        if (mounted.current && isScopeCurrent()) setError("The status response was saved, but persisted rows could not reload. Reload the full month before another review action.");
      }
    } catch (cause) {
      recovery.settled();
      if (mounted.current && isScopeCurrent()) setError(`The review outcome is uncertain: ${safeMessage(cause)}. Reload the persisted month before another approval or rejection.`);
    } finally {
      if (mounted.current && isScopeCurrent()) setPending(false);
    }
  });
  return <Dialog open title={`${verb[0]!.toUpperCase() + verb.slice(1)} submitted hours`} description={`${selected.entries.length} submitted entries will be processed. The server enforces current status and permissions.`} onOpenChange={(open) => { if (!open && !pending) close(); }}>
    <FormPage title="Confirm action" onSubmit={submit} saveActions={<>
      <Button type="submit" pending={pending} disabled={sent}>Confirm {verb}</Button>
      <Button variant="secondary" disabled={pending} onClick={close}>Close</Button>
    </>}>
      {selected.kind === "REJECTED" && <RHFTextarea control={form.control} name="reason" label="Rejection reason" />}
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
    </FormPage>
  </Dialog>;
}

