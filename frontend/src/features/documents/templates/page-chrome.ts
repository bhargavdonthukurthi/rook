import type { PdfTitleStrip } from "../../../document-engine/types";
import type { DocumentTitleBlock } from "./types/template-schema";

/**
 * What the classic page chrome (`pageConfig.chrome: "classic"`, the Flutter look) prints from the design and the
 * organization: the contact line of the foot and the long date; and the title strip, which every page style prints for
 * a title block that names its `layoutStyle`. Pure; the contact line runs for the classic chrome only.
 */

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const LONG_DATE = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * A calendar day written out in English, "November 24, 2026". Text that is not a `YYYY-MM-DD` day (a date typed as words,
 * an impossible day) is returned as it is, so a document never loses what it holds.
 */
export function formatLongDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return value;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1000 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return value;
  return LONG_DATE.format(date);
}

/**
 * The one centred line at the foot of a classic page: `Phone : x • Email: y • address`, each part only when the
 * organization has it (an address on several lines becomes one line joined with commas). Empty when none is set or
 * when the header's contact details are switched off.
 */
export function classicContactLine(
  organization: object | null | undefined,
  show: boolean,
): string {
  if (!show) return "";
  const org = (organization ?? {}) as Record<string, unknown>;
  const phone = str(org.phone),
    email = str(org.email),
    address = str(org.address)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join(", ");
  return [
    phone && `Phone : ${phone}`,
    email && `Email: ${email}`,
    address,
  ]
    .filter(Boolean)
    .join(" • ");
}

/**
 * True when the standard page prints the title strip for this title block: the two centred layouts. The two left
 * layouts (`left_title_badge_right`, the layout every migrated and default design carries, and `left_title_only`) keep
 * the single bold title line with the reference beside it that the standard page always printed, as does a block with no
 * layout. The classic page prints the strip for every layout.
 */
export function standardPageStrip(block: DocumentTitleBlock): boolean {
  return (
    block.layoutStyle === "center_title_ref_left_date_right" ||
    block.layoutStyle === "center_title_only"
  );
}

/** True when the title block's layout carries the date in the strip (it is then not printed as a line of its own). */
export function stripCarriesDate(block: DocumentTitleBlock): boolean {
  return block.layoutStyle === "center_title_ref_left_date_right";
}

/**
 * The title strip a classic page prints for a title block, following the editor canvas:
 * - `center_title_ref_left_date_right`: reference left, title centred (underlined unless `underline: false`), date right;
 * - `center_title_only`: the title centred, no reference;
 * - `left_title_only`: the title at the left, no reference;
 * - `left_title_badge_right` (and absent): the title at the left, the reference at the right.
 * `underline` is on only when asked, except in the three-part layout where it is on unless `underline: false`.
 * `reference` is the printed reference text with its label (empty when the block hides the reference), `date` the
 * printed date text with its label (empty when the block has no date).
 */
export function classicTitleStrip(input: {
  block: DocumentTitleBlock;
  title: string;
  reference: string;
  date: string;
}): PdfTitleStrip {
  const { block, title, reference, date } = input;
  switch (block.layoutStyle) {
    case "center_title_ref_left_date_right":
      return {
        title,
        align: "center",
        ...(reference ? { left: reference } : {}),
        ...(date ? { right: date } : {}),
        underline: block.underline !== false,
      };
    case "center_title_only":
      return { title, align: "center", underline: block.underline === true };
    case "left_title_only":
      return { title, align: "left", underline: block.underline === true };
    default:
      return {
        title,
        align: "left",
        ...(reference ? { right: reference } : {}),
        underline: block.underline === true,
      };
  }
}
