import { describe, test, expect } from "vitest";
import { dateOnly, localCalendarDate, today } from "./dates";
test.each([
  ["Asia/Kolkata", "2026-10-14T19:00:00Z", "2026-10-15"],
  ["America/Los_Angeles", "2026-10-15T02:00:00Z", "2026-10-14"],
  ["UTC", "2026-10-15T02:00:00Z", "2026-10-15"],
])(
  "calendar date at %s uses the local day instead of the UTC day",
  (zone, instant, expected) => {
    expect(localCalendarDate(new Date(instant), zone)).toBe(expected);
  },
);
test("stored date-only values are independent of local default calculation", () => {
  expect(dateOnly("2026-01-01")).toBe("2026-01-01");
  expect(
    localCalendarDate(new Date("2026-01-01T23:30:00Z"), "Pacific/Kiritimati"),
  ).toBe("2026-01-02");
});

describe("today", () => {
  const noon = new Date("2026-03-01T23:30:00Z");
  test("defaults to the browser's local calendar date", () => {
    expect(today(undefined, noon)).toBe(localCalendarDate(noon));
    expect(today(null, noon)).toBe(localCalendarDate(noon));
    expect(today({}, noon)).toBe(localCalendarDate(noon));
  });
  test("uses the organization's zone when it has a valid one", () => {
    expect(today({ timezone: "Asia/Kolkata" }, noon)).toBe("2026-03-02");
    expect(today({ timezone: "Pacific/Pago_Pago" }, noon)).toBe("2026-03-01");
  });
  test("an unknown zone falls back to the browser date", () => {
    expect(today({ timezone: "Not/AZone" }, noon)).toBe(
      localCalendarDate(noon),
    );
    expect(today({ timezone: "  " }, noon)).toBe(localCalendarDate(noon));
  });
});
