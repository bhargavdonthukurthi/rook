import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, Pencil, Send } from "lucide-react";
import {
  Badge,
  Button,
  ButtonGroup,
  ConfirmDialog,
  ErrorState,
  InlineAlert,
  LoadingState,
  StatusBadge,
} from "../../design-system";
import { DashboardPage } from "../../layouts";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { useOrgToday } from "../../app/use-org-midnight-refresh";
import { safeMessage } from "../../api/errors";
import { employeePortalApi, type Me } from "../../api/employee-portal";
import { workforcePolicyApi } from "../../api/workforce-policy";
import { formatHours } from "../../domain/number-format";
import { useOwnedAction } from "../../api/owned-action";
import { timesheetResources, useTimesheets } from "../timesheets/public";
import {
  dayNamesFor,
  formatShortDate,
  isRestDay,
  scheduleSummaryLabel,
  shiftDate,
  standards as resolveStandards,
  sumHours,
  weekDates,
  weeklyStatus,
  type Timesheet,
} from "../timesheets/public";
import { WeekDialog } from "../timesheets/public";
import { TeamApprovals } from "./team-approvals";
import "./my-timesheet.css";

const WEEK_PARAM = "week";

/** This week and last week are the only ones a worker can change; older weeks belong to their manager. */
export function MyTimesheetPage({ me }: { me: Me }) {
  const { context, organization } = useWorkspace();
  const { store } = useAuth();
  const [params, setParams] = useSearchParams();
  const baseStandards = resolveStandards(organization.meta_json, {
    standard_hours_per_day: me.standards.daily,
    standard_hours_per_week: me.standards.weekly,
  });
  const weekDayNamesBase = dayNamesFor(baseStandards);
  const orgToday = useOrgToday();
  const thisWeek = weekDates(orgToday, baseStandards)[0]!;
  const lastWeek = shiftDate(thisWeek, -7);
  const requested = params.get(WEEK_PARAM);
  const week = requested === lastWeek ? lastWeek : thisWeek;
  const days = weekDates(week, baseStandards);
  const [editing, setEditing] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);

  const entries = useTimesheets({ start_date: week, end_date: days[6] });
  const myPolicy = useQuery({
    queryKey: queryKey(context, "workforce-policy", "me", week, days[6]),
    queryFn: ({ signal }) =>
      workforcePolicyApi.mine(
        store.api,
        context,
        { date: week, endDate: days[6] },
        signal,
      ),
    retry: false,
  });
  const standards = myPolicy.data
    ? {
        ...baseStandards,
        daily: myPolicy.data.working_hours.standard_hours_per_day,
        weekly: myPolicy.data.working_hours.standard_hours_per_week,
        workWeekSchedule: myPolicy.data.workweek
          .schedule as typeof baseStandards.workWeekSchedule,
        weekStartDay: (myPolicy.data.workweek.week_start_day === 6 ? 6 : 0) as
          | 0
          | 6,
        workDays: myPolicy.data.workweek.work_days_of_week,
        maxDaily: myPolicy.data.safety_limits.max_daily,
        maxWeekly: myPolicy.data.safety_limits.max_weekly,
        maxEnforcement: (myPolicy.data.safety_limits.max_enforcement ===
        "admin_override"
          ? "admin_override"
          : "hard_block") as "hard_block" | "admin_override",
        allowRestDayLogging: myPolicy.data.safety_limits.allow_rest_day_logging,
        overtimeMode: (myPolicy.data.working_hours.overtime_calculation_mode ===
          "weekly" ||
        myPolicy.data.working_hours.overtime_calculation_mode === "both"
          ? myPolicy.data.working_hours.overtime_calculation_mode
          : "daily") as "daily" | "weekly" | "both",
      }
    : baseStandards;
  const weekDayNames = myPolicy.data ? dayNamesFor(standards) : weekDayNamesBase;
  const projects = useQuery({
    queryKey: queryKey(context, "projects", "mine"),
    queryFn: ({ signal }) => employeePortalApi.projects(store.api, context, signal),
    retry: false,
  });
  const submit = useOwnedAction(`submit:${week}`, timesheetResources);

  const rows: Timesheet[] = entries.data ?? [];
  const status = weeklyStatus(rows);
  const total = sumHours(rows.map((e) => e.total_hours));
  const overtime = sumHours(rows.map((e) => e.overtime_hours));
  const submittable = rows.some((e) => e.status === "DRAFT" || e.status === "REJECTED");
  const rejected = rows.find((e) => e.status === "REJECTED" && e.rejection_reason);
  const locked = rows.length > 0 && rows.every((e) => e.status === "APPROVED" || e.status === "LOCKED");

  return (
    <DashboardPage
      title="My timesheet"
      description={`${me.employee.name} · ${me.organization.name}`}
      actions={
        <ButtonGroup label="Week">
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={week === lastWeek}
            onClick={() => setParams({ [WEEK_PARAM]: lastWeek }, { replace: true })}
          >
            Last week
          </Button>
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={week === thisWeek}
            onClick={() => setParams({}, { replace: true })}
          >
            This week
          </Button>
        </ButtonGroup>
      }
    >
      <section className="my-week" aria-label="Week summary">
        <div className="my-week-head">
          <p className="my-week-range">
            <CalendarDays aria-hidden="true" />
            {formatShortDate(days[0]!)} – {formatShortDate(days[6]!)}
          </p>
          {rows.length > 0 && <StatusBadge domain="timesheet" value={status} />}
        </div>
        <p className="my-week-total">
          <strong>{formatHours(total)}</strong>
          {overtime > 0 && (
            <span className="field-hint"> including {formatHours(overtime)} overtime</span>
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">{scheduleSummaryLabel(standards)}</Badge>
          {myPolicy.data?.working_hours.source_label && (
            <Badge tone="neutral">
              {myPolicy.data.working_hours.source_label}
            </Badge>
          )}
        </div>
        {myPolicy.data?.mixed_versions && (
          <InlineAlert tone="warning">
            This week spans multiple business default policy versions. Editing
            is blocked until transition-week rules are defined.
          </InlineAlert>
        )}

        {rejected && (
          <InlineAlert tone="warning">
            Your manager sent this week back: {rejected.rejection_reason}
          </InlineAlert>
        )}
        {locked && (
          <InlineAlert tone="info">
            This week is approved. Ask your manager if something needs to change.
          </InlineAlert>
        )}
        {submit.error && <InlineAlert tone="error">{submit.error}</InlineAlert>}

        {entries.isPending ? (
          <LoadingState label="Loading your week" />
        ) : entries.isError ? (
          <ErrorState
            description={safeMessage(entries.error)}
            onRetry={() => void entries.refetch()}
          />
        ) : (
          <ul className="my-days" aria-label="Hours by day">
            {days.map((date, i) => {
              const day = rows.filter((e) => e.work_date === date);
              const hours = sumHours(day.map((e) => e.total_hours));
              const rest = isRestDay(i, standards);
              return (
                <li key={date} className={`my-day${rest ? " is-rest" : ""}${date === orgToday ? " is-today" : ""}`}>
                  <span className="my-day-name">
                    {weekDayNames[i]} <span className="field-hint">{formatShortDate(date)}</span>
                  </span>
                  <span className="my-day-projects">
                    {day.length
                      ? day.map((e) => e.project_name || "General").join(", ")
                      : rest
                        ? "Rest day"
                        : ""}
                  </span>
                  <span className="my-day-hours">{hours > 0 ? formatHours(hours) : "—"}</span>
                </li>
              );
            })}
          </ul>
        )}

        <div className="my-week-actions">
          <Button onClick={() => setEditing(true)} disabled={locked}>
            <Pencil aria-hidden="true" />
            {rows.length ? "Edit hours" : "Log hours"}
          </Button>
          <Button
            variant="secondary"
            disabled={!submittable || submit.pending}
            onClick={() => setConfirmSubmit(true)}
          >
            <Send aria-hidden="true" />
            Submit for approval
          </Button>
        </div>
      </section>

      {me.team.enabled && (
        <TeamApprovals from={lastWeek} to={weekDates(thisWeek, standards)[6]!} />
      )}

      {editing && (
        <WeekDialog
          week={week}
          employees={[{ id: me.employee.id, name: me.employee.name, active_compensation: null }]}
          projects={projects.data ?? []}
          initialEmployeeId={me.employee.id}
          close={() => setEditing(false)}
        />
      )}
      <ConfirmDialog
        open={confirmSubmit}
        onOpenChange={setConfirmSubmit}
        title="Submit this week?"
        description={`Your ${formatHours(total)} for ${formatShortDate(days[0]!)} – ${formatShortDate(days[6]!)} will go to your manager for approval. You cannot change them after they approve.`}
        confirmLabel="Submit"
        cancelLabel="Not yet"
        destructive={false}
        onConfirm={async () => {
          await submit.run(() =>
            employeePortalApi.submitWeek(store.api, context, week),
          );
        }}
      />
    </DashboardPage>
  );
}
