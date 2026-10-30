import { Plus, Trash2 } from "lucide-react";
import {
  Controller,
  useFieldArray,
  useWatch,
  type Control,
  type FieldErrors,
  type FieldValues,
  type Path,
  type UseFormGetValues,
  type UseFormSetValue,
} from "react-hook-form";
import {
  Button,
  IconButton,
  MoneyInput,
  MoneyText,
  QuantityInput,
} from "../../design-system";
import { ItemPicker } from "../price-book/item-picker";
import { emptyLine, lineAmountMinor, type DraftLine } from "./model";

type LinesForm = FieldValues & {
  lines: DraftLine[];
  amount_minor: number | null;
  mode: "lines" | "total";
};

type LineError = {
  description?: { message?: string };
  quantity_milli?: { message?: string };
  unit_price_minor?: { message?: string };
};

/**
 * Itemised lines for a sale or return: item picker (free text always allowed), quantity in thousandths, unit price
 * and the computed amount. Row names carry the line number so each control has a distinct accessible name.
 */
export function LineFields<T extends LinesForm>({
  control,
  setValue,
  getValues,
  errors,
  currency,
  disabled,
}: {
  control: Control<T>;
  setValue: UseFormSetValue<T>;
  getValues: UseFormGetValues<T>;
  errors: FieldErrors<T>;
  currency: string;
  disabled?: boolean;
}) {
  const { fields, append, remove } = useFieldArray({
    control,
    name: "lines" as never,
  });
  const lines = useWatch({ control, name: "lines" as Path<T> }) as
    | DraftLine[]
    | undefined;
  const lineErrors = (errors as FieldErrors<LinesForm>).lines as
    | (LineError | undefined)[]
    | { message?: string }
    | undefined;
  const rowErrors = Array.isArray(lineErrors) ? lineErrors : [];
  const listError =
    !Array.isArray(lineErrors) && lineErrors?.message
      ? lineErrors.message
      : "";
  return (
    <div className="field-stack">
      <ul className="field-stack" aria-label="Lines">
        {fields.map((field, index) => {
          const line: DraftLine = lines?.[index] ?? emptyLine();
          const number = index + 1;
          const error = rowErrors[index];
          return (
            <li
              key={field.id}
              className="grid grid-cols-1 gap-2 sm:grid-cols-[3fr_1fr_1.4fr_1.2fr_auto] sm:items-start"
            >
              <div className="field-stack">
                <ItemPicker
                  label={`Item ${number} description`}
                  value={line.description}
                  disabled={disabled}
                  onTextChange={(textValue) => {
                    // setValue keeps the row's key stable (useFieldArray.update would remount it per keystroke).
                    const at = (name: string) =>
                      `lines.${index}.${name}` as Path<T>;
                    setValue(at("description"), textValue as never, {
                      shouldDirty: true,
                    });
                    // Read the form (not this render's copy): a picker may report the picked name right after onPick.
                    const picked = getValues(at("picked_name")) as unknown;
                    if (textValue !== picked)
                      setValue(at("item_id"), null as never);
                  }}
                  onPick={(item) => {
                    const at = (name: string) =>
                      `lines.${index}.${name}` as Path<T>;
                    const options = { shouldDirty: true };
                    setValue(at("description"), item.name as never, options);
                    setValue(at("item_id"), item.id as never, options);
                    setValue(at("picked_name"), item.name as never, options);
                    setValue(
                      at("unit_price_minor"),
                      item.price_minor as never,
                      options,
                    );
                    if (line.quantity_milli === null)
                      setValue(at("quantity_milli"), 1000 as never, options);
                  }}
                />
                {error?.description?.message && (
                  <p className="field-error">{error.description.message}</p>
                )}
              </div>
              <div className="field-stack">
                <Controller
                  control={control}
                  name={`lines.${index}.quantity_milli` as Path<T>}
                  render={({ field: f }) => (
                    <QuantityInput
                      aria-label={`Item ${number} quantity`}
                      name={f.name}
                      ref={f.ref}
                      onBlur={f.onBlur}
                      disabled={disabled}
                      invalid={!!error?.quantity_milli}
                      value={typeof f.value === "number" ? f.value : null}
                      onChange={f.onChange}
                    />
                  )}
                />
                {error?.quantity_milli?.message && (
                  <p className="field-error">{error.quantity_milli.message}</p>
                )}
              </div>
              <div className="field-stack">
                <Controller
                  control={control}
                  name={`lines.${index}.unit_price_minor` as Path<T>}
                  render={({ field: f }) => (
                    <MoneyInput
                      aria-label={`Item ${number} unit price`}
                      name={f.name}
                      ref={f.ref}
                      onBlur={f.onBlur}
                      disabled={disabled}
                      currency={currency}
                      invalid={!!error?.unit_price_minor}
                      value={typeof f.value === "number" ? f.value : null}
                      onChange={f.onChange}
                    />
                  )}
                />
                {error?.unit_price_minor?.message && (
                  <p className="field-error">{error.unit_price_minor.message}</p>
                )}
              </div>
              <p
                className="text-secondary sm:text-right"
                aria-label={`Item ${number} amount`}
              >
                <MoneyText
                  currency={currency}
                  minor={lineAmountMinor(
                    line.quantity_milli,
                    line.unit_price_minor,
                  )}
                />
              </p>
              <IconButton
                label={`Remove item ${number}`}
                variant="ghost"
                disabled={disabled || fields.length === 1}
                onClick={() => remove(index)}
              >
                <Trash2 aria-hidden="true" />
              </IconButton>
            </li>
          );
        })}
      </ul>
      {listError && <p className="field-error">{listError}</p>}
      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => append(emptyLine() as never)}
        >
          <Plus aria-hidden="true" />
          Add line
        </Button>
      </div>
    </div>
  );
}
