/**
 * IANA time zones for the organization timezone (docs/retail-api-contract.md, "Timezone"). The browser's own list is
 * used when it has one; older browsers get a short fallback. Pure functions, no network.
 */

const FALLBACK_ZONES = [
  "UTC",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Africa/Lagos",
  "Africa/Nairobi",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Mexico_City",
  "America/New_York",
  "America/Sao_Paulo",
  "America/Toronto",
  "Asia/Bangkok",
  "Asia/Dhaka",
  "Asia/Dubai",
  "Asia/Hong_Kong",
  "Asia/Jakarta",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Kuwait",
  "Asia/Manila",
  "Asia/Riyadh",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/Berlin",
  "Europe/London",
  "Europe/Madrid",
  "Europe/Paris",
  "Pacific/Auckland",
];

/** True for a name the runtime accepts as an IANA zone (`Asia/Kolkata`, `UTC`); abbreviations such as `IST` may pass the runtime but are not offered. */
export function isValidTimeZone(zone: string | null | undefined): boolean {
  if (typeof zone !== "string" || !zone.trim()) return false;
  const name = zone.trim();
  // IANA names only (Asia/Kolkata, UTC): no abbreviations such as IST, no offsets such as +05:00 or UTC+5.
  if (name !== "UTC" && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(name))
    return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The browser's own zone, or "UTC" when it cannot tell. */
export function browserTimeZone(): string {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    // ICU may report the old name (Asia/Calcutta); the list and the server's examples use the current one.
    const current = CURRENT_NAMES[zone] ?? zone;
    return isValidTimeZone(current) ? current : "UTC";
  } catch {
    return "UTC";
  }
}

/** "+05:30" style offset of a zone right now ("+00:00" for UTC); empty when the runtime cannot say. */
export function timeZoneOffset(zone: string, at: Date = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "longOffset",
    })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
    if (!name) return "";
    if (name === "GMT") return "+00:00";
    const match = /^GMT([+−-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
    if (!match) return "";
    const sign = match[1] === "+" ? "+" : "-";
    return `${sign}${match[2]!.padStart(2, "0")}:${match[3] ?? "00"}`;
  } catch {
    return "";
  }
}

/** "Asia/Kolkata (UTC+05:30)". */
export function timeZoneLabel(zone: string, at: Date = new Date()): string {
  const offset = timeZoneOffset(zone, at);
  return offset ? `${zone} (UTC${offset})` : zone;
}

/**
 * Older runtimes (ICU) list some zones by their pre-rename names (Asia/Calcutta, Europe/Kiev). People look for the
 * current name, and the server accepts both, so the list shows the current one.
 */
const CURRENT_NAMES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "America/Godthab": "America/Nuuk",
  "Africa/Asmera": "Africa/Asmara",
  "Europe/Kiev": "Europe/Kyiv",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Mendoza": "America/Argentina/Mendoza",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Coral_Harbour": "America/Atikokan",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Enderbury": "Pacific/Kanton",
};

function supportedZones(): string[] {
  try {
    const intl = Intl as typeof Intl & {
      supportedValuesOf?: (key: string) => string[];
    };
    const list = intl.supportedValuesOf?.("timeZone");
    if (list && list.length > 0) {
      const current = new Set(list.map((zone) => CURRENT_NAMES[zone] ?? zone));
      current.add("UTC");
      return [...current];
    }
  } catch {
    // Fall through to the short list.
  }
  return FALLBACK_ZONES;
}

/**
 * Options for a searchable timezone select. `current` is always present (a stored zone the runtime does not list
 * still shows), and the list is sorted by name with UTC first.
 */
export function timeZoneOptions(
  current?: string | null,
  at: Date = new Date(),
): { value: string; label: string }[] {
  const zones = new Set(supportedZones());
  const selected = current?.trim();
  if (selected) zones.add(selected);
  return [...zones]
    .sort((a, b) =>
      a === "UTC" ? -1 : b === "UTC" ? 1 : a.localeCompare(b),
    )
    .map((value) => ({ value, label: timeZoneLabel(value, at) }));
}
