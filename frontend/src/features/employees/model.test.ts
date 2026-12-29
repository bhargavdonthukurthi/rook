import { expect, test } from "vitest";
import {
  automaticCostingSupportIssue,
  employeeSchema,
  employeeDefaults,
  employeePayload,
  quickPayload,
  piiHidden,
  lifecycleActions,
  activeCompensation,
  compensationSchema,
  compensationPayload,
  compensationDefaults,
  compensationSupportIssue,
  compensationWindow,
  isSupportedNewPayType,
  isSupportedTimesheetCostPayType,
  overtimeBasisMinor,
  overtimeModeFor,
  payrollSupportIssue,
  unsupportedDailyOptionReason,
} from "./model";
const employee = () =>
  employeeSchema.parse({
    id: 7,
    name: "Original Name",
    first_name: "Original",
    last_name: "Name",
    email: "old@example.test",
    status: "Notice Period",
    joining_date: "2026-01-01",
    salary: 800,
    national_id: "AB123",
    passport_number: "P123",
    date_of_birth: "1980-01-01",
    manager_id: 9,
    probation_end_date: "2026-05-01",
    termination_reason: "legacy",
    meta_json: JSON.stringify({
      currency: "KWD",
      bank_name: "Bank",
      unknown: { deep: 1 },
    }),
  });
test("essential creation sends only explicit fields rather than fabricated full-form defaults", () => {
  expect(
    quickPayload({
      name: "  Ada Lovelace ",
      email: "",
      role: "",
      department: "",
      joining_date: "2026-10-12",
      salary: "",
      currency: "KWD",
      worker_type: "employee",
    }),
  ).toEqual({
    name: "Ada Lovelace",
    joining_date: "2026-10-12",
    worker_type: "employee",
    meta_json: { currency: "KWD" },
  });
});
test("editing one field preserves untouched relational fields and unknown metadata", () => {
  const row = employee();
  const v = employeeDefaults(row, "KWD");
  v.phone = "999";
  const p = employeePayload(v, row);
  expect(p).toMatchObject({
    name: "Original Name",
    email: "old@example.test",
    status: "Notice Period",
    salary: 800,
    national_id: "AB123",
    manager_id: 9,
    probation_end_date: "2026-05-01",
    termination_reason: "legacy",
    phone: "999",
    meta_json: { currency: "KWD", bank_name: "Bank", unknown: { deep: 1 } },
  });
});
test.each([
  { pii_masked: true },
  { pii_unavailable: true },
  { pii_masked: false, pii_unavailable: true },
])("hidden PII omission is authoritative for %o", (flags) => {
  const row = employeeSchema.parse({ ...employee(), ...flags });
  const v = employeeDefaults(row, "KWD");
  Object.assign(v, {
    salary: "999",
    national_id: "leak",
    passport_number: "leak",
    date_of_birth: "2000-01-01",
  });
  expect(piiHidden(row)).toBe(true);
  const p = employeePayload(v, row);
  for (const key of [
    "salary",
    "national_id",
    "passport_number",
    "date_of_birth",
  ])
    expect(p).not.toHaveProperty(key);
});
test("PII visibility is not guessed from display bullet characters", () => {
  expect(
    piiHidden(employeeSchema.parse({ ...employee(), national_id: "••123" })),
  ).toBe(false);
});
test("lifecycle controls preserve manage permission and archived/terminated restrictions", () => {
  expect(lifecycleActions("viewer", "Active")).toEqual([]);
  expect(lifecycleActions("member", "Active")).toEqual([]);
  expect(lifecycleActions("admin", "Active")).toEqual([
    "terminate",
    "archive",
  ]);
  expect(lifecycleActions("owner", "Archived")).toEqual(["restore", "delete"]);
  expect(lifecycleActions("owner", "Terminated")).toEqual([
    "archive",
    "reactivate",
  ]);
});
const comp = (id: number, from: string, to: string | null) =>
  compensationSchema.parse({
    id,
    employee_id: 7,
    pay_type: "monthly_salary",
    rate_minor: 12501,
    currency: "KWD",
    effective_from: from,
    effective_to: to,
    meta_json: { keep: 1 },
    overtime_rate_minor: 3000,
    components: [
      {
        name: "Transport",
        amount_minor: 1234,
        component_type: "BENEFIT",
        percentage: 5,
        frequency: "ONE_TIME",
        is_taxable: false,
        meta_json: { unknown: 1 },
      },
    ],
  });
