import { describe, expect, it, test } from "vitest";
import {
  standards,
  workingDays,
  weekDates,
  previewWeek,
  weekOperations,
  weeklyStatus,
  buildRows,
  planCopyWeek,
  timesheetSchema,
  parseHours,
  sumHours,
  isRestDay,
  isRestDate,
  timesheetSummarySchema,
  weekFormSchema,
  formatDayHeading,
  formatShortDate,
} from "./model";
import { sanitizePastedCell, parseClipboardBlock } from "./week-grid";
const row = (hours: string[], projectId: number | null = 5) => ({
  key: String(projectId),
  projectId,
  hours,
  existing: {},
});
test("Monday calendar ordering across month/year and Dart half-away working-day rounding", () => {
  expect(weekDates("2027-01-03")).toEqual([
    "2026-12-28",
    "2026-12-29",
    "2026-12-30",
    "2026-12-31",
    "2027-01-01",
    "2027-01-02",
    "2027-01-03",
  ]);
  expect(workingDays({ daily: 8, weekly: 44 })).toBe(6);
  expect(workingDays({ daily: 0, weekly: 40 })).toBe(5);
  expect(workingDays({ daily: 8, weekly: 0 })).toBe(1);
});
test("positive compensation overrides organization defaults including zero and parses valid numeric strings", () => {
  expect(
    standards(
      { standard_hours_per_day: 0, standard_hours_per_week: 0 },
      { standard_hours_per_day: 7, standard_hours_per_week: 35 },
    ),
  ).toEqual({ daily: 7, weekly: 35 });
  expect(
    standards(
      { standard_hours_per_day: 0, standard_hours_per_week: 0 },
      { standard_hours_per_day: 0, standard_hours_per_week: 0 },
    ),
  ).toEqual({ daily: 0, weekly: 0 });
  expect(
    standards({ standard_hours_per_day: "7", standard_hours_per_week: null }),
  ).toEqual({ daily: 7, weekly: 40 });
});
test.each([
  [48, ["8", "8", "8", "8", "8", "8", "4"], 48, 4],
  [40, ["8", "8", "8", "8", "8", "4", ""], 40, 4],
  [48, ["8", "9", "8", "8", "8", "9", ""], 48, 2],
])(
  "workweek %s preserves rest days and weekly excess under combined mode",
  (weekly, hours, regular, overtime) => {
    expect(
      previewWeek([row(hours)], { daily: 8, weekly, overtimeMode: "both" }),
    ).toMatchObject({
      regular,
      overtime,
    });
  },
);
test("B2 overtime modes split daily, weekly, and combined thresholds accurately across multiple projects", () => {
  const sixByEight = ["8", "8", "8", "8", "8", "8", ""];
  expect(
    previewWeek([row(sixByEight)], {
      daily: 8,
      weekly: 40,
      workDays: [0, 1, 2, 3, 4, 5],
      overtimeMode: "daily",
    }),
  ).toMatchObject({ total: 48, regular: 48, overtime: 0 });
  expect(
    previewWeek([row(["10", "10", "10", "10", "", "", ""])], {
      daily: 8,
      weekly: 40,
      overtimeMode: "weekly",
    }),
  ).toMatchObject({ total: 40, regular: 40, overtime: 0 });
  expect(
    previewWeek([row(["10", "10", "10", "10", "10", "", ""])], {
      daily: 8,
      weekly: 40,
      overtimeMode: "weekly",
    }),
  ).toMatchObject({ total: 50, regular: 40, overtime: 10 });
  expect(
    previewWeek([row(sixByEight)], {
      daily: 8,
      weekly: 40,
      workDays: [0, 1, 2, 3, 4, 5],
      overtimeMode: "both",
    }),
  ).toMatchObject({ total: 48, regular: 40, overtime: 8 });
  const multiOps = weekOperations(
    7,
    "2026-10-12",
    [row(["6", "", "", "", "", "", ""], 5), row(["4", "", "", "", "", "", ""], 6)],
    [],
    { daily: 8, weekly: 40, overtimeMode: "daily" },
    "",
  ).filter((o) => o.kind === "save");
  expect(
    multiOps.map((o) => [
      o.body.project_id,
      o.body.regular_hours,
      o.body.overtime_hours,
    ]),
  ).toEqual([
    [5, 6, 0],
    [6, 2, 2],
  ]);
});
test("save allocates day first and visible row order then remaining weekly quota under combined mode; sends zero splits", () => {
  const ops = weekOperations(
    7,
    "2026-10-12",
    [
      row(["6", "8", "8", "8", "8", "8", "4"]),
      row(["4", "", "", "", "", "", ""], 6),
    ],
    [],
    { daily: 8, weekly: 44, overtimeMode: "both" },
    " note ",
  );
  const saves = ops.filter((o) => o.kind === "save");
  expect(
    saves
      .slice(0, 2)
      .map((o) => [
        o.body.project_id,
        o.body.regular_hours,
        o.body.overtime_hours,
      ]),
  ).toEqual([
    [5, 6, 0],
    [6, 2, 2],
  ]);
  expect(saves.at(-2)?.body).toMatchObject({
    work_date: "2026-10-17",
    regular_hours: 4,
    overtime_hours: 4,
  });
  expect(saves.at(-1)?.body).toMatchObject({
    work_date: "2026-10-18",
    regular_hours: 0,
    overtime_hours: 4,
    is_billable: true,
    notes: "note",
  });
  expect(
    weekOperations(
      7,
      "2026-10-12",
      [row(["4"], null)],
      [],
      { daily: 8, weekly: 40 },
      "",
    )[0],
  ).toMatchObject({
    body: { is_billable: false, billing_category: "standard" },
  });
});
test("zero weekly preview/save distinction is deliberate", () => {
  const rows = [row(["4", "", "", "", "", "", ""])];
  expect(previewWeek(rows, { daily: 8, weekly: 0 })).toMatchObject({
    regular: 4,
    overtime: 0,
  });
  expect(
    weekOperations(7, "2026-10-12", rows, [], { daily: 8, weekly: 0 }, "")[0],
  ).toMatchObject({ body: { regular_hours: 0, overtime_hours: 4 } });
});
test("blank/zero and removed entries delete; existing status/metadata survive saves; grouped row order follows source first encounter", () => {
  const entries = [
    timesheetSchema.parse({
      id: 1,
      employee_id: 7,
      project_id: 6,
      work_date: "2026-10-12",
      total_hours: 4,
      status: "REJECTED",
      meta_json: { unknown: { keep: 1 } },
    }),
    timesheetSchema.parse({
      id: 2,
      employee_id: 7,
      project_id: 5,
      work_date: "2026-10-13",
      total_hours: 8,
    }),
  ];
  const rows = buildRows(entries, "2026-10-12");
  expect(rows.map((r) => r.projectId)).toEqual([6, 5]);
  rows[0]!.hours[0] = "5";
  rows[1]!.hours[1] = "0";
  expect(
    weekOperations(7, "2026-10-12", rows, [3], { daily: 8, weekly: 40 }, "")[0],
  ).toMatchObject({ kind: "delete", id: 3 });
  const ops = weekOperations(
    7,
    "2026-10-12",
    rows,
    [],
    { daily: 8, weekly: 40 },
    "",
  );
  expect(ops[0]).toMatchObject({
    kind: "save",
    id: 1,
    body: { status: "REJECTED", meta_json: { unknown: { keep: 1 } } },
  });
  expect(ops[1]).toMatchObject({ kind: "delete", id: 2 });
  rows[0]!.hours[0] = "";
  expect(
    weekOperations(7, "2026-10-12", rows, [], { daily: 8, weekly: 40 }, "")[0],
  ).toMatchObject({ kind: "delete", id: 1 });
});
test("weekly status precedence rejected draft submitted all approved all locked otherwise first", () => {
  for (const [values, result] of [
    [["APPROVED", "REJECTED"], "REJECTED"],
    [["SUBMITTED", "DRAFT"], "DRAFT"],
    [["APPROVED", "SUBMITTED"], "SUBMITTED"],
    [["APPROVED", "APPROVED"], "APPROVED"],
    [["LOCKED", "LOCKED"], "LOCKED"],
    [["LOCKED", "APPROVED"], "LOCKED"],
  ] as const)
    expect(weeklyStatus(values.map((status) => ({ status })))).toBe(result);
});
test("cell hours accept decimal and HH:MM, reject everything else", () => {
  expect(parseHours("")).toBe(0);
  expect(parseHours(" 7.25 ")).toBe(7.25);
  expect(parseHours("7:30")).toBe(7.5);
  expect(parseHours("07:15")).toBe(7.25);
  expect(parseHours("7:20")).toBeCloseTo(7.3333, 4);
  for (const bad of ["-1", "abc", "7:60", "7:5", "1e1", "7,5", "1:2:3"])
    expect(parseHours(bad)).toBeNull();
});
test("HH:MM cells validate against the 0-24 range in the form schema", () => {
  const rows = (value: string) => ({
    notes: "",
    rows: [{ key: "a", projectId: null, hours: [value, "", "", "", "", "", ""] }],
  });
  expect(weekFormSchema.safeParse(rows("7:30")).success).toBe(true);
  expect(weekFormSchema.safeParse(rows("25:00")).success).toBe(false);
  expect(weekFormSchema.safeParse(rows("abc")).success).toBe(false);
});
test("hour sums are integer-scaled so float noise never reaches the screen", () => {
  expect(0.1 + 0.2).not.toBe(0.3);
  expect(sumHours([0.1, 0.2])).toBe(0.3);
  expect(sumHours([7.25, 7.25, 7.25])).toBe(21.75);
  expect(previewWeek([row(["7:30", "0.1"]), row(["0.2"])], { daily: 8, weekly: 40 }).days[1]).toBe(0.1);
  expect(previewWeek([row(["0.1"]), row(["0.2"])], { daily: 8, weekly: 40 }).total).toBe(0.3);
});
test("rest days follow the organization working-day setting", () => {
  expect(Array.from({ length: 7 }, (_, i) => isRestDay(i, { daily: 8, weekly: 40 }))).toEqual([false, false, false, false, false, true, true]);
  // Saturday is a working day when the workweek is 48 h of 8 h days.
  expect(Array.from({ length: 7 }, (_, i) => isRestDay(i, { daily: 8, weekly: 48 }))).toEqual([false, false, false, false, false, false, true]);
});
test("day headings include the month and use no locale APIs", () => {
  expect(formatDayHeading("2026-10-12", 0)).toBe("Mon 12 Oct");
  expect(formatDayHeading("2027-01-03", 6)).toBe("Sun 3 Jan");
  expect(formatShortDate("2026-10-04")).toBe("4 Oct");
});

