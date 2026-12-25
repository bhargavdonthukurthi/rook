import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import {
  Button,
  Dialog,
  DialogClose,
  FormField,
  InlineAlert,
  Input,
  Select,
  Textarea,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useWorkspace } from "../../app/workspace-context";
import { leavesApi } from "../../api/leaves";
import { workforcePolicyApi } from "../../api/workforce-policy";
import { useOwnedAction } from "../../api/owned-action";
import { timesheetResources } from "./hooks";
import {
  PAID_LEAVE,
  UNPAID_LEAVE,
  countWorkdays,
} from "./leave-model";
import type { Standards } from "./model";

type Worker = { id: number; name: string };

/**
 * Records approved leave for a worker. Unpaid leave is deducted from payroll for loss-of-pay
 * workers, so the type is spelled out here rather than left to a default.
 */
export function LeaveDialog({
  workers,
  initialEmployeeId,
  initialDate,
  close,
}: {
  workers: readonly Worker[];
  initialEmployeeId?: number;
  initialDate: string;
  close: () => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useOwnedAction("leave", timesheetResources);
  const [employeeId, setEmployeeId] = useState(
    initialEmployeeId ?? workers[0]?.id ?? 0,
  );
  const [from, setFrom] = useState(initialDate);
  const [to, setTo] = useState(initialDate);
  const [type, setType] = useState(PAID_LEAVE);
  const [reason, setReason] = useState("");
  const [hoursInput, setHoursInput] = useState("");
  const [hoursTouched, setHoursTouched] = useState(false);
  const [problem, setProblem] = useState("");

  const validRange = from !== "" && to !== "" && from <= to;
  const policyQuery = useQuery({
    queryKey: queryKey(context, "workforce-policy", employeeId, from, to),
    enabled: employeeId > 0 && validRange,
    queryFn: ({ signal }) =>
      workforcePolicyApi.effective(
        store.api,
        context,
        { employeeId, date: from, endDate: to },
        signal,
      ),
    retry: false,
  });

  const resolvedStandards: Standards | null = policyQuery.data
    ? {
        daily: policyQuery.data.working_hours.standard_hours_per_day,
        weekly: policyQuery.data.working_hours.standard_hours_per_week,
        workWeekSchedule: policyQuery.data.workweek
          .schedule as Standards["workWeekSchedule"],
        weekStartDay: (policyQuery.data.workweek.week_start_day === 6
          ? 6
          : 0) as 0 | 6,
        workDays: policyQuery.data.workweek.work_days_of_week,
        maxDaily: policyQuery.data.safety_limits.max_daily,
        maxWeekly: policyQuery.data.safety_limits.max_weekly,
        maxEnforcement: (policyQuery.data.safety_limits.max_enforcement ===
        "admin_override"
          ? "admin_override"
          : "hard_block") as "hard_block" | "admin_override",
        allowRestDayLogging:
          policyQuery.data.safety_limits.allow_rest_day_logging,
        overtimeMode: (policyQuery.data.working_hours
          .overtime_calculation_mode === "weekly" ||
        policyQuery.data.working_hours.overtime_calculation_mode === "both"
          ? policyQuery.data.working_hours.overtime_calculation_mode
          : "daily") as "daily" | "weekly" | "both",
      }
    : null;

  const rangeVaries = Boolean(
    policyQuery.data?.mixed_versions || policyQuery.data?.range_policy_varies,
  );
  const days =
    validRange && resolvedStandards && !rangeVaries
      ? countWorkdays(from, to, resolvedStandards)
      : 0;
  // Never overwrite an explicit user edit after an asynchronous policy lookup; never fall back to 8h silently.
  const displayedHours = hoursTouched
    ? hoursInput
    : resolvedStandards
      ? String(resolvedStandards.daily)
      : "";
  const parsedHours = Number(displayedHours);
  const validHours =
    displayedHours.trim() !== "" &&
    Number.isFinite(parsedHours) &&
    parsedHours >= 0 &&
    parsedHours <= 24;
  const policyBlocking =
    !employeeId ||
    !validRange ||
    policyQuery.isPending ||
    policyQuery.isError ||
    rangeVaries;

  const save = async () => {
    if (!employeeId) return setProblem("Choose a worker.");
    if (!validRange) return setProblem("Choose a start date on or before the end date.");
    if (policyQuery.isPending)
      return setProblem("Wait for the effective working-hours policy to load.");
    if (policyQuery.isError)
      return setProblem("Effective policy could not load. Retry before saving leave.");
    if (rangeVaries)
      return setProblem(
        "This date range spans multiple working-hours policies, and a single leave record supports one daily hours value. Split this leave into separate ranges matching each policy.",
      );
    if (!validHours)
      return setProblem("Enter valid hours per day between 0 and 24.");
    if (days === 0)
      return setProblem("That range has no working days. Pick at least one.");
    setProblem("");
    await action.run(
      () =>
        leavesApi.create(store.api, context, employeeId, {
          leave_type: type,
          start_date: from,
          end_date: to,
          days_count: days,
          hours_count: parsedHours,
          reason: reason.trim(),
        }),
      () => close(),
    );
  };

  return (
    <Dialog
      open
      size="md"
      dirty={
        reason !== "" ||
        from !== initialDate ||
        to !== initialDate ||
        hoursTouched
      }
      title="Mark leave"
      description="Days off appear in the timesheet grid instead of as missing hours."
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <form
        className="week-dialog-body"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormField label="Worker" required>
          <Select
            value={employeeId || ""}
            onChange={(event) => setEmployeeId(Number(event.target.value))}
          >
            <option value="">Select worker...</option>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="From" required>
          <Input
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              if (to < event.target.value) setTo(event.target.value);
            }}
          />
        </FormField>
        <FormField label="To" required>
          <Input
            type="date"
            value={to}
            min={from}
            onChange={(event) => setTo(event.target.value)}
          />
        </FormField>
        <FormField label="Leave type" required>
          <Select value={type} onChange={(event) => setType(event.target.value)}>
            <option value={PAID_LEAVE}>Paid leave</option>
            <option value={UNPAID_LEAVE}>Unpaid leave</option>
          </Select>
        </FormField>
        <FormField
          label="Hours per day"
          hint={
            policyQuery.data?.working_hours.source_label
              ? `Default from ${policyQuery.data.working_hours.source_label}${hoursTouched ? " (edited)" : ""}.`
              : policyQuery.isPending && employeeId > 0 && validRange
                ? "Loading effective hours…"
                : "Enter daily leave hours (0–24)."
          }
          required
        >
          <Input
            type="number"
            min={0}
            max={24}
            step="0.25"
            value={displayedHours}
            placeholder={policyQuery.isPending ? "Loading…" : ""}
            onChange={(event) => {
              setHoursTouched(true);
              setHoursInput(event.target.value);
            }}
          />
        </FormField>
        {policyQuery.isError && (
          <InlineAlert tone="error">
            Effective working-hours policy could not load. Your entered values
            are preserved; retry before saving.{" "}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void policyQuery.refetch()}
            >
              Retry policy
            </Button>
          </InlineAlert>
        )}
        {rangeVaries && (
          <InlineAlert tone="warning" title="Multiple policies in date range">
            This date range spans multiple working-hours policies, and a single
            leave record supports one daily hours value. Split this leave into
            separate ranges matching each policy.
          </InlineAlert>
        )}
        {type === UNPAID_LEAVE && (
          <InlineAlert tone="warning">
            Unpaid leave is deducted from payroll for workers paid monthly with
            loss of pay.
          </InlineAlert>
        )}
        <FormField label="Reason (optional)">
          <Textarea
            value={reason}
            rows={2}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
        <p className="field-hint">
          {policyQuery.isPending
            ? "Calculating working days from effective policy…"
            : policyQuery.isError || rangeVaries
              ? "Working days unavailable until a single effective policy is loaded."
              : `${days} working ${days === 1 ? "day" : "days"} of leave.`}
        </p>
        {(problem || action.error) && (
          <InlineAlert tone="error">{problem || action.error}</InlineAlert>
        )}
        <div className="week-footer-actions">
          <DialogClose>
            <Button variant="secondary" disabled={action.pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            pending={action.pending}
            disabled={action.pending || policyBlocking || !validHours}
          >
            <Check aria-hidden="true" />
            Save leave
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

