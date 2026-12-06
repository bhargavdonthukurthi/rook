import { splitAddressLines } from "../../../domain/address";
import type {
  BrandConfig,
  CompanyHeaderBlock,
  HeaderAlign,
  HeaderColor,
  HeaderLogoPosition,
  HeaderSize,
  HeaderSlotEntry,
  HeaderSlots,
  TextStyle,
} from "./types/template-schema";

/**
 * The company header as data: which organization field fills each element, which elements are switched on, and the
 * concrete size, colour and position the dropdown values mean. The PDF (`schema-to-pdf.ts`) and the editor canvas both
 * read the header from here, so what the canvas shows is what the PDF prints. Pure: no React, no fetching, and it never
 * invents a value (a field the organization has not set stays empty).
 */

/** What the header needs from the organization record (an `Organization` fits). */
type OrganizationRecord = object | null | undefined;

/** The brand settings the header reads: its show switches and the tax / registration label text. */
export type HeaderBrand = Pick<
  BrandConfig,
  | "showLogo"
  | "showArabicName"
  | "showTagline"
  | "showContactDetails"
  | "showTrn"
  | "showCrn"
  | "trnLabel"
  | "crnLabel"
>;

export type HeaderSettings = NonNullable<CompanyHeaderBlock["settings"]>;

/* ------------------------------------------------------------------ sizes */

/** Point sizes behind the Small / Medium / Large dropdowns. Medium is the original look. */
export const HEADER_SIZES = {
  name: { small: 11, medium: 14, large: 18 },
  detail: { small: 8, medium: 9, large: 11 },
  logo: {
    small: { width: 56, height: 28 },
    medium: { width: 80, height: 40 },
    large: { width: 120, height: 60 },
  },
} as const satisfies {
  name: Record<HeaderSize, number>;
  detail: Record<HeaderSize, number>;
  logo: Record<HeaderSize, { width: number; height: number }>;
};

const MM_TO_PT = 72 / 25.4;

/** Concrete numbers for a header look. Sizes are design sizes in points (the engine scales them by the base font size). */
export interface ResolvedHeaderStyle {
  align: HeaderAlign;
  nameSizePt: number;
  detailSizePt: number;
  color: HeaderColor;
  logoPosition: HeaderLogoPosition;
  logoMaxWidthPt: number;
  logoMaxHeightPt: number;
  /** How far the header moves down from the top margin. */
  offsetTopPt: number;
}

/** The look of a header whose settings say nothing about it: the original engine header. */
export const DEFAULT_HEADER_STYLE: ResolvedHeaderStyle = {
  align: "left",
  nameSizePt: HEADER_SIZES.name.medium,
  detailSizePt: HEADER_SIZES.detail.medium,
  color: "accent",
  logoPosition: "above",
  logoMaxWidthPt: HEADER_SIZES.logo.medium.width,
  logoMaxHeightPt: HEADER_SIZES.logo.medium.height,
  offsetTopPt: 0,
};

/** The dropdown values as concrete numbers; absent values resolve to the default look. */
export function resolveHeaderStyle(
  settings: HeaderSettings | null | undefined,
): ResolvedHeaderStyle {
  const s = settings ?? {};
  const logo = HEADER_SIZES.logo[s.logoSize ?? "medium"];
  const offsetMm =
    typeof s.offsetTopMm === "number" && Number.isFinite(s.offsetTopMm)
      ? Math.max(0, s.offsetTopMm)
      : 0;
  return {
    align: s.align ?? DEFAULT_HEADER_STYLE.align,
    nameSizePt: HEADER_SIZES.name[s.nameSize ?? "medium"],
    detailSizePt: HEADER_SIZES.detail[s.detailSize ?? "medium"],
    color: s.color ?? DEFAULT_HEADER_STYLE.color,
    logoPosition: s.logoPosition ?? DEFAULT_HEADER_STYLE.logoPosition,
    logoMaxWidthPt: logo.width,
    logoMaxHeightPt: logo.height,
    offsetTopPt: offsetMm * MM_TO_PT,
  };
}

/** True when the settings choose any look at all (a header with none is drawn exactly as before). */
export function hasHeaderStyle(
  settings: HeaderSettings | null | undefined,
): boolean {
  const s = settings;
  return (
    !!s &&
    (s.align !== undefined ||
      s.nameSize !== undefined ||
      s.detailSize !== undefined ||
      s.color !== undefined ||
      s.logoPosition !== undefined ||
      s.logoSize !== undefined ||
      s.offsetTopMm !== undefined)
  );
}

/* ----------------------------------------------------------------- fields */

export type HeaderElement =
  | "logo"
  | "name"
  | "arabicName"
  | "tagline"
  | "address"
  | "email"
  | "phone"
  | "taxId"
  | "registrationNumber";