describe("planCopyWeek", () => {
  const row = (projectId: number | null, hours: string[], existing = {}) => ({
    key: `r${projectId}`,
    projectId,
    hours,
    existing,
  });
  const week = (...v: string[]) => [...v, ...Array<string>(7 - v.length).fill("")];
  const none = () => false;
  it("fills blank cells of the same project and never overwrites typed hours", () => {
    const plan = planCopyWeek(
      [row(5, week("2", "", ""))],
      [row(5, week("6", "7", "4"))],
      none,
    );
    expect(plan.fills).toEqual([
      { row: 0, day: 1, text: "7" },
      { row: 0, day: 2, text: "4" },
    ]);
    expect(plan.copied).toBe(2);
  });
  it("skips blocked cells, reuses a blank row for a new project and appends the rest", () => {
    const plan = planCopyWeek(
      [row(null, week())],
      [row(5, week("6", "6")), row(6, week("", "3"))],
      (r, d) => r === 0 && d === 1,
    );
    expect(plan.retarget).toEqual([{ row: 0, projectId: 5 }]);
    expect(plan.fills).toEqual([{ row: 0, day: 0, text: "6" }]);
    expect(plan.append).toHaveLength(1);
    expect(plan.append[0]).toMatchObject({ projectId: 6 });
    expect(plan.append[0]!.hours[1]).toBe("3");
    expect(plan.copied).toBe(2);
  });
  it("ignores previous rows with no hours", () => {
    expect(planCopyWeek([row(5, week())], [row(5, week("0", ""))], none).copied).toBe(0);
  });
});

