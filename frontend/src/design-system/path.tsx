/* eslint-disable jsx-a11y/no-noninteractive-tabindex -- The scroll region needs keyboard focus. */
import { Check, Circle, CircleDot } from "lucide-react";
import { Button } from "./controls";
import { cn } from "./utils";

export type PathStep = {
  id: string;
  label: string;
  /** The caller (from server transitions) decides which steps are reachable. */
  disabled?: boolean;
};
export type PathProps = {
  steps: PathStep[];
  /** Id of the current step. An id not in `steps` leaves every step upcoming. */
  currentId: string | null | undefined;
  /** Accessible name of the step list. */
  label?: string;
  /** When set, shows a "Mark <current> as complete" button that advances to the next step. */
  onAdvance?: (nextStepId: string) => void;
  /** Overrides the button text. */
  advanceLabel?: string;
  pending?: boolean;
  className?: string;
};
type StepState = "completed" | "current" | "upcoming";
const STATE_TEXT: Record<StepState, string> = {
  completed: "completed",
  current: "current step",
  upcoming: "upcoming",
};
const STATE_ICON = { completed: Check, current: CircleDot, upcoming: Circle };

export function Path({
  steps,
  currentId,
  label = "Progress",
  onAdvance,
  advanceLabel,
  pending = false,
  className,
}: PathProps) {
  const currentIndex = steps.findIndex((step) => step.id === currentId);
  const current = currentIndex >= 0 ? steps[currentIndex] : undefined;
  const next = currentIndex >= 0 ? steps[currentIndex + 1] : undefined;
  return (
    <div className={cn("path", className)}>
      <div
        className="path-steps-scroll"
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        <ol className="path-steps" aria-label={label}>
          {steps.map((step, index) => {
            const state: StepState =
              currentIndex < 0 || index > currentIndex
                ? "upcoming"
                : index === currentIndex
                  ? "current"
                  : "completed";
            const Icon = STATE_ICON[state];
            return (
              <li
                key={step.id}
                className="path-step"
                data-state={state}
                data-disabled={step.disabled || undefined}
                aria-current={state === "current" ? "step" : undefined}
              >
                <Icon aria-hidden="true" />
                <span className="path-step-label">{step.label}</span>{" "}
                <span className="sr-only">
                  {`(${STATE_TEXT[state]}${step.disabled ? ", unavailable" : ""})`}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      {onAdvance && current && next && (
        <Button
          size="sm"
          className="path-advance"
          pending={pending}
          disabled={next.disabled}
          onClick={() => onAdvance(next.id)}
        >
          {advanceLabel ?? `Mark ${current.label} as complete`}
        </Button>
      )}
    </div>
  );
}
