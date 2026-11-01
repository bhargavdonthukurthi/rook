import { describe, expect, it, vi } from "vitest";
import { localCalendarDate, today } from "./dates";
import {
  browserTimeZone,
  isValidTimeZone,
  timeZoneLabel,
  timeZoneOffset,
  timeZoneOptions,
} from "./timezones";

describe("today(organization) around midnight", () => {
  // 2026-03-01 18:30 UTC is already the next morning in Kolkata (+05:30), still the same evening in New York, and
  // 07:30 the same day in Pago Pago (-11:00).
  const evening = new Date("2026-03-01T18:30:00Z");
  it("gives each organization its own calendar day", () => {
    expect(today({ timezone: "UTC" }, evening)).toBe("2026-03-01");
    expect(today({ timezone: "Asia/Kolkata" }, evening)).toBe("2026-03-02");
    expect(today({ timezone: "America/New_York" }, evening)).toBe("2026-03-01");
    expect(today({ timezone: "Pacific/Pago_Pago" }, evening)).toBe("2026-03-01");
    expect(today({ timezone: "Pacific/Kiritimati" }, evening)).toBe("2026-03-02");
  });
  it("switches exactly at local midnight", () => {
    const before = new Date("2026-03-01T18:29:59Z");
    const at = new Date("2026-03-01T18:30:00Z");
    expect(today({ timezone: "Asia/Kolkata" }, before)).toBe("2026-03-01");
    expect(today({ timezone: "Asia/Kolkata" }, at)).toBe("2026-03-02");
  });
  it("follows daylight saving, not a fixed offset", () => {
    // New York is UTC-5 on 2026-03-07 and UTC-4 on 2026-03-09 (clocks changed on the 8th).
    expect(today({ timezone: "America/New_York" }, new Date("2026-03-07T04:30:00Z"))).toBe("2026-03-06");
    expect(today({ timezone: "America/New_York" }, new Date("2026-03-09T04:30:00Z"))).toBe("2026-03-09");
  });
  it("crosses a year end per zone", () => {
    const newYear = new Date("2026-12-31T19:00:00Z");
    expect(today({ timezone: "Asia/Kolkata" }, newYear)).toBe("2027-01-01");
    expect(today({ timezone: "Europe/London" }, newYear)).toBe("2026-12-31");
  });
  it("an unknown zone falls back to the browser's date", () => {
    expect(today({ timezone: "Not/AZone" }, evening)).toBe(localCalendarDate(evening));
  });
});

describe("timezone helpers", () => {
  it("accepts IANA names and rejects abbreviations, offsets and nonsense", () => {
    for (const zone of ["UTC", "Asia/Kolkata", "America/New_York", "America/Argentina/Buenos_Aires"])
      expect(isValidTimeZone(zone)).toBe(true);
    for (const zone of ["IST", "UTC+5", "+05:30", "Not/AZone", "", "  ", null, undefined])
      expect(isValidTimeZone(zone)).toBe(false);
  });
  it("labels a zone with its offset", () => {
    expect(timeZoneLabel("Asia/Kolkata")).toBe("Asia/Kolkata (UTC+05:30)");
    expect(timeZoneLabel("UTC")).toBe("UTC (UTC+00:00)");
    // New York is UTC-5 in winter and UTC-4 in summer.
    expect(timeZoneOffset("America/New_York", new Date("2026-01-15T12:00:00Z"))).toBe("-05:00");
    expect(timeZoneOffset("America/New_York", new Date("2026-07-15T12:00:00Z"))).toBe("-04:00");
  });
  it("lists UTC first, always includes the stored zone, and offers the current name of renamed zones", () => {
    const options = timeZoneOptions("Etc/Custom/Zone");
    expect(options[0]!.value).toBe("UTC");
    expect(options.some((option) => option.value === "Etc/Custom/Zone")).toBe(true);
    expect(options.some((option) => option.value === "Asia/Kolkata")).toBe(true);
    expect(options.some((option) => option.value === "Asia/Calcutta")).toBe(false);
    expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
  });
  it("falls back to a short list when the browser cannot list zones", () => {
    const original = (Intl as { supportedValuesOf?: unknown }).supportedValuesOf;
    (Intl as { supportedValuesOf?: unknown }).supportedValuesOf = undefined;
    try {
      const values = timeZoneOptions().map((option) => option.value);
      expect(values).toContain("Asia/Kolkata");
      expect(values.length).toBeLessThan(60);
    } finally {
      (Intl as { supportedValuesOf?: unknown }).supportedValuesOf = original;
    }
  });
  it("reports the current name of a zone the runtime still calls by its old one", () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "Asia/Calcutta" } as Intl.ResolvedDateTimeFormatOptions);
    try {
      expect(browserTimeZone()).toBe("Asia/Kolkata");
    } finally {
      spy.mockRestore();
    }
  });
  it("reads the browser zone and falls back to UTC when it is not a valid name", () => {
    expect(isValidTimeZone(browserTimeZone())).toBe(true);
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "IST" } as Intl.ResolvedDateTimeFormatOptions);
    try {
      expect(browserTimeZone()).toBe("UTC");
    } finally {
      spy.mockRestore();
    }
  });
});