test("Sun–Thu Gulf schedule starts weeks on Sunday and marks Fri/Sat as rest days", () => {
  const s = standards({ country: "AE", work_week_schedule: "sun_thu" });
  expect(s.weekStartDay).toBe(6);
  // 2026-03-04 is Wednesday -> week runs 2026-03-01 (Sun) .. 2026-03-07 (Sat)
  expect(weekDates("2026-03-04", s)).toEqual([
    "2026-03-01",
    "2026-03-02",
    "2026-03-03",
    "2026-03-04",
    "2026-03-05",
    "2026-03-06",
    "2026-03-07",
  ]);
  expect(isRestDay(0, s)).toBe(false); // Sun
  expect(isRestDay(4, s)).toBe(false); // Thu
  expect(isRestDay(5, s)).toBe(true); // Fri
  expect(isRestDay(6, s)).toBe(true); // Sat
  expect(isRestDate("2026-03-06", s)).toBe(true); // Fri
  expect(isRestDate("2026-03-08", s)).toBe(false); // Sun
});

test("timesheetSummarySchema parses canonical keys and normalizes legacy summary keys", () => {
  const parsed = timesheetSummarySchema.parse({
    total_entries: 3,
    total_hours: 24,
    regular_hours: 24,
    overtime_hours: 0,
    billable_hours: 24,
    non_billable_hours: 0,
    billable_amount_minor: 0,
    by_status: { APPROVED: 3 },
  });
  expect(parsed.entries_count).toBe(3);
  expect(parsed.status_breakdown).toEqual({ APPROVED: 3 });
});