/** Where each header element comes from, for the editor "Where this comes from" and "Not set" hints. */
export const HEADER_FIELD_SOURCES: Record<
  HeaderElement,
  { field: string; label: string }
> = {
  logo: { field: "logo_url", label: "Logo" },
  name: { field: "name", label: "Company name" },
  arabicName: { field: "name_arabic", label: "Arabic name" },
  tagline: { field: "tagline", label: "Tagline" },
  address: { field: "address", label: "Address" },
  email: { field: "email", label: "Email" },
  phone: { field: "phone", label: "Phone" },
  taxId: { field: "tax_id", label: "Tax registration number" },
  registrationNumber: {
    field: "registration_number",
    label: "Registration number",
  },
};

export interface ResolvedHeader {
  /** The organization logo file reference when the logo is switched on and set; the picture itself is loaded elsewhere. */
  logoUrl: string | null;
  /** The company name, as the organization holds it. It is always printed. */
  name: string;
  /** Empty when switched off or not set. The same holds for every field below. */
  arabicName: string;
  tagline: string;
  /** Address, email and phone, in that order, each only when set. Empty when contact details are switched off. */
  contactLines: string[];
  /** "TRN: 123..." (the label is `brand.trnLabel` without a trailing colon). */
  taxLine: string;
  /** "CR: 123..." (the label is `brand.crnLabel` without a trailing colon). */
  regLine: string;
  /** Whether the logo switch is on (a logo may still be missing: see `logoUrl`). */
  showLogo: boolean;
  style: ResolvedHeaderStyle;
}

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const labelled = (label: string, value: string): string =>
  value ? `${label.replace(/:?\s*$/, "")}: ${value}` : "";

/**
 * The header of a document: each element from its organization field (the same fields and trimming the PDF has always
 * used), gated by the header block own switch with the brand switch as the fallback.
 */
export function resolveHeader(input: {
  organization: OrganizationRecord;
  settings?: HeaderSettings | null;
  brand: HeaderBrand;
}): ResolvedHeader {
  const { brand } = input;
  const org = (input.organization ?? {}) as Record<string, unknown>;
  const flags = input.settings ?? {};
  const showLogo = flags.showLogo ?? brand.showLogo;
  const showContact = flags.showContactDetails ?? brand.showContactDetails;
  const showTrn = flags.showTrn ?? brand.showTrn;
  const showCrn = flags.showCrn ?? brand.showCrn;
  const showArabic = flags.showArabicName ?? brand.showArabicName;
  const showTagline = flags.showTagline ?? brand.showTagline;
  return {
    logoUrl: showLogo ? str(org.logo_url) || null : null,
    name: typeof org.name === "string" ? org.name : "",
    arabicName: showArabic ? str(org.name_arabic) : "",
    tagline: showTagline ? str(org.tagline) : "",
    contactLines: showContact
      ? [...splitAddressLines(org.address), str(org.email), str(org.phone)].filter(
          Boolean,
        )
      : [],
    taxLine: showTrn ? labelled(brand.trnLabel, str(org.tax_id)) : "",
    regLine: showCrn
      ? labelled(brand.crnLabel, str(org.registration_number))
      : "",
    showLogo,
    style: resolveHeaderStyle(flags),
  };
}

/**
 * The detail lines under the company name, in the order the PDF prints them: Arabic name, address, email, phone,
 * tagline, tax line, registration line. Empty ones are left out.
 */
export function headerDetailLines(header: ResolvedHeader): string[] {
  return [
    header.arabicName,
    ...header.contactLines,
    header.tagline,
    header.taxLine,
    header.regLine,
  ].filter(Boolean);
}

/* ------------------------------------------------------------------ 3-slot */

export type HeaderSlotKey = "start" | "middle" | "end";

export interface ResolvedHeaderSlotItem {
  kind: HeaderSlotEntry["kind"];
  /** Non-empty lines for text/field items; empty for `logo`. */
  lines: string[];
  logoUrl: string | null;
  /** True when the logo item is enabled even if `logoUrl` is null (for canvas placeholder). */
  showLogoPlaceholder?: boolean;
  isArabic?: boolean;
  /** The typography of a `text` item. */
  textStyle?: TextStyle;
}

export interface ResolvedHeaderSlots {
  start: ResolvedHeaderSlotItem[];
  middle: ResolvedHeaderSlotItem[];
  end: ResolvedHeaderSlotItem[];
  /** Column widths in percent `[start, middle, end]`. `0` means the slot is collapsed. */
  widthsPct: [number, number, number];
  style: ResolvedHeaderStyle;
}

/**
 * Seeds a 3-slot layout from existing Standard header switches when switching to `"slots"` mode for the first time.
 */
