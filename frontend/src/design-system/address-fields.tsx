import type { Control, FieldValues, Path, PathValue, UseFormSetValue } from "react-hook-form";
import { RHFField, RHFTextarea } from "./controls";
import { RHFSelect } from "./select";
import { COUNTRY_OPTIONS } from "../domain/countries";
import {
  INDIAN_STATE_OPTIONS,
  UAE_EMIRATES,
  hasStructuredAddress,
} from "../domain/address";
import {
  indianStateCodeForName,
  normalizeCountryCode,
  regionFieldLabel,
  taxJurisdictionForCountry,
} from "../domain/sales-tax";

export type RHFAddressFieldsProps<TFieldValues extends FieldValues> = {
  control: Control<TFieldValues>;
  values: Record<string, unknown>;
  setValue?: UseFormSetValue<TFieldValues>;
  disabled?: boolean;
  /** Name of the state/emirate form field (defaults to "state"; profile uses "emirate"). */
  stateFieldName?: Path<TFieldValues>;
  /** Fallback country code when the form's country field is empty. */
  defaultCountry?: string;
  /** Hide the Country selector when the parent form already renders its own Country field. */
  hideCountry?: boolean;
};

function textValue(values: Record<string, unknown>, key: string): string {
  const v = values[key];
  return typeof v === "string" ? v : "";
}

export function RHFAddressFields<TFieldValues extends FieldValues>({
  control,
  values,
  setValue,
  disabled = false,
  stateFieldName = "state" as Path<TFieldValues>,
  defaultCountry = "",
  hideCountry = false,
}: RHFAddressFieldsProps<TFieldValues>) {
  const address = textValue(values, "address");
  const line1 = textValue(values, "address_line1");
  const line2 = textValue(values, "address_line2");
  const city = textValue(values, "city");
  const stateValue = textValue(values, stateFieldName);
  const postalCode = textValue(values, "postal_code");
  const countryValue = normalizeCountryCode(
    textValue(values, "country") || defaultCountry,
  );

  const structuredAddress = hasStructuredAddress({
    address_line1: line1,
    address_line2: line2,
    city,
    state: stateValue,
    postal_code: postalCode,
  });

  const jurisdiction = taxJurisdictionForCountry(countryValue);
  const isUae = jurisdiction === "uae";
  const isIndia = jurisdiction === "india";
  const stateLabel = regionFieldLabel(jurisdiction);

  const countryOptions = COUNTRY_OPTIONS.some(
    (option) => option.value === countryValue,
  )
    ? COUNTRY_OPTIONS
    : [
        ...COUNTRY_OPTIONS,
        {
          value: countryValue,
          label: countryValue || "Select country",
        },
      ];

  return (
    <div className="space-y-4">
      {!structuredAddress && address && (
        <RHFTextarea
          control={control}
          name={"address" as Path<TFieldValues>}
          label="Existing printable address"
          inputProps={{ rows: 3, autoComplete: "street-address", disabled }}
        />
      )}

      {structuredAddress && address && (
        <details>
          <summary>Previous printable address</summary>
          <p className="whitespace-pre-line">{address}</p>
        </details>
      )}

      {structuredAddress && address && (
        <p className="text-secondary">
          Saving replaces the printable address with the structured details below.
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <RHFField
          control={control}
          name={"address_line1" as Path<TFieldValues>}
          label="Address line 1"
          inputProps={{
            autoComplete: "address-line1",
            placeholder: "Building, street or office",
            disabled,
          }}
        />
        <RHFField
          control={control}
          name={"address_line2" as Path<TFieldValues>}
          label="Address line 2"
          inputProps={{
            autoComplete: "address-line2",
            placeholder: "Area or district (optional)",
            disabled,
          }}
        />
        <RHFField
          control={control}
          name={"city" as Path<TFieldValues>}
          label="City"
          inputProps={{
            autoComplete: "address-level2",
            placeholder: "City",
            disabled,
          }}
        />

        {isUae ? (
          <RHFSelect
            control={control}
            name={stateFieldName}
            label={stateLabel}
            disabled={disabled}
            options={[
              { value: "", label: "Select emirate" },
              ...UAE_EMIRATES.map((name) => ({ value: name, label: name })),
              ...(!UAE_EMIRATES.includes(
                stateValue as (typeof UAE_EMIRATES)[number],
              ) && stateValue
                ? [{ value: stateValue, label: stateValue }]
                : []),
            ]}
          />
        ) : isIndia ? (
          <RHFSelect
            control={control}
            name={stateFieldName}
            label={stateLabel}
            disabled={disabled}
            onValueChange={(stateName) => {
              const code = indianStateCodeForName(stateName);
              if (code && setValue) {
                setValue(
                  "state_code" as Path<TFieldValues>,
                  code as PathValue<TFieldValues, Path<TFieldValues>>,
                  { shouldDirty: true },
                );
              }
            }}
            options={[
              { value: "", label: "Select state / UT" },
              ...INDIAN_STATE_OPTIONS.map((st) => ({
                value: st.name,
                label: `${st.name} (${st.code})`,
              })),
              ...(!INDIAN_STATE_OPTIONS.some((st) => st.name === stateValue) &&
              stateValue
                ? [{ value: stateValue, label: stateValue }]
                : []),
            ]}
          />
        ) : (
          <RHFField
            control={control}
            name={stateFieldName}
            label={stateLabel}
            inputProps={{
              autoComplete: "address-level1",
              placeholder: "State or region",
              disabled,
            }}
          />
        )}

        <RHFField
          control={control}
          name={"postal_code" as Path<TFieldValues>}
          label={isIndia ? "PIN / Postal code" : "Postal code"}
          hint={
            isIndia
              ? "6-digit Indian PIN code."
              : isUae
                ? "Optional; P.O. Box or postal code."
                : "Optional; leave blank if the address has no postal code."
          }
          inputProps={{
            autoComplete: "postal-code",
            placeholder: isIndia ? "e.g. 560001" : undefined,
            disabled,
          }}
        />

        {!hideCountry && (
          <RHFSelect
            control={control}
            name={"country" as Path<TFieldValues>}
            label="Country"
            disabled={disabled}
            options={countryOptions}
          />
        )}
      </div>
    </div>
  );
}
