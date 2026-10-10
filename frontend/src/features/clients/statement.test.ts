import { expect, test } from "vitest";
import {
  clientDocumentSchema,
  projectSchema,
  clientSchema,
} from "../../api/resource-schemas";
import { buildStatement, statementPdfSpec } from "./statement";
const project = projectSchema.parse({
  id: 3,
  org_id: 21,
  name: "Site",
  contract_value: 10.001,
  contract_value_minor: 10001,
  start_date: "2026-10-10",
});
const document = (
  id: number,
  currency: string,
  changes: Record<string, unknown> = {},
) =>
  clientDocumentSchema.parse({
    id,
    kind: "invoice",
    reference: `INV-${id}`,
    project_id: 3,
    project: "Site",
    status: "draft",
    issue_date: "2026-10-10",
    currency,
    total: 1,
    total_minor: currency === "JPY" ? 1 : currency === "KWD" ? 1001 : 100,
    balance_due: 0.5,
    balance_due_minor: currency === "JPY" ? 0 : currency === "KWD" ? 501 : 50,
    retention_amount: 0.1,
    ...changes,
  });
test("statement groups zero, two and three exponent currencies; all invoice kinds included, quotes excluded, no combined total", () => {
  const model = buildStatement(
    "KWD",
    [project],
    [
      document(1, "JPY", { status: "void" }),
      document(2, "USD", {
        status: "paid_retention",
        retention_status: "held",
      }),
      document(3, "KWD", { status: "paid", retention_status: "released" }),
      document(4, "USD", { kind: "quote" }),
    ],
  );
  expect(model.groups.map((g) => g.currency)).toEqual(["JPY", "KWD", "USD"]);
  expect(model.groups.find((g) => g.currency === "KWD")).toMatchObject({
    contract: 10001,
    billed: 1001,
    released: 100,
    held: 0,
  });
  expect(model.groups.find((g) => g.currency === "USD")).toMatchObject({
    contract: 0,
    billed: 100,
    held: 10,
    outstanding: 50,
  });
  expect(model.groups.find((g) => g.currency === "JPY")).toMatchObject({
    billed: 1,
  });
  expect(model).not.toHaveProperty("grandTotal");
  expect(
    model.projects
      .find((p) => p.project.id === 3)
      ?.groups.map((g) => g.currency),
  ).toEqual(["JPY", "KWD", "USD"]);
  const spec = statementPdfSpec(
    { id: 21, name: "Alpha", email: "a@test", phone: "123" },
    clientSchema.parse({ id: 4, name: "Legal", address: "First\nSecond" }),
    model,
    "2026-10-10",
  );
  expect(spec.title).toBe("STATEMENT OF ACCOUNT");
  expect(JSON.stringify(spec.blocks)).toContain(
    "DETAILED INVOICING & RETENTION HISTORY",
  );
  expect(JSON.stringify(spec.blocks)).toContain("PROJECTS SUMMARY");
  expect(JSON.stringify(spec.blocks)).toContain("RELEASED");
  expect(spec.blocks.filter((b) => b.type === "table")).toHaveLength(3);
});
test("held inclusion predicate is paid_retention plus held; no exchange-rate conversion; safe integer overflow is explicit", () => {
  const model = buildStatement(
    "AED",
    [],
    [
      document(1, "USD", { status: "draft", retention_status: "held" }),
      document(2, "USD", { status: "paid", retention_status: "released" }),
    ],
  );
  expect(model.groups[0]).toMatchObject({
    currency: "USD",
    billed: 200,
    held: 0,
    released: 10,
  });
  expect(() =>
    buildStatement(
      "USD",
      [],
      [
        document(1, "USD", { total_minor: Number.MAX_SAFE_INTEGER }),
        document(2, "USD"),
      ],
    ),
  ).toThrow();
});
test("conflicting display metadata never changes stored currency/exponent and is disclosed in PDF", () => {
  const d = document(1, "JPY", {
    meta_json: { currency: "KWD" },
    total_minor: 5,
    balance_due_minor: 3,
  });
  const model = buildStatement("AED", [], [d]);
  expect(model.groups[0]).toMatchObject({
    currency: "JPY",
    billed: 5,
    outstanding: 3,
  });
  expect(model.currencyConflict).toBe(true);
  expect(d.meta_json.currency).toBe("KWD");
  const spec = statementPdfSpec(
    { id: 21, name: "Alpha" },
    clientSchema.parse({ id: 4, name: "Legal" }),
    model,
    "2026-10-10",
  );
  expect(JSON.stringify(spec.blocks)).toContain(
    "Stored document currency is used",
  );
});

test("statement summary uses compact rows per currency without a combined currency amount", () => {
  const model = buildStatement(
    "KWD",
    [project],
    [document(1, "JPY"), document(2, "USD"), document(3, "KWD")],
  );
  const spec = statementPdfSpec(
    { id: 21, name: "Alpha" },
    clientSchema.parse({ id: 4, name: "Client" }),
    model,
    "2026-10-10",
  );
  const summary = spec.blocks.find(
    (b) => b.type === "table" && b.table.label === "SUMMARY BY CURRENCY",
  );
  expect(summary?.type === "table" ? summary.table.rows : undefined).toEqual([
    ["JPY", "JPY 0", "JPY 1", "JPY 0", "JPY 0", "JPY 0"],
    ["KWD", "KWD 10.001", "KWD 1.001", "KWD 0.000", "KWD 0.000", "KWD 0.501"],
    ["USD", "USD 0.00", "USD 1.00", "USD 0.00", "USD 0.00", "USD 0.50"],
  ]);
});
