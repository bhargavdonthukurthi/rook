import type { ReactNode } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "../../design-system";

/**
 * The period control shared by the Week and Month views: previous, the period shown, next, a way back to
 * today's period, and the view's own picker (any date for a week, a month for a month). Both views read the
 * same, so switching between them does not move anything.
 */
export function PeriodNav({
  unit,
  period,
  onPrevious,
  onNext,
  onCurrent,
  picker,
}: {
  unit: "week" | "month";
  period: ReactNode;
  onPrevious: () => void;
  onNext: () => void;
  onCurrent: () => void;
  picker: ReactNode;
}) {
  return (
    <div className="timesheets-nav">
      <Button variant="secondary" size="sm" onClick={onPrevious} aria-label={`Previous ${unit}`}>
        <ChevronLeft aria-hidden="true" /> Previous
      </Button>
      <span className="timesheets-period">
        <CalendarDays aria-hidden="true" />
        <span>{period}</span>
      </span>
      <Button variant="secondary" size="sm" onClick={onNext} aria-label={`Next ${unit}`}>
        Next <ChevronRight aria-hidden="true" />
      </Button>
      <Button variant="ghost" size="sm" onClick={onCurrent}>
        {unit === "week" ? "Current Week" : "Current Month"}
      </Button>
      {picker}
    </div>
  );
}
