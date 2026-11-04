import { z } from "zod";
declare const dateOnlyBrand: unique symbol;
export type DateOnly = string & { readonly [dateOnlyBrand]: true };
export function dateOnly(value: string): DateOnly {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError("Enter a valid YYYY-MM-DD date");
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0),
    days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]!)
    throw new RangeError("Enter a valid calendar date");
  return value as DateOnly;
}
export const dateOnlySchema = z
  .string()
  .refine((value) => {
    try {
      dateOnly(value);
      return true;
    } catch {
      return false;
    }
  }, "Enter a valid YYYY-MM-DD date")
  .transform((value) => dateOnly(value));

/** UI defaults use the caller's local calendar; persisted date-only values are never converted. */
export function localCalendarDate(clock: Date, timeZone?: string): DateOnly {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(clock);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)!.value;
  return dateOnly(`${part("year")}-${part("month")}-${part("day")}`);
}

/**
 * The calendar date "today" for defaults in forms (sale date, payment date, statement date). The one place that
 * decides it, so a per-organization timezone can be switched on later: an organization that carries a valid IANA
 * `timezone` gets that zone's date, everyone else the browser's local date.
 */
export function today(
  organization?: { readonly [key: string]: unknown } | null,
  clock: Date = new Date(),
): DateOnly {
  const raw = organization?.timezone;
  const zone = typeof raw === "string" ? raw.trim() : "";
  if (zone) {
    try {
      return localCalendarDate(clock, zone);
    } catch {
      // An unknown zone name falls back to the browser's date.
    }
  }
  return localCalendarDate(clock);
}

export type CalendarDateStyle = "day" | "month-day" | "month";
const calendarFormats: Record<CalendarDateStyle, Intl.DateTimeFormatOptions> = {
  day: { year: "numeric", month: "short", day: "numeric" },
  "month-day": { month: "short", day: "numeric" },
  month: { month: "long", year: "numeric" },
};
const calendarFormatters = new Map<CalendarDateStyle, Intl.DateTimeFormat>();

/**
 * A calendar day as text for a string (a dialog title, a chart label) where `DateText` cannot be used: "15 Mar 2026" (`day`),
 * "15 Mar" (`month-day`) or "March 2026" (`month`, from `YYYY-MM` or a day). Read in UTC, so a calendar day never shifts with
 * the time zone; text that is not a date is returned as it is.
 */
export function formatCalendarDate(
  value: string,
  style: CalendarDateStyle = "day",
): string {
  const day = /^\d{4}-\d{2}$/.test(value) ? `${value}-01` : value;
  let parsed: DateOnly;
  try {
    parsed = dateOnly(day);
  } catch {
    return value;
  }
  let formatter = calendarFormatters.get(style);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, {
      ...calendarFormats[style],
      timeZone: "UTC",
    });
    calendarFormatters.set(style, formatter);
  }
  return formatter.format(new Date(`${parsed}T00:00:00Z`));
}