test("active compensation uses inclusive windows rather than newest future revision", () => {
  const rows = [
    comp(3, "2027-01-01", null),
    comp(2, "2026-02-01", "2026-12-31"),
    comp(1, "2026-01-01", "2026-01-31"),
  ];
  expect(activeCompensation(rows, "2026-12-31")?.id).toBe(2);
  expect(activeCompensation(rows, "2026-01-31")?.id).toBe(1);
  expect(activeCompensation(rows, "2025-01-01")).toBeUndefined();
});
test("revision payload uses currency exponent and preserves every component and metadata field", () => {
  const row = comp(2, "2026-02-01", "2026-12-31");
  const v = compensationDefaults(row, "KWD");
  v.notes = "Amended";
  const p = compensationPayload(v, row);
  expect(p).toMatchObject({
    rate_minor: 12501,
    overtime_rate_minor: 3000,
    effective_from: "2026-02-01",
    effective_to: "2026-12-31",
    notes: "Amended",
    meta_json: { keep: 1 },
    components: [
      {
        name: "Transport",
        amount_minor: 1234,
        component_type: "BENEFIT",
        percentage: 5,
        frequency: "ONE_TIME",
        is_taxable: false,
        meta_json: { unknown: 1 },
      },
    ],
  });
});
test("window check rejects same-start duplicate and asks for explicit close on open prior", () => {
  const old = comp(1, "2026-01-01", null);
  expect(compensationWindow([old], "2026-02-01", null)).toEqual({
    error: "",
    effect:
      "Select the checkbox below to end the previous open agreement the day before this revision.",
  });
  expect(compensationWindow([old], "2026-01-01", null).error).toContain(
    "already starts on this date",
  );
  expect(
    compensationWindow(
      [comp(1, "2026-01-01", "2026-03-31")],
      "2026-03-31",
      null,
    ).error,
  ).toContain("overlap");
  expect(compensationWindow([], "2026-02-01", "2026-01-01").error).toContain(
    "End",
  );
});
test("source compliance and agreement statuses have semantic labels", async () => {
  const { statusRegistry } = await import("../../design-system/display");
  expect(statusRegistry.employee_document?.EXPIRING_SOON).toMatchObject({
    label: "Expiring soon",
    tone: "warning",
  });
  expect(statusRegistry.employee_document?.PENDING).toMatchObject({
    label: "Pending",
    tone: "warning",
  });
  expect(statusRegistry.employee_document?.REJECTED).toMatchObject({
    label: "Rejected",
    tone: "danger",
  });
  expect(statusRegistry.compensation?.INACTIVE).toMatchObject({
    label: "Inactive",
    tone: "neutral",
  });
});

test("overtime basis matches how the server derives an hourly figure from the rate", () => {
  expect(overtimeBasisMinor("hourly", 10000)).toBe(10000);
  expect(overtimeBasisMinor("monthly_salary", 160000)).toBe(1000);
  expect(overtimeBasisMinor("monthly_with_lop", 160000)).toBe(1000);
  expect(overtimeBasisMinor("daily", 8000)).toBe(1000);
  // 2,080,000 over 40 h x 52 weeks is 1,000 an hour; a 35-hour week spreads the year over 1,820 hours.
  expect(overtimeBasisMinor("annual_salary", 2_080_000)).toBe(1000);
  expect(overtimeBasisMinor("annual_salary", 2_080_000, 35)).toBe(1143);
  expect(overtimeBasisMinor("piece_rate", 160000)).toBeNull();
  expect(overtimeBasisMinor("hourly", 0)).toBeNull();
});
test("overtime is a multiplier unless the stored rate differs from rate x multiplier", () => {
  const base = {
    id: 1,
    employee_id: 7,
    pay_type: "monthly_salary",
    rate_minor: 160000,
    currency: "AED",
    overtime_multiplier: 1.5,
    effective_from: "2026-01-01",
  };
  const row = (overtime_rate_minor: number) =>
    compensationSchema.parse({ ...base, overtime_rate_minor });
  expect(overtimeModeFor(undefined)).toBe("multiplier");
  expect(overtimeModeFor(row(0))).toBe("multiplier");
  expect(overtimeModeFor(row(1500))).toBe("multiplier");
  expect(overtimeModeFor(row(1800))).toBe("fixed");
});
test("a multiplier lets the server work out the overtime rate; a fixed rate is sent as typed", () => {
  const row = compensationSchema.parse({
    id: 1,
    employee_id: 7,
    pay_type: "hourly",
    rate_minor: 5000,
    currency: "AED",
    overtime_rate_minor: 7500,
    overtime_multiplier: 1.5,
    effective_from: "2026-01-01",
  });
  const form = compensationDefaults(row, "AED");
  expect(form.overtime_mode).toBe("multiplier");
  expect(compensationPayload(form, row)).toMatchObject({
    overtime_rate_minor: 0,
    overtime_multiplier: 1.5,
  });
  expect(
    compensationPayload(
      { ...form, overtime_mode: "fixed", overtime_rate: "80", overtime_multiplier: "1.6" },
      row,
    ),
  ).toMatchObject({ overtime_rate_minor: 8000, overtime_multiplier: 1.6 });
});

