import { useState } from "react";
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
import { useWorkspace } from "../../app/workspace-context";
import { leavesApi } from "../../api/leaves";
import { useOwnedAction } from "../employee-finance/hooks";
import { timesheetResources } from "./hooks";
import {
  PAID_LEAVE,
  UNPAID_LEAVE,
  countWorkdays,
} from "./leave-model";
import { standards } from "./model";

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
  const { context, organization } = useWorkspace();
  const action = useOwnedAction("leave", timesheetResources);
  const [employeeId, setEmployeeId] = useState(
    initialEmployeeId ?? workers[0]?.id ?? 0,
  );
  const [from, setFrom] = useState(initialDate);
  const [to, setTo] = useState(initialDate);
  const [type, setType] = useState(PAID_LEAVE);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState("");

  const s = standards(
    organization.meta_json,
    // The worker's own compensation sets the standard day length when it has one.
    undefined,
  );
  const validRange = from !== "" && to !== "" && from <= to;
  const days = validRange ? countWorkdays(from, to, s) : 0;

  const save = async () => {
    if (!employeeId) return setProblem("Choose a worker.");
    if (!validRange) return setProblem("Choose a start date on or before the end date.");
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
          hours_count: s.daily,
          reason: reason.trim(),
        }),
      () => close(),
    );
  };

  return (
    <Dialog
      open
      size="md"
      dirty={reason !== "" || from !== initialDate || to !== initialDate}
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
          {days} working {days === 1 ? "day" : "days"} of leave.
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
          <Button type="submit" pending={action.pending}>
            <Check aria-hidden="true" />
            Save leave
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

