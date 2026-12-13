import { dateOnlySchema } from "../../domain/dates";
import { weekDates, type Standards } from "./model";

/** Query parameter names shared by both timesheet views. */
export const VIEW_PARAM = "view";
export const WEEK_PARAM = "week";
export const MONTH_PARAM = "month";
/** `?layout=calendar` shows the monthly review as a day-by-day grid instead of the list. */
export const LAYOUT_PARAM = "layout";

/** `?week=YYYY-MM-DD` resolves to that week's start day; anything invalid falls back to the current week. */
export function parseWeekParam(
  raw: string | null,
  today: string,
  s?: Pick<Standards, "weekStartDay" | "workWeekSchedule"> | 0 | 6,
): string {
  const parsed = raw ? dateOnlySchema.safeParse(raw) : undefined;
  return weekDates(parsed?.success ? parsed.data : today, s)[0]!;
}

/** `?month=YYYY-MM` is kept only when it is a real calendar month; otherwise the current month is used. */
export function parseMonthParam(raw: string | null, today: string): string {
  return raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : today.slice(0, 7);
}

/**
 * Applies several parameter changes in one pass (router `setSearchParams` updaters read the render's
 * params, so two calls in one tick would drop the first). `null` removes a key.
 */
export function patchParams(
  current: URLSearchParams,
  patch: Readonly<Record<string, string | null>>,
): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return next;
}