test("sunday multiplier is stored in the agreement meta, kept when set and removed when cleared", () => {
  const row = compensationSchema.parse({
    id: 1,
    employee_id: 7,
    pay_type: "hourly",
    rate_minor: 5000,
    currency: "AED",
    effective_from: "2026-01-01",
    meta_json: { keep: 1, sunday_multiplier: 2 },
  });
  const form = compensationDefaults(row, "AED");
  expect(form.sunday_multiplier).toBe("2");
  expect(compensationPayload(form, row).meta_json).toMatchObject({ keep: 1, sunday_multiplier: 2 });
  const cleared = compensationPayload({ ...form, sunday_multiplier: "" }, row).meta_json;
  expect(cleared).toMatchObject({ keep: 1 });
  expect(cleared).not.toHaveProperty("sunday_multiplier");
  expect(compensationDefaults(undefined, "AED").sunday_multiplier).toBe("");
});

test("pay mode safeguards classify supported, costing-restricted, and unsupported modes accurately", () => {
  expect(isSupportedNewPayType("monthly_salary")).toBe(true);
  expect(isSupportedNewPayType("daily")).toBe(true);
  expect(isSupportedNewPayType("commission")).toBe(false);
  expect(isSupportedNewPayType("hybrid")).toBe(false);
  expect(isSupportedNewPayType("monthly_timesheet_hours")).toBe(false);
  expect(isSupportedNewPayType("monthly_hourly_prorated")).toBe(false);
  expect(isSupportedNewPayType("shift")).toBe(false);
  expect(isSupportedNewPayType("piece_rate")).toBe(false);
  expect(isSupportedNewPayType("project_fixed")).toBe(false);
  expect(isSupportedTimesheetCostPayType("commission")).toBe(false);
  expect(isSupportedTimesheetCostPayType("hybrid")).toBe(false);
  expect(isSupportedTimesheetCostPayType("hourly")).toBe(true);
  expect(
    unsupportedDailyOptionReason({ daily_method: "PROPORTIONAL" }, 8),
  ).toMatch(/PROPORTIONAL/i);
  expect(
    unsupportedDailyOptionReason({ daily_full_threshold: 10 }, 8),
  ).toMatch(/full-day threshold/i);
  expect(
    unsupportedDailyOptionReason({ daily_method: "THRESHOLD" }, 8),
  ).toBeNull();
  const legacy = compensationSchema.parse({
    id: 5,
    employee_id: 7,
    pay_type: "monthly_timesheet_hours",
    rate_minor: 500000,
    currency: "AED",
    effective_from: "2025-01-01",
    meta_json: { prorate_by_hours: true },
  });
  expect(payrollSupportIssue(legacy)).toMatch(/not supported/i);
  expect(compensationSupportIssue(legacy)).toMatch(/not supported/i);
  expect(automaticCostingSupportIssue(legacy)).toMatch(/project or site/i);
  expect(automaticCostingSupportIssue(legacy)).not.toMatch(/role/i);
  const commission = compensationSchema.parse({
    id: 6,
    employee_id: 7,
    pay_type: "commission",
    rate_minor: 500000,
    currency: "AED",
    effective_from: "2026-01-01",
    payroll_calculation_supported: false,
    automatic_timesheet_costing_supported: false,
    calculation_supported: false,
  });
  expect(payrollSupportIssue(commission)).toMatch(/not supported/i);
  expect(automaticCostingSupportIssue(commission)).toMatch(/project or site/i);
  expect(automaticCostingSupportIssue(commission)).not.toMatch(/role/i);
  const hourly = compensationSchema.parse({
    id: 7,
    employee_id: 7,
    pay_type: "hourly",
    rate_minor: 5000,
    currency: "AED",
    effective_from: "2026-01-01",
  });
  expect(payrollSupportIssue(hourly)).toBeNull();
  expect(automaticCostingSupportIssue(hourly)).toBeNull();
  const form = compensationDefaults(legacy, "AED");
  expect(compensationPayload(form, legacy).meta_json).toMatchObject({
    prorate_by_hours: true,
  });
  expect(compensationDefaults(undefined, "AED")).toMatchObject({
    daily_method: "THRESHOLD",
    daily_full_threshold: "",
    daily_half_threshold: "",
  });
});
