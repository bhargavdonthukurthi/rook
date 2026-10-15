import { test, expect } from "vitest";
import { dateOnly, localCalendarDate } from "./dates";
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
