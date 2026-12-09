import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import {
  Button,
  EmptyState,
  ErrorState,
  FormDialog,
  FormField,
  InlineAlert,
  LoadingState,
  Textarea,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { safeMessage } from "../../api/errors";
import { employeePortalApi } from "../../api/employee-portal";
import { formatHours } from "../../domain/number-format";
import { useOwnedAction } from "../employee-finance/hooks";
import { timesheetResources } from "../timesheets/hooks";
import {
  formatShortDate,
  sumHours,
  weekDates,
  type Timesheet,
} from "../timesheets/model";

type TeamWeek = {
  key: string;
  name: string;
  week: string;
  ids: number[];
  hours: number;
};

/** One row per person per week, so a team lead approves or sends back a whole week at a time. */
function groupWeeks(rows: Timesheet[]): TeamWeek[] {
  const weeks = new Map<string, TeamWeek>();
  for (const row of rows) {
    if (row.status !== "SUBMITTED") continue;
    const week = weekDates(row.work_date)[0]!;
    const key = `${row.employee_id}:${week}`;
    const entry = weeks.get(key) ?? {
      key,
      name: row.employee_name || "Team member",
      week,
      ids: [],
      hours: 0,
    };
    entry.ids.push(row.id);
    entry.hours = sumHours([entry.hours, row.total_hours]);
    weeks.set(key, entry);
  }
  return [...weeks.values()].sort(
    (a, b) => a.week.localeCompare(b.week) || a.name.localeCompare(b.name),
  );
}

/** Hours submitted by the people who report to this worker, for the weeks they could still be asked about. */
export function TeamApprovals({ from, to }: { from: string; to: string }) {
  const { context } = useWorkspace();
  const { store } = useAuth();
  const [rejecting, setRejecting] = useState<TeamWeek | null>(null);
  const [reason, setReason] = useState("");
  const review = useOwnedAction("team-review", timesheetResources);
  const team = useQuery({
    queryKey: queryKey(context, "timesheets", "team", from, to),
    queryFn: ({ signal }) =>
      employeePortalApi.teamTimesheets(
        store.api,
        context,
        { start_date: from, end_date: to, status: "SUBMITTED" },
        signal,
      ),
    retry: false,
  });
  const weeks = groupWeeks(team.data ?? []);

  return (
    <section className="my-team" aria-label="Team approvals">
      <h2>Team approvals</h2>
      {review.error && <InlineAlert tone="error">{review.error}</InlineAlert>}
      {team.isPending ? (
        <LoadingState label="Loading your team's hours" />
      ) : team.isError ? (
        <ErrorState
          description={safeMessage(team.error)}
          onRetry={() => void team.refetch()}
        />
      ) : weeks.length === 0 ? (
        <EmptyState
          title="Nothing waiting"
          description="Hours your team submits will show up here for you to approve."
        />
      ) : (
        <ul className="my-team-list">
          {weeks.map((w) => (
            <li key={w.key} className="my-team-row">
              <span className="my-team-who">
                <strong>{w.name}</strong>
                <span className="field-hint">
                  Week of {formatShortDate(w.week)} ·{" "}
                  <span className="my-team-hours">{formatHours(w.hours)}</span>
                </span>
              </span>
              <span className="my-team-actions">
                <Button
                  size="sm"
                  disabled={review.pending}
                  aria-label={`Approve ${w.name}, week of ${formatShortDate(w.week)}`}
                  onClick={() =>
                    void review.run(() =>
                      employeePortalApi.reviewTeam(store.api, context, {
                        status: "APPROVED",
                        timesheet_ids: w.ids,
                      }),
                    )
                  }
                >
                  <Check aria-hidden="true" />
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={review.pending}
                  aria-label={`Send back ${w.name}, week of ${formatShortDate(w.week)}`}
                  onClick={() => {
                    setReason("");
                    setRejecting(w);
                  }}
                >
                  <X aria-hidden="true" />
                  Send back
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <FormDialog
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) setRejecting(null);
        }}
        title="Send this week back?"
        description={
          rejecting
            ? `${rejecting.name} will see your reason and can fix and resubmit the week of ${formatShortDate(rejecting.week)}.`
            : "Send this week back to the worker."
        }
        submitLabel="Send back"
        onSubmit={async () => {
          if (!rejecting) return;
          if (!reason.trim()) throw new Error("A reason is required.");
          const ok = await review.run(() =>
            employeePortalApi.reviewTeam(store.api, context, {
              status: "REJECTED",
              timesheet_ids: rejecting.ids,
              rejection_reason: reason.trim(),
            }),
          );
          if (ok) setRejecting(null);
        }}
      >
        <FormField label="Reason">
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
          />
        </FormField>
      </FormDialog>
    </section>
  );
}
