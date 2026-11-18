import { useState } from "react";
import { FormField, Input } from "../../../../design-system";

/** What the user is typing and the value it was started against: an outside change to the value drops stale text. */
type Draft = { text: string; base: number };

/**
 * A labelled number box that keeps what is typed. A value inside `min`..`max` is reported as it is typed; anything else
 * is held back, and leaving the box snaps it to the nearest allowed value.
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
  const [draft, setDraft] = useState<Draft | null>(null);
  const live = draft && draft.base === value ? draft : null;
  const shown = live ? live.text : String(value);

  const commit = (text: string) => {
    const parsed = Number(text.replace(",", "."));
    if (text.trim() === "" || !Number.isFinite(parsed)) return;
    if (parsed >= min && parsed <= max) onChange(parsed);
  };

  return (
    <FormField label={unit ? `${label} (${unit})` : label} hint={hint}>
      <Input
        type="text"
        inputMode="decimal"
        value={shown}
        disabled={disabled}
        onChange={(event) => {
          setDraft({ text: event.target.value, base: value });
          commit(event.target.value);
        }}
        onBlur={() => {
          const parsed = Number(shown.replace(",", "."));
          if (Number.isFinite(parsed) && shown.trim() !== "") {
            const clamped = Math.min(max, Math.max(min, parsed));
            if (clamped !== value) onChange(clamped);
          }
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const direction = event.key === "ArrowUp" ? 1 : -1;
          const next = Math.min(
            max,
            Math.max(min, Math.round((value + direction * step) * 100) / 100),
          );
          setDraft(null);
          onChange(next);
        }}
      />
    </FormField>
  );
}