export function seedHeaderSlots(
  settings: HeaderSettings | null | undefined,
  brand: HeaderBrand,
): HeaderSlots {
  const flags = settings ?? {};
  const showLogo = flags.showLogo ?? brand.showLogo;
  const showArabic = flags.showArabicName ?? brand.showArabicName;
  const showTagline = flags.showTagline ?? brand.showTagline;
  const showContact = flags.showContactDetails ?? brand.showContactDetails;
  const showTrn = flags.showTrn ?? brand.showTrn;
  const showCrn = flags.showCrn ?? brand.showCrn;

  const start: HeaderSlotEntry[] = showLogo ? [{ kind: "logo" }] : [];
  const end: HeaderSlotEntry[] = [{ kind: "name" }];
  if (showArabic) end.push({ kind: "arabic_name" });
  if (showTagline) end.push({ kind: "tagline" });
  if (showContact) end.push({ kind: "contact" });
  if (showTrn) end.push({ kind: "trn" });
  if (showCrn) end.push({ kind: "crn" });

  return { start, middle: [], end };
}

function resolveSlotList(
  entries: HeaderSlotEntry[],
  org: Record<string, unknown>,
  brand: HeaderBrand,
  resolveText?: (raw: string) => string,
): ResolvedHeaderSlotItem[] {
  const out: ResolvedHeaderSlotItem[] = [];
  for (const entry of entries) {
    switch (entry.kind) {
      case "logo": {
        const logoUrl = str(org.logo_url) || null;
        out.push({
          kind: "logo",
          lines: [],
          logoUrl,
          showLogoPlaceholder: true,
        });
        break;
      }
      case "name": {
        const name = typeof org.name === "string" ? org.name : "";
        if (name) out.push({ kind: "name", lines: [name], logoUrl: null });
        break;
      }
      case "arabic_name": {
        const arabic = str(org.name_arabic);
        if (arabic) {
          out.push({
            kind: "arabic_name",
            lines: [arabic],
            logoUrl: null,
            isArabic: true,
          });
        }
        break;
      }
      case "tagline": {
        const tagline = str(org.tagline);
        if (tagline) out.push({ kind: "tagline", lines: [tagline], logoUrl: null });
        break;
      }
      case "contact": {
        const lines = [
          ...splitAddressLines(org.address),
          str(org.email),
          str(org.phone),
        ].filter(Boolean);
        if (lines.length > 0) {
          out.push({ kind: "contact", lines, logoUrl: null });
        }
        break;
      }
      case "trn": {
        const taxLine = labelled(brand.trnLabel, str(org.tax_id));
        if (taxLine) out.push({ kind: "trn", lines: [taxLine], logoUrl: null });
        break;
      }
      case "crn": {
        const regLine = labelled(brand.crnLabel, str(org.registration_number));
        if (regLine) out.push({ kind: "crn", lines: [regLine], logoUrl: null });
        break;
      }
      case "text": {
        const raw = entry.text ?? "";
        const resolved = resolveText ? resolveText(raw) : raw;
        const lines = resolved
          .split(/\r?\n/)
          .map((l) => l.trimEnd())
          .filter((l) => l.trim().length > 0);
        if (lines.length > 0) {
          out.push({
            kind: "text",
            lines,
            logoUrl: null,
            ...(entry.textStyle ? { textStyle: entry.textStyle } : {}),
          });
        }
        break;
      }
    }
  }
  return out;
}

/**
 * Resolves a 3-slot (`start` / `middle` / `end`) company header and computes dynamic slot widths:
 * - Whenever `middle` is non-empty, keep symmetric outer tracks `[25, 50, 25]` so `middle` stays truly centered.
 * - When `middle` is empty and both `start` & `end` are non-empty, collapse `middle` (`[50, 0, 50]`).
 * - When only one slot is populated, give it `100%`.
 */
export function resolveHeaderSlots(input: {
  organization: OrganizationRecord;
  settings?: HeaderSettings | null;
  brand: HeaderBrand;
  resolveText?: (raw: string) => string;
}): ResolvedHeaderSlots {
  const { brand, resolveText } = input;
  const org = (input.organization ?? {}) as Record<string, unknown>;
  const settings = input.settings ?? {};
  const slots = settings.slots ?? seedHeaderSlots(settings, brand);

  const start = resolveSlotList(slots.start ?? [], org, brand, resolveText);
  const middle = resolveSlotList(slots.middle ?? [], org, brand, resolveText);
  const end = resolveSlotList(slots.end ?? [], org, brand, resolveText);

  let widthsPct: [number, number, number];
  if (middle.length > 0) {
    widthsPct = [25, 50, 25];
  } else if (start.length > 0 && end.length > 0) {
    widthsPct = [50, 0, 50];
  } else if (start.length > 0) {
    widthsPct = [100, 0, 0];
  } else if (end.length > 0) {
    widthsPct = [0, 0, 100];
  } else {
    widthsPct = [0, 0, 0];
  }

  return {
    start,
    middle,
    end,
    widthsPct,
    style: resolveHeaderStyle(settings),
  };
}
