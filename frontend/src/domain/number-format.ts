const percentagePoints = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

/** Display percentage points without converting them into currency or a ratio. */
export function formatPercentagePoints(value: number): string {
  return `${percentagePoints.format(value)}%`;
}

export type NumberFormatOptions = {
  locale?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  useGrouping?: boolean;
};

function requireFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
}

/** Locale-grouped plain number (counts, quantities). Never a currency or a percentage. */
export function formatNumber(
  value: number,
  {
    locale,
    minimumFractionDigits = 0,
    maximumFractionDigits = 2,
    useGrouping = true,
  }: NumberFormatOptions = {},
): string {
  requireFinite(value, "Number");
  const text = new Intl.NumberFormat(locale, {
    minimumFractionDigits,
    maximumFractionDigits: Math.max(
      minimumFractionDigits,
      maximumFractionDigits,
    ),
    useGrouping,
  }).format(value);
  // Intl prints a rounded-away negative as "-0"; show it as plain 0.
  return /^[-−]0(?:[.,]0+)?$/.test(text) ? text.slice(1) : text;
}

export type HoursFormatOptions = {
  locale?: string;
  /** `decimal` -> "7.25 h" (default). `hm` -> "7 h 15 m". */
  style?: "decimal" | "hm";
};

/**
 * Worked hours expressed as a decimal number of hours. Quarter hours stay exact
 * (7.25 is never shown as 7.3) and float noise such as 7.249999999 collapses to 7.25.
 */
export function formatHours(
  hours: number,
  { locale, style = "decimal" }: HoursFormatOptions = {},
): string {
  requireFinite(hours, "Hours");
  if (style === "hm") {
    const totalMinutes = Math.round(Math.abs(hours) * 60);
    const wholeHours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const sign = hours < 0 && totalMinutes > 0 ? "-" : "";
    const hourText = formatNumber(wholeHours, {
      locale,
      maximumFractionDigits: 0,
    });
    return minutes === 0
      ? `${sign}${hourText} h`
      : `${sign}${hourText} h ${minutes} m`;
  }
  return `${formatNumber(hours, { locale, maximumFractionDigits: 2 })} h`;
}

const fileSizeUnits = ["B", "KB", "MB", "GB"] as const;

/** Binary (1024) file sizes: 5 MB reads "5 MB", 1536 bytes reads "1.5 KB". */
export function formatFileSize(bytes: number, locale?: string): string {
  requireFinite(bytes, "File size");
  if (bytes < 0) throw new RangeError("File size cannot be negative");
  if (bytes < 1024)
    return `${formatNumber(bytes, { locale, maximumFractionDigits: 0 })} B`;
  let index = 0;
  let value = bytes;
  while (value >= 1024 && index < fileSizeUnits.length - 1) {
    value /= 1024;
    index += 1;
  }
  // Rounding must not produce "1024 KB"; promote to the next unit instead.
  if (Math.round(value * 10) / 10 >= 1024 && index < fileSizeUnits.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${formatNumber(value, { locale, maximumFractionDigits: value >= 100 ? 0 : 1 })} ${fileSizeUnits[index]}`;
}
