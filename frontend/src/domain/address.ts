import { z } from "zod";
import {
  INDIAN_GST_STATES,
  indianStateCodeForName,
  normalizeCountryCode,
} from "./sales-tax";

export const UAE_EMIRATES = [
  "Abu Dhabi",
  "Dubai",
  "Sharjah",
  "Ajman",
  "Umm Al Quwain",
  "Ras Al Khaimah",
  "Fujairah",
] as const;

export const INDIAN_STATE_OPTIONS = Array.from(
  new Map(
    Object.entries(INDIAN_GST_STATES)
      .filter(([code]) => code !== "28")
      .map(([code, name]) => [name, { code, name }]),
  ).values(),
).sort((a, b) => a.name.localeCompare(b.name));

export type AddressComponents = {
  address_line1?: string;
  address_line2?: string;
  city?: string;
  state?: string;
  emirate?: string;
  state_code?: string;
  postal_code?: string;
  country?: string;
};

export const requiredAddressFormSchemaFields = {
  address: z.string(),
  address_line1: z.string().trim(),
  address_line2: z.string().trim(),
  city: z.string().trim(),
  state: z.string().trim(),
  state_code: z.string().trim(),
  postal_code: z.string().trim(),
  country: z.string().trim(),
};

export const addressFormSchemaFields = {
  address: z.string().default(""),
  address_line1: z.string().trim().default(""),
  address_line2: z.string().trim().default(""),
  city: z.string().trim().default(""),
  state: z.string().trim().default(""),
  state_code: z.string().trim().default(""),
  postal_code: z.string().trim().default(""),
  country: z.string().trim().default(""),
};

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strOf(obj: Record<string, unknown>, key: string, fallback = ""): string {
  const value = obj[key];
  return typeof value === "string" ? value.trim() : fallback;
}

/** Reads `meta_json.address_components` while tolerating legacy `line1`/`line2`/`emirate` keys. */
export function readAddressComponents(
  metaJson: Record<string, unknown> | null | undefined,
): AddressComponents {
  const meta = recordOf(metaJson);
  const raw = recordOf(meta.address_components);
  const state = strOf(raw, "state") || strOf(raw, "emirate");
  return {
    address_line1: strOf(raw, "address_line1") || strOf(raw, "line1"),
    address_line2: strOf(raw, "address_line2") || strOf(raw, "line2"),
    city: strOf(raw, "city"),
    state,
    emirate: strOf(raw, "emirate") || state,
    state_code: strOf(raw, "state_code") || strOf(meta, "state_code"),
    postal_code: strOf(raw, "postal_code"),
    country: normalizeCountryCode(
      strOf(raw, "country") || strOf(meta, "country"),
    ),
  };
}

/** True when any structured line/city/state/postal field carries user text (country alone does not replace legacy text). */
export function hasStructuredAddress(
  components: AddressComponents | null | undefined,
): boolean {
  if (!components) return false;
  return [
    components.address_line1,
    components.address_line2,
    components.city,
    components.state,
    components.emirate,
    components.postal_code,
  ].some((value) => Boolean(value?.trim()));
}

/** Enforces that secondary structured fields cannot replace a legacy address without Address line 1. */
export function validateStructuredAddress(
  value: AddressComponents,
  ctx: z.RefinementCtx,
): void {
  if (
    !value.address_line1?.trim() &&
    [
      value.address_line2,
      value.city,
      value.state,
      value.emirate,
      value.postal_code,
    ].some((part) => Boolean(part?.trim()))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["address_line1"],
      message:
        "Enter the first address line to complete the structured address, or clear the structured fields to keep the existing printable address",
    });
  }
}

/** Splits a multi-line address into trimmed non-empty display lines. */
export function splitAddressLines(address: unknown): string[] {
  if (typeof address !== "string") return [];
  return address
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Formats a printable multi-line address (`\n`-separated) from structured components, or preserves `fallbackAddress`. */
export function formatPrintableAddress(
  components: AddressComponents,
  fallbackAddress = "",
): string {
  if (!hasStructuredAddress(components)) {
    return fallbackAddress.trim();
  }
  const line1 = components.address_line1?.trim() ?? "";
  const line2Raw = components.address_line2?.trim() ?? "";
  const line2 = line2Raw && line2Raw !== line1 ? line2Raw : "";
  const city = components.city?.trim() ?? "";
  const stateRaw = (components.state ?? components.emirate ?? "").trim();
  const state =
    stateRaw && stateRaw.toLowerCase() === city.toLowerCase() ? "" : stateRaw;
  const postal = components.postal_code?.trim() ?? "";
  const cityState = [city, state].filter(Boolean).join(", ");
  const locality = [cityState, postal].filter(Boolean).join(" ");
  const country = components.country?.trim()
    ? normalizeCountryCode(components.country)
    : "";

  return [line1, line2, locality, country].filter(Boolean).join("\n");
}

/** Collapses a multi-line address into a single comma-separated string for dense table cells and CSV rows. */
export function formatSingleLineAddress(address: unknown): string {
  return splitAddressLines(address).join(", ");
}

/** Merges structured address components into `meta_json.address_components` without clobbering unknown keys. */
export function mergeAddressMeta(
  existingMeta: Record<string, unknown> | null | undefined,
  components: AddressComponents,
  fallbackAddress = "",
  options: { stateKey?: "state" | "emirate" } = {},
): { address: string; meta_json: Record<string, unknown> } {
  const baseMeta = recordOf(existingMeta);
  const existingComponents = recordOf(baseMeta.address_components);
  const normalizedCountry = components.country?.trim()
    ? normalizeCountryCode(components.country)
    : "";
  const resolvedState = (components.state ?? components.emirate ?? "").trim();
  const stateCode =
    normalizedCountry === "IN"
      ? components.state_code?.trim() || indianStateCodeForName(resolvedState)
      : normalizedCountry === "AE"
        ? ""
        : (components.state_code?.trim() ?? "");

  const nextComponents: Record<string, unknown> = { ...existingComponents };
  const stateProp = options.stateKey ?? "state";
  const setOrClear = (key: string, val: string | undefined) => {
    if (val === undefined) return;
    const trimmed = val.trim();
    if (trimmed) {
      nextComponents[key] = trimmed;
    } else if (key in nextComponents) {
      nextComponents[key] = "";
    }
  };
  const entries: Record<string, string | undefined> = {
    address_line1: components.address_line1,
    address_line2: components.address_line2,
    city: components.city,
    [stateProp]: resolvedState,
    postal_code: components.postal_code,
    country: normalizedCountry,
  };
  for (const [key, val] of Object.entries(entries)) {
    setOrClear(key, val);
  }
  if (stateProp === "emirate") {
    setOrClear("state", resolvedState);
  }
  if (stateCode) {
    nextComponents.state_code = stateCode;
  } else if ("state_code" in nextComponents) {
    nextComponents.state_code = "";
  }

  const nextMeta: Record<string, unknown> = {
    ...baseMeta,
  };
  if (Object.keys(nextComponents).length > 0) {
    nextMeta.address_components = nextComponents;
  }
  if (normalizedCountry) {
    nextMeta.country = normalizedCountry;
  }
  if (stateCode || normalizedCountry === "IN" || (normalizedCountry === "AE" && "state_code" in baseMeta)) {
    nextMeta.state_code = stateCode;
  }

  const address = formatPrintableAddress(
    {
      ...components,
      state: resolvedState,
      country: normalizedCountry,
    },
    fallbackAddress,
  );

  return { address, meta_json: nextMeta };
}
