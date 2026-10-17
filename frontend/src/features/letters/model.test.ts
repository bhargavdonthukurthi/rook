import { test, expect } from "vitest";
import {
  letterTypes,
  letterFormSchema,
  letterData,
  letterDefaults,
  letterParagraphs,
  documentId,
  offerParagraphs,
  undertakingSpec,
} from "./model";
import { employeeSchema } from "../employees/model";
test("nine active templates only expose their source conditional fields", () => {
  expect(letterTypes).toHaveLength(9);
  for (const t of letterTypes) {
    const d = letterData({
      ...letterDefaults("Org", "2026-10-16"),
      type: t,
      employee_name: "Ada",
      joining_date: "2020-01-01",
      last_working_day: "2026-10-16",
      new_role: "Lead",
      new_salary: "123.456",
    });
    expect("joining_date" in d).toBe(
      ["experience", "relieving", "termination"].includes(t),
    );
    expect("new_role" in d).toBe(t === "promotion");
    expect("new_salary" in d).toBe(t === "salaryRevision");
  }
});
test("templates preserve disciplinary, settlement and unchanged terms clauses", () => {
  const d = {
    employee_name: "Ada",
    position: "Engineer",
    company_name: "Org",
    details: "Reason",
  };
  expect(letterParagraphs("warning", "Org", "KWD", d).join(" ")).toContain(
    "up to and including termination of employment",
  );
  expect(letterParagraphs("termination", "Org", "KWD", d).join(" ")).toContain(
    "Final settlement will be processed per company policy.",
  );
  expect(
    letterParagraphs("salaryRevision", "Org", "KWD", {
      ...d,
      new_salary: 123.456,
    }).join(" "),
  ).toContain("123.456");
  expect(
    offerParagraphs("Org", "USD", {
      candidate_name: "Ada",
      position: "Engineer",
      salary: 100,
      start_date: "2026-11-01",
    }).join(" "),
  ).toContain("background checks");
});
test("hidden document identities stay blank and passport precedes national ID", () => {
  const e = employeeSchema.parse({
    id: 1,
    org_id: 21,
    name: "Ada",
    passport_number: "P123",
    national_id: "N123",
    pii_masked: true,
  });
  expect(documentId(e)).toBe("");
  expect(documentId({ ...e, pii_masked: false })).toBe("P123");
  expect(documentId({ ...e, pii_masked: false, passport_number: "" })).toBe(
    "N123",
  );
  expect(documentId({ ...e, pii_masked: false, pii_unavailable: true })).toBe(
    "",
  );
});
test("undertaking keeps liability clause and prints blank identity without mask", () => {
  const e = employeeSchema.parse({
    id: 1,
    org_id: 21,
    name: "Ada",
    pii_masked: true,
    passport_number: "••123",
  });
  const spec = undertakingSpec(
    { id: 21, name: "Org", currency: "USD" },
    {
      ...letterDefaults("Org", "2026-10-16"),
      client_name: "Contractor",
      worker_ids: [1],
    },
    [e],
  );
  const text = JSON.stringify(spec.blocks);
  expect(text).toContain("all the liabilities and claims");
  expect(text).not.toContain("••");
});

test("employment date validation applies only to the three source templates which display those fields", () => {
  for (const stale of ["", "not-a-date", "2026-02-30"]) {
    const values = {
      ...letterDefaults("Org", "2026-10-17"),
      employee_name: "Ada",
      client_name: "Contractor",
      worker_ids: [1],
      joining_date: stale,
      last_working_day: stale,
    };
    for (const type of [
      "promotion",
      "salaryRevision",
      "warning",
      "recommendation",
      "appreciation",
      "undertaking",
    ] as const)
      expect(letterFormSchema.safeParse({ ...values, type }).success).toBe(
        true,
      );
    for (const type of ["experience", "relieving", "termination"] as const)
      expect(letterFormSchema.safeParse({ ...values, type }).success).toBe(
        false,
      );
  }
});
