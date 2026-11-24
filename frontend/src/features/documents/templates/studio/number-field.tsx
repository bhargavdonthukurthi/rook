import { useState, type KeyboardEvent } from "react";
import { FormField, Input } from "../../../../design-system";

/** What the user is typing and the value it was started against: an outside change to the value drops stale text. */
type Draft = { text: string; base: number };

interface DraftOptions {
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step: number;
}

const parse = (text: string): number | null => {
  if (text.trim() === "") return null;
  const parsed = Number(text.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * The typing state of a number box. A value inside `min`..`max` is reported as it is typed; anything else (an empty
 * box, a half-typed 0.75 on its way past 0) is held back and never stored. Leaving the box or pressing Enter snaps a
 * number to the nearest allowed value, and an empty box goes back to the value it had. Arrow keys step.
 */
function useNumberDraft({ value, onChange, min, max, step }: DraftOptions) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const live = draft && draft.base === value ? draft : null;
  const shown = live ? live.text : String(value);

  const finish = () => {
    const parsed = parse(shown);
    if (parsed !== null) {
      const clamped = Math.min(max, Math.max(min, parsed));
      if (clamped !== value) onChange(clamped);
    }
    setDraft(null);
  };

  return {
    value: shown,
    onChange: (text: string) => {
      setDraft({ text, base: value });
      const parsed = parse(text);
      if (parsed !== null && parsed >= min && parsed <= max) onChange(parsed);
    },
    onBlur: finish,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        // Enter confirms the number; it never saves the template (the studio form ignores it as well).
        event.preventDefault();
        finish();
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const direction = event.key === "ArrowUp" ? 1 : -1;
      const next = Math.min(
        max,
        Math.max(min, Math.round((value + direction * step) * 100) / 100),
      );
      setDraft(null);
      onChange(next);
    },
  };
}

/** "Allowed: 0.25 to 6 pt": what the box accepts, shown under it. */
export function rangeHint(min: number, max: number, unit?: string): string {
  return `Allowed: ${min} to ${max}${unit ? ` ${unit}` : ""}`;
}

/**
 * A labelled number box that keeps what is typed and says what it accepts. Empty or out-of-range typing is never
 * stored: leaving the box snaps a number into range and restores an empty box.
 */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  hint,
  disabled,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: string;
  disabled?: boolean;
}) {
  const range = rangeHint(min, max, unit);
  const draft = useNumberDraft({ value, onChange, min, max, step });
  return (
    <FormField
      label={unit ? `${label} (${unit})` : label}
      hint={hint ? `${hint} ${range}.` : `${range}.`}
    >
      <Input
        type="text"
        inputMode="decimal"
        value={draft.value}
        disabled={disabled}
        onChange={(event) => draft.onChange(event.target.value)}
        onBlur={draft.onBlur}
        onKeyDown={draft.onKeyDown}
      />
    </FormField>
  );
}

/**
 * The same number box without its own label, for dense rows (a table column's width). `label` is its accessible name;
 * the range goes in the tooltip.
 */
export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  disabled,
  className,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  className?: string;
}) {
  const draft = useNumberDraft({ value, onChange, min, max, step });
  return (
    <Input
      type="text"
      inputMode="decimal"
      aria-label={unit ? `${label} (${unit})` : label}
      title={rangeHint(min, max, unit)}
      value={draft.value}
      disabled={disabled}
      className={className}
      onChange={(event) => draft.onChange(event.target.value)}
      onBlur={draft.onBlur}
      onKeyDown={draft.onKeyDown}
    />
  );
}