test("clipboard sanitization strips units and whitespace", () => {
  expect(sanitizePastedCell(" 8.5 hrs ")).toBe("8.5");
  expect(sanitizePastedCell("$7:30")).toBe("7:30");
  expect(parseClipboardBlock(" 8h \t 7.5 hrs \n 6 \t 4h ")).toEqual([
    ["8", "7.5"],
    ["6", "4"],
  ]);
});

test("standards parses backend-compatible numeric strings identically to JSON numbers", () => {
  const fromNumbers = standards({
    standard_hours_per_day: 8,
    standard_hours_per_week: 48,
    max_hours_per_day: 12,
    max_hours_per_week: 60,
    overtime_multiplier: 1.5,
  });
  const fromStrings = standards({
    standard_hours_per_day: " 8 ",
    standard_hours_per_week: "48",
    max_hours_per_day: "12.0",
    max_hours_per_week: "6e1",
    overtime_multiplier: "1.5",
  });
  expect(fromStrings).toEqual(fromNumbers);

  // Decimal and explicit-zero string values match numeric behavior.
  expect(
    standards({
      standard_hours_per_day: "7.5",
      standard_hours_per_week: "37.5",
    }),
  ).toEqual({ daily: 7.5, weekly: 37.5 });
  expect(
    standards({
      standard_hours_per_day: "0",
      standard_hours_per_week: "0",
    }),
  ).toEqual({ daily: 0, weekly: 0 });
  expect(
    standards({
      standard_hours_per_day: "-0",
      standard_hours_per_week: ".5",
    }),
  ).toEqual({ daily: 0, weekly: 0.5 });

  // Positive worker agreement still takes precedence over numeric-string org defaults.
  expect(
    standards(
      { standard_hours_per_day: "8", standard_hours_per_week: "48" },
      { standard_hours_per_day: 8, standard_hours_per_week: 40 },
    ),
  ).toEqual({ daily: 8, weekly: 40 });

  // Schedule-derived fallback uses parsed daily numeric string when weekly is absent.
  expect(
    standards({
      work_week_schedule: "mon_sat",
      standard_hours_per_day: "8",
    }),
  ).toMatchObject({ daily: 8, weekly: 48 });

  // Absent optional keys omit maxDaily/maxWeekly/overtimeMultiplier while defaulting daily/weekly.
  expect(
    standards({
      standard_hours_per_day: undefined,
      standard_hours_per_week: undefined,
      max_hours_per_day: undefined,
      max_hours_per_week: undefined,
      overtime_multiplier: undefined,
    }),
  ).toEqual({ daily: 8, weekly: 40 });

  // Blank, wrong-type, non-finite, trailing-junk, and backend-incompatible formats fall back.
  for (const bad of [
    null,
    "",
    "   ",
    true,
    false,
    [8],
    { value: 8 },
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "NaN",
    "Infinity",
    "-Infinity",
    "inf",
    "1e309",
    "48h",
    "8 hrs",
    "0x10",
    "0b1010",
    "0o10",
    "1,000",
    "48_0",
    ".",
    "e5",
  ]) {
    expect(
      standards({
        standard_hours_per_day: bad,
        standard_hours_per_week: bad,
        max_hours_per_day: bad,
        max_hours_per_week: bad,
        overtime_multiplier: bad,
      }),
    ).toEqual({
      daily: 8,
      weekly: 40,
      maxDaily: 24,
      maxWeekly: 0,
      overtimeMultiplier: 1.5,
    });
  }

  // Timesheet preview resolves identical regular/overtime split for "8"/"48" and 8/48.
  const weekHours = row(["8", "8", "8", "8", "8", "8", "4"]);
  expect(
    previewWeek(
      [weekHours],
      standards({
        standard_hours_per_day: "8",
        standard_hours_per_week: "48",
      }),
    ),
  ).toEqual(
    previewWeek(
      [weekHours],
      standards({
        standard_hours_per_day: 8,
        standard_hours_per_week: 48,
      }),
    ),
  );
});
