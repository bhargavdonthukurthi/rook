import { dateOnly } from "../domain/dates";
export type DateTextProps = {
  value?: string | null;
  kind?: "date" | "timestamp";
  missing?: string;
  locale?: string;
  timeZone?: string;
};
function storedTimestamp(value: string) {
  const match =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      value,
    );
  if (
    !match ||
    Number(match[2]) > 23 ||
    Number(match[3]) > 59 ||
    Number(match[4]) > 59
  )
    throw new RangeError("Invalid timestamp");
  const calendar = dateOnly(match[1]!);
  const normalized = value.replace(" ", "T") + (match[6] ? "" : "Z");
  const instant = new Date(normalized);
  if (!Number.isFinite(instant.getTime()))
    throw new RangeError("Invalid timestamp");
  return { calendar, normalized, instant };
}
/** Calendar dates never shift. Backend SQL timestamps are UTC; explicit offsets retain their instant. */
export function DateText({
  value,
  kind = "date",
  missing = "Not set",
  locale,
  timeZone,
}: DateTextProps) {
  if (!value?.trim()) return <span>{missing}</span>;
  let presentation: { datetime: string; text: string } | undefined;
  try {
    if (kind === "date") {
      const calendar =
        value.length === 10 ? dateOnly(value) : storedTimestamp(value).calendar;
      presentation = {
        datetime: calendar,
        text: new Intl.DateTimeFormat(locale, {
          year: "numeric",
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }).format(new Date(`${calendar}T00:00:00Z`)),
      };
    } else {
      const { normalized, instant } = storedTimestamp(value);
      presentation = {
        datetime: normalized,
        text: new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone,
        }).format(instant),
      };
    }
  } catch {
    presentation = undefined;
  }
  return presentation ? (
    <time dateTime={presentation.datetime}>{presentation.text}</time>
  ) : (
    <span>Invalid date</span>
  );
}
