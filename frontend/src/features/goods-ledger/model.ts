import type { GoodsHolding } from "../../api/goods";
import { ApiError } from "../../api/errors";
import { formatQuantity } from "../../domain/quantity";

const DAY_MS = 86_400_000;

function utcDay(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return undefined;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/** Whole calendar days between the receipt date and `today` (both YYYY-MM-DD); never negative, undefined when unreadable. */
export function daysHeld(entryDate: string, today: string): number | undefined {
  const from = utcDay(entryDate);
  const to = utcDay(today);
  if (from === undefined || to === undefined) return undefined;
  return Math.max(0, Math.round((to - from) / DAY_MS));
}

export function daysHeldText(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

/** A holding that still has goods on the shelf. Fully released holdings have no more actions. */
export function isStillHeld(holding: Pick<GoodsHolding, "held_milli">) {
  return holding.held_milli > 0;
}

/** Holdings kept longer than this many days count as "older" in the goods list filter. */
export const OLD_HOLDING_DAYS = 30;

/** Still held and received more than `days` days before `today` (both YYYY-MM-DD). */
export function isHeldLongerThan(
  holding: Pick<GoodsHolding, "held_milli" | "entry_date">,
  days: number,
  today: string,
): boolean {
  if (!isStillHeld(holding)) return false;
  const held = daysHeld(holding.entry_date, today);
  return held !== undefined && held > days;
}

export function quantityWithUnit(milli: number, unit: string): string {
  return formatQuantity(milli, unit || undefined);
}

export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** Shown when the server refuses a release because less is held than asked (another user released it first). */
export const OVER_RELEASE_MESSAGE =
  "That is more than is still held for this entry. Someone may have released goods already; the list has been refreshed.";

/**
 * Shown after a refused release once the entry has been read again: what is really held now. When the entry looks
 * unchanged the generic message is used instead (the refusal had another cause).
 */
export function overReleaseMessageFor(
  previousHeldMilli: number,
  current: Pick<GoodsHolding, "held_milli" | "unit">,
): string {
  if (current.held_milli === previousHeldMilli) return OVER_RELEASE_MESSAGE;
  if (current.held_milli <= 0)
    return "Everything for this entry has already been released. The list has been refreshed.";
  return `Only ${quantityWithUnit(current.held_milli, current.unit)} is still held now. Someone may have released goods already; the list has been refreshed.`;
}

/** Shown when the server refuses to delete a holding that still has releases. */
export const DELETE_HAS_RELEASES_MESSAGE =
  "This holding has releases recorded against it. Delete its releases first, then delete the holding.";

export const goodsStatusOptions = [
  { value: "held", label: "Still held" },
  { value: "released", label: "Fully released" },
  { value: "all", label: "All" },
] as const;

export type GoodsStatusParam = (typeof goodsStatusOptions)[number]["value"];

export function readStatus(raw: string | null): GoodsStatusParam {
  return (
    goodsStatusOptions.find((option) => option.value === raw)?.value ?? "held"
  );
}
