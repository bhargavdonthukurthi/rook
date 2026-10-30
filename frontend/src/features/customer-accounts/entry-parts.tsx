import type { ReactNode } from "react";
import {
  Controller,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";
import {
  Button,
  ButtonGroup,
  MoneyText,
  RHFField,
  Textarea,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { canBackdate } from "../../auth/permissions";
import "./sale.css";

/** A headed block of a dialog form (Customer, Details, Items, Payment, Note). `action` sits at the end of the heading row. */
export function EntrySection({
  title,
  titleId,
  action,
  children,
}: {
  title: string;
  /** Lets a control in the section use the heading as its visible label (aria-labelledby). */
  titleId?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="entry-section">
      <div className="entry-section-head">
        <h3 id={titleId} className="entry-section-title">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Shown under the date of a sale, payment or return a cashier records: the server only accepts today's date for them. */
export const CASHIER_DATE_HINT =
  "Cashiers can only record entries dated today.";

/**
 * The date of a sale, payment or return. A cashier cannot back-date, so for them the field is disabled and keeps the
 * form's default, today in the organization's timezone, with a hint saying why. Everyone else edits it freely.
 */
export function EntryDateField<T extends FieldValues>({
  control,
  name,
  label,
}: {
  control: Control<T>;
  name: Path<T>;
  label: string;
}) {
  const { role } = useWorkspace();
  const locked = !canBackdate(role);
  return (
    <RHFField
      control={control}
      name={name}
      label={label}
      required
      hint={locked ? CASHIER_DATE_HINT : undefined}
      inputProps={{ type: "date", disabled: locked }}
    />
  );
}

export type EntryMode = "lines" | "total";

/** Segmented "Itemised | Single total" switch; the pressed button is the current mode. */
export function ModeToggle({
  label,
  value,
  onChange,
}: {
  /** Accessible name of the group, for example "Enter sale as". */
  label: string;
  value: EntryMode;
  onChange: (mode: EntryMode) => void;
}) {
  return (
    <ButtonGroup label={label}>
      <Button
        variant="secondary"
        aria-pressed={value === "lines"}
        onClick={() => onChange("lines")}
      >
        Itemised
      </Button>
      <Button
        variant="secondary"
        aria-pressed={value === "total"}
        onClick={() => onChange("total")}
      >
        Single total
      </Button>
    </ButtonGroup>
  );
}

export type SummaryRow = {
  label: string;
  minor: number;
  /** "total" is the headline figure; "due" is the balance and is highlighted while something is still owed. */
  emphasis?: "total" | "due";
};

/**
 * Live totals block: labels left, amounts right-aligned with tabular figures. When the amounts are too large to add up
 * (`unavailable`) it says so in words instead of showing a figure.
 */
export function EntrySummary({
  label,
  rows,
  currency,
  unavailable = false,
}: {
  label: string;
  rows: SummaryRow[];
  currency: string;
  unavailable?: boolean;
}) {
  if (unavailable)
    return (
      <div className="entry-summary" role="group" aria-label={label}>
        <p role="status" className="entry-summary-note">
          Check the amounts
        </p>
      </div>
    );
  return (
    <dl className="entry-summary" aria-label={label} aria-live="polite">
      {rows.map((row) => (
        <div
          key={row.label}
          className="entry-summary-row"
          data-emphasis={row.emphasis}
          data-owing={row.emphasis === "due" && row.minor > 0 ? "" : undefined}
        >
          <dt>{row.label}</dt>
          <dd>
            <MoneyText currency={currency} minor={row.minor} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The note textarea, labelled by its section heading so the text is not shown twice. */
export function NoteField<T extends FieldValues>({
  control,
  name,
  labelId,
  placeholder = "Optional",
}: {
  control: Control<T>;
  name: Path<T>;
  labelId: string;
  placeholder?: string;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Textarea
          {...field}
          value={typeof field.value === "string" ? field.value : ""}
          aria-labelledby={labelId}
          placeholder={placeholder}
        />
      )}
    />
  );
}
