import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { cn } from "../../design-system/utils";

export type CellNumberInputProps = Omit<
  ComponentProps<"input">,
  "value" | "onChange" | "type" | "defaultValue"
> & {
  /** Current committed value. */
  value: number;
  /** Called with the parsed number whenever the typed text is a finite number. */
  onCommit: (next: number) => void;
  invalid?: boolean;
};

/**
 * Compact numeric cell for the schedule-of-values grid. Keeps the raw text while the
 * cell is focused (so intermediate states such as "7." or "" are never rewritten),
 * commits parsed numbers on change and restores the committed formatting on blur.
 * Deliberately type="text" + inputMode: a type=number control round-tripping through a
 * number state corrupts keystrokes (swallowed decimal points, snapped-back clears).
 */
export function CellNumberInput({
  value,
  onCommit,
  invalid,
  disabled,
  className,
  onFocus,
  onBlur,
  "aria-invalid": ariaInvalid,
  ...inputProps
}: CellNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const isInvalid = invalid || ariaInvalid === true || ariaInvalid === "true";

  const commit = (raw: string) => {
    if (raw.trim() === "") return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) onCommit(parsed);
  };

  const shown = draft ?? String(value);

  return (
    // design-standard §7 exemption: compact schedule-of-values spreadsheet cell input
    // eslint-disable-next-line local/feature-policy
    <input
      {...inputProps}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      disabled={disabled}
      className={cn("input payment-apps-cell-input", className)}
      value={shown}
      aria-invalid={isInvalid ? true : undefined}
      onFocus={(event) => {
        setDraft(String(value));
        onFocus?.(event);
      }}
      onChange={(event) => {
        setDraft(event.target.value);
        commit(event.target.value);
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}

export type CellTextInputProps = Omit<
  ComponentProps<"input">,
  "value" | "onChange" | "type" | "defaultValue"
> & {
  value: string;
  onCommit: (next: string) => void;
};

/** Compact single-line text cell (description, unit of measure). */
export function CellTextInput({
  value,
  onCommit,
  disabled,
  className,
  ...inputProps
}: CellTextInputProps) {
  return (
    // design-standard §7 exemption: compact schedule-of-values spreadsheet cell input
    // eslint-disable-next-line local/feature-policy
    <input
      {...inputProps}
      type="text"
      disabled={disabled}
      className={cn("input payment-apps-cell-input", className)}
      value={value}
      onChange={(event) => onCommit(event.target.value)}
    />
  );
}

export type CellTextareaInputProps = Omit<
  ComponentProps<"textarea">,
  "value" | "onChange" | "defaultValue"
> & {
  value: string;
  onCommit: (next: string) => void;
};

/** Auto-expanding multi-line description cell (mirrors the invoice table editor). */
export function CellTextareaInput({
  value,
  onCommit,
  disabled,
  className,
  ...textareaProps
}: CellTextareaInputProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 28)}px`;
  }, [value]);

  return (
    // design-standard §7 exemption: compact schedule-of-values spreadsheet cell textarea
    // eslint-disable-next-line local/feature-policy
    <textarea
      {...textareaProps}
      ref={ref}
      rows={1}
      disabled={disabled}
      className={cn("input payment-apps-cell-input payment-apps-desc-textarea", className)}
      value={value}
      onChange={(event) => onCommit(event.target.value)}
    />
  );
}

export type ProgressCellInputProps = Omit<
  ComponentProps<"input">,
  "value" | "onChange" | "type" | "defaultValue"
> & {
  percent: number;
  lineQuantity: number;
  mode: "percent" | "qty";
  onCommitPercent: (nextPercent: number) => void;
  onModeHint?: (mode: "percent" | "qty") => void;
};

/**
 * Progress cell that accepts either percentage or completed quantity (No.s).
 * In `qty` mode, plain numbers are treated as completed units (converted to % of lineQuantity);
 * typing a trailing `%` (e.g. `93%`) always commits as a percentage in either mode.
 */
export function ProgressCellInput({
  percent,
  lineQuantity,
  mode,
  onCommitPercent,
  onModeHint,
  disabled,
  className,
  onFocus,
  onBlur,
  ...inputProps
}: ProgressCellInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const displayQty =
    lineQuantity > 0
      ? Math.round((percent / 100) * lineQuantity * 1000) / 1000
      : 0;
  const committedDisplay =
    mode === "qty" && lineQuantity > 0 ? String(displayQty) : String(percent);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") return;
    if (trimmed.endsWith("%")) {
      const parsed = Number(trimmed.slice(0, -1).trim());
      if (Number.isFinite(parsed)) {
        onModeHint?.("percent");
        onCommitPercent(parsed);
      }
      return;
    }
    const lower = trimmed.toLowerCase();
    if (lower.endsWith("nos") || lower.endsWith("qty")) {
      const numPart = Number(lower.replace(/(nos|qty)$/, "").trim());
      if (Number.isFinite(numPart) && lineQuantity > 0) {
        onModeHint?.("qty");
        onCommitPercent(Math.round((numPart / lineQuantity) * 10000) / 100);
      }
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    if (mode === "qty" && lineQuantity > 0) {
      onCommitPercent(Math.round((parsed / lineQuantity) * 10000) / 100);
    } else {
      onCommitPercent(parsed);
    }
  };

  return (
    // design-standard §7 exemption: compact schedule-of-values spreadsheet cell input
    // eslint-disable-next-line local/feature-policy
    <input
      {...inputProps}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      disabled={disabled}
      className={cn("input payment-apps-cell-input", className)}
      value={draft ?? committedDisplay}
      onFocus={(event) => {
        setDraft(committedDisplay);
        onFocus?.(event);
      }}
      onChange={(event) => {
        setDraft(event.target.value);
        commit(event.target.value);
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}
