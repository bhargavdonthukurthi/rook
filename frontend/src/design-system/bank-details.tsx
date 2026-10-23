import { useState } from "react";
import {
  Controller,
  type Control,
  type FieldPath,
  type FieldValues,
} from "react-hook-form";
import { Button, Input } from "./controls";
import { Eye, EyeOff, Plus, Trash2 } from "lucide-react";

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

export function BankDetails({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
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
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Bank & Wire Details
        </span>
        <button
          type="button"
          disabled={disabled}
          aria-label={revealed ? "Mask bank details" : "Show bank details"}
          onClick={() => setRevealed((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          {revealed ? (
            <>
              <EyeOff className="h-3.5 w-3.5" />
              <span>Mask bank details</span>
            </>
          ) : (
            <>
              <Eye className="h-3.5 w-3.5" />
              <span>Show bank details</span>
            </>
          )}
        </button>
      </div>

      <div className="space-y-2">
        {rows.map((row, i) => (
          <div key={i} className="flex items-center gap-2">
            <div className="w-2/5">
              <Input
                disabled={disabled}
                placeholder="e.g. Account Name"
                aria-label={`Bank field ${i + 1} name`}
                value={row.label}
                onChange={(e) =>
                  update(
                    rows.map((r, index) =>
                      index === i ? { ...r, label: e.target.value } : r,
                    ),
                  )
                }
              />
            </div>
            <div className="flex-1">
              <Input
                disabled={disabled}
                placeholder="e.g. IBAN or Number"
                type={revealed ? "text" : "password"}
                autoComplete="off"
                aria-label={`Bank value ${i + 1}`}
                value={row.value}
                onChange={(e) =>
                  update(
                    rows.map((r, index) =>
                      index === i ? { ...r, value: e.target.value } : r,
                    ),
                  )
                }
              />
            </div>
            <button
              type="button"
              disabled={disabled || rows.length <= 1}
              aria-label={`Remove bank field ${i + 1}`}
              onClick={() => update(rows.filter((_, index) => index !== i))}
              className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={disabled}
        onClick={() =>
          setRows((previous) => [...previous, { label: "", value: "" }])
        }
        className="w-full text-xs h-7 gap-1"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>Add bank field</span>
      </Button>
    </div>
  );
}

export function RHFBankDetails<T extends FieldValues>({
  control,
  name,
  disabled = false,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <>
          <BankDetails
            value={field.value ?? ""}
            onChange={field.onChange}
            disabled={disabled}
          />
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
