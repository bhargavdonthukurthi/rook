import { useState } from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { Button, FormField, Input } from "./controls";
type BankRow = { label: string; value: string };
function parse(raw: string): BankRow[] {
  const rows = raw
    .split("\n")
    .filter((s) => s.trim())
    .map((line) => {
      const i = line.indexOf(":");
      return i < 0
        ? { label: "", value: line.trim() }
        : { label: line.slice(0, i).trim(), value: line.slice(i + 1).trim() };
    });
  return rows.length ? rows : [{ label: "", value: "" }];
}
function BankDetails({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [rows, setRows] = useState(() => parse(value));
  const [revealed, setRevealed] = useState(false);
  function update(next: BankRow[]) {
    setRows(next);
    onChange(
      next
        .filter((r) => r.label.trim() || r.value.trim())
        .map((r) =>
          r.label.trim()
            ? `${r.label.trim()}: ${r.value.trim()}`
            : r.value.trim(),
        )
        .join("\n"),
    );
  }
  return (
    <section aria-label="Bank details" className="field-stack">
      <Button variant="ghost" onClick={() => setRevealed((v) => !v)}>
        {revealed ? "Hide bank details" : "Show bank details"}
      </Button>
      {rows.map((row, i) => (
        <div key={i} className="filter-bar">
          <FormField label={`Bank field ${i + 1}`}>
            <Input
              value={row.label}
              onChange={(e) =>
                update(
                  rows.map((r, index) =>
                    index === i ? { ...r, label: e.target.value } : r,
                  ),
                )
              }
            />
          </FormField>
          <FormField label={`Bank value ${i + 1}`}>
            <Input
              type={revealed ? "text" : "password"}
              autoComplete="off"
              value={row.value}
              onChange={(e) =>
                update(
                  rows.map((r, index) =>
                    index === i ? { ...r, value: e.target.value } : r,
                  ),
                )
              }
            />
          </FormField>
          <Button
            variant="ghost"
            disabled={rows.length === 1}
            onClick={() => update(rows.filter((_, index) => index !== i))}
          >
            Remove bank field {i + 1}
          </Button>
        </div>
      ))}
      <Button
        variant="secondary"
        onClick={() =>
          setRows((previous) => [...previous, { label: "", value: "" }])
        }
      >
        Add bank field
      </Button>
    </section>
  );
}
export function RHFBankDetails<T extends FieldValues>({
  control,
  name,
}: {
  control: Control<T>;
  name: FieldPath<T>;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <>
          <BankDetails value={field.value ?? ""} onChange={field.onChange} />
          {fieldState.error && (
            <p role="alert" className="field-error">
              {fieldState.error.message}
            </p>
          )}
        </>
      )}
    />
  );
}
