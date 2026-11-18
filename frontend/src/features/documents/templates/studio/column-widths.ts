import { MIN_COLUMN_PCT } from "../layout-ops";

export { MIN_COLUMN_PCT };

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Makes the widths add up to exactly 100, putting any rounding difference on the last column. */
export function normaliseWidths(widths: number[]): number[] {
  if (widths.length === 0) return [];
  const rounded = widths.map(round1);
  const head = rounded.slice(0, -1);
  const last = round1(100 - head.reduce((sum, width) => sum + width, 0));
  return [...head, last];
}

/** Equal columns that add up to 100. */
export function equalWidths(count: number): number[] {
  if (count <= 0) return [];
  return normaliseWidths(Array.from({ length: count }, () => 100 / count));
}

/**
 * Sets column `index` to `value` (clamped so every other column keeps at least {@link MIN_COLUMN_PCT}) and shares the
 * rest between the other columns in proportion to their current widths. The result adds up to 100.
 */
export function setColumnWidth(
  widths: number[],
  index: number,
  value: number,
): number[] {
  if (widths.length <= 1) return [100];
  const others = widths.length - 1;
  const clamped = Math.min(
    100 - MIN_COLUMN_PCT * others,
    Math.max(MIN_COLUMN_PCT, value),
  );
  const remaining = 100 - clamped;
  const otherTotal = widths.reduce(
    (sum, width, at) => (at === index ? sum : sum + width),
    0,
  );
  const next = widths.map((width, at) => {
    if (at === index) return clamped;
    const share = otherTotal > 0 ? width / otherTotal : 1 / others;
    return Math.max(MIN_COLUMN_PCT, remaining * share);
  });
  return normaliseWidths(next);
}

/** Moves the divider after column `index` by `delta` percent: only that column and the next one change. */
export function moveDivider(
  widths: number[],
  index: number,
  delta: number,
): number[] {
  const left = widths[index];
  const right = widths[index + 1];
  if (left === undefined || right === undefined) return widths;
  const total = left + right;
  const nextLeft = Math.min(
    total - MIN_COLUMN_PCT,
    Math.max(MIN_COLUMN_PCT, left + delta),
  );
  const next = [...widths];
  next[index] = nextLeft;
  next[index + 1] = total - nextLeft;
  return normaliseWidths(next);
}
