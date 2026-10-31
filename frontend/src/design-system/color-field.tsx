import { useId, useState, type CSSProperties, type Ref } from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { Check, TriangleAlert } from "lucide-react";
import { Button, Input } from "./controls";
import { contrastLevel, normalizeHex, readableInk } from "../domain/color";

/** Document accent swatches offered by default. User-facing colour data, not theme colours. */
export const DEFAULT_COLOR_SWATCHES: readonly string[] = [
  "#0F766E",
  "#1E3A8A",
  "#B45309",
  "#BE123C",
  "#6B21A8",
  "#047857",
  "#334155",
  "#18181B",
];

export const COLOR_FIELD_INVALID_TEXT = "Enter a colour like #1A73E8";
export const COLOR_CONTRAST_GOOD_TEXT = "Good contrast on white";
export const COLOR_CONTRAST_LOW_TEXT =
  "Low contrast on white: titles may be hard to read";

export type ColorFieldProps = {
  label: string;
  /** `#RRGGBB`. Legacy `RRGGBB` and `#RGB` display normalised; anything else (a colour name) is shown as it is. */
  value: string;
  /** Only ever called with an uppercase `#RRGGBB`. */
  onChange: (value: string) => void;
  swatches?: readonly string[];
  hint?: string;
  error?: string;
  disabled?: boolean;
  id?: string;
  name?: string;
  /** Called when focus leaves the hex text field (react-hook-form `touched`). */
  onBlur?: () => void;
  /** Reaches the hex text field. */
  ref?: Ref<HTMLInputElement>;
};

/** What the user is typing, and the value it was started against: an outside change to the value drops stale text. */
type Draft = { text: string; base: string };

/**
 * Colour picker for user data (document accent, brand): swatches, the browser's colour control and a hex field.
 * The hex field keeps what the user types and only reports valid colours, so a half-typed value never reaches the form.
 * The chosen colour is applied through the `--swatch` custom property; no colour is written in CSS.
 */
export function ColorField({
  label,
  value,
  onChange,
  swatches = DEFAULT_COLOR_SWATCHES,
  hint,
  error,
  disabled,
  id: explicitId,
  name,
  onBlur,
  ref,
}: ColorFieldProps) {
  const generatedId = useId();
  const id = explicitId ?? generatedId;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const draftErrorId = `${id}-draft-error`;
  const contrastId = `${id}-contrast`;

  const current = normalizeHex(value);
  const base = current ?? value;
  const [draftState, setDraftState] = useState<Draft | null>(null);
  const draft = draftState && draftState.base === base ? draftState.text : null;
  const draftHex = draft === null ? null : normalizeHex(draft);
  const draftInvalid = draft !== null && draftHex === null;
  const shown = draft ?? current ?? value;
  const effective = draftHex ?? current;
  // While the text is not a colour the hint would describe the old one next to an error, so it waits.
  const level = effective && !draftInvalid ? contrastLevel(effective) : null;

  const options = swatches.flatMap((swatch) => {
    const hex = normalizeHex(swatch);
    return hex ? [hex] : [];
  });

  const pick = (hex: string) => {
    setDraftState(null);
    if (hex !== current) onChange(hex);
  };
  /** Blur and Enter: settle a valid draft to `#RRGGBB`; an invalid one stays on screen with its error. */
  const settle = () => {
    if (draft === null || draftHex === null) return;
    setDraftState(null);
    if (draftHex !== current) onChange(draftHex);
  };

  const describedBy =
    [
      hint && hintId,
      error && errorId,
      draftInvalid && draftErrorId,
      level && contrastId,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  const groupDescribedBy =
    [hint && hintId, error && errorId].filter(Boolean).join(" ") || undefined;

  return (
    <fieldset
      id={id}
      className="color-field"
      disabled={disabled}
      aria-describedby={groupDescribedBy}
    >
      <legend className="field-label">{label}</legend>
      <div className="color-field-swatches">
        {options.map((hex) => {
          const selected = hex === effective;
          return (
            <Button
              key={hex}
              variant="ghost"
              className="color-field-swatch"
              title={hex}
              aria-label={hex}
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => pick(hex)}
              style={
                {
                  "--swatch": hex,
                  "--swatch-ink": readableInk(hex),
                } as CSSProperties
              }
            >
              {selected && <Check aria-hidden="true" />}
            </Button>
          );
        })}
      </div>
      <div className="color-field-controls">
        <Input
          type="color"
          className="color-field-picker"
          aria-label={`${label} colour picker`}
          // A colour control cannot hold text; a colour name or an empty value shows black until the user picks.
          value={effective ?? "#000000"}
          disabled={disabled}
          onChange={(event) => {
            const hex = normalizeHex(event.target.value);
            if (hex) pick(hex);
          }}
        />
        <Input
          ref={ref}
          type="text"
          name={name}
          id={`${id}-hex`}
          className="color-field-hex"
          aria-label={`${label} hex code`}
          placeholder="#1A73E8"
          autoComplete="off"
          spellCheck={false}
          value={shown}
          disabled={disabled}
          aria-invalid={error || draftInvalid ? true : undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            const text = event.target.value;
            const hex = normalizeHex(text);
            // A complete six-digit colour is reported as it is typed; a three-digit one waits for blur or Enter,
            // because "#1A7" is usually the start of "#1A73E8".
            const complete =
              hex !== null && /^#?[\da-f]{6}$/i.test(text.trim());
            if (complete && hex !== current) onChange(hex);
            setDraftState({ text, base: complete ? hex : base });
          }}
          onBlur={() => {
            settle();
            onBlur?.();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && draft !== null) {
              event.preventDefault();
              event.stopPropagation();
              setDraftState(null);
            } else if (event.key === "Enter" && draft !== null) {
              // Never submit a form over text that is not a colour.
              if (draftHex === null) event.preventDefault();
              else settle();
            }
          }}
        />
      </div>
      <p
        id={contrastId}
        className="color-field-contrast"
        data-level={level ?? undefined}
        role="status"
        hidden={!level}
      >
        {level &&
          (level === "good" ? (
            <>
              <Check aria-hidden="true" />
              {COLOR_CONTRAST_GOOD_TEXT}
            </>
          ) : (
            <>
              <TriangleAlert aria-hidden="true" />
              {COLOR_CONTRAST_LOW_TEXT}
            </>
          ))}
      </p>
      {hint && (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      )}
      {draftInvalid && (
        <p id={draftErrorId} className="field-error">
          {COLOR_FIELD_INVALID_TEXT}
        </p>
      )}
      {error && (
        <p id={errorId} className="field-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}

export type RHFColorFieldProps<T extends FieldValues> = {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  hint?: string;
  disabled?: boolean;
  swatches?: readonly string[];
  onValueChange?: (value: string) => void;
};

/** Colour field bound to a `string` form value (`#RRGGBB`, or a legacy value until the user edits it). */
export function RHFColorField<T extends FieldValues>({
  control,
  name,
  label,
  hint,
  disabled,
  swatches,
  onValueChange,
}: RHFColorFieldProps<T>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <ColorField
          label={label}
          hint={hint}
          swatches={swatches}
          name={field.name}
          ref={field.ref}
          onBlur={field.onBlur}
          disabled={disabled ?? field.disabled}
          value={typeof field.value === "string" ? field.value : ""}
          error={fieldState.error?.message}
          onChange={(next) => {
            field.onChange(next);
            onValueChange?.(next);
          }}
        />
      )}
    />
  );
}
