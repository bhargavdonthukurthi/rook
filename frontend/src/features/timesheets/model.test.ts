import { expect, test } from "vitest";
import {
  standards,
  workingDays,
  weekDates,
  previewWeek,
  weekOperations,
  weeklyStatus,
  buildRows,
  timesheetSchema,
} from "./model";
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
test("positive compensation overrides numeric organization defaults including zero and ignores text", () => {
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
  ).toEqual({ daily: 8, weekly: 40 });
});
test.each([
  [48, ["8", "8", "8", "8", "8", "8", "4"], 48, 4],
  [40, ["8", "8", "8", "8", "8", "4", ""], 40, 4],
  [48, ["8", "9", "8", "8", "8", "9", ""], 48, 2],
])(
  "workweek %s preserves rest days and weekly excess",
  (weekly, hours, regular, overtime) => {
    expect(previewWeek([row(hours)], { daily: 8, weekly })).toMatchObject({
      regular,
      overtime,
    });
  },
);
test("save allocates day first and visible row order then remaining weekly quota; sends zero splits", () => {
  const ops = weekOperations(
    7,
    "2026-10-12",
    [
      row(["6", "8", "8", "8", "8", "8", "4"]),
      row(["4", "", "", "", "", "", ""], 6),
    ],
    [],
    { daily: 8, weekly: 44 },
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
