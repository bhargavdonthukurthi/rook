import { test, expect } from "vitest";
import { executeWeek } from "./workflow";
test("concurrent non-atomic save records each success/failure without retries and waits for all receipts", async () => {
  const calls: string[] = [];
  const result = await executeWeek(
    [
      { kind: "delete", id: 1, label: "Removed entry #1" },
      {
        kind: "save",
        label: "Monday / Site",
        body: { employee_id: 7, work_date: "2026-10-12", total_hours: 8 },
      },
      {
        kind: "save",
        label: "Tuesday / Site",
        body: { employee_id: 7, work_date: "2026-10-13", total_hours: 8 },
      },
    ],
    async (op) => {
      calls.push(op.label);
      if (op.label === "Monday / Site") throw Error("Denied");
      return op.kind === "save" ? { id: 42 } : undefined;
    },
  );
  expect(calls).toHaveLength(3);
  expect(result.map((r) => [r.operation.label, r.ok, r.id])).toEqual([
    ["Removed entry #1", true, 1],
    ["Monday / Site", false, undefined],
    ["Tuesday / Site", true, 42],
  ]);
});

test("atomic week save sends one request and reports every operation together", async () => {
  const sent: unknown[] = [];
  const { executeWeekAtomic } = await import("./workflow");
  const { ApiError } = await import("../../api/errors");
  const ops = [
    { kind: "delete", id: 1, label: "Removed entry #1" },
    {
      kind: "save",
      id: 5,
      label: "Mon",
      body: { employee_id: 7, work_date: "2026-10-12", total_hours: 8 },
    },
    {
      kind: "save",
      label: "Tue",
      body: { employee_id: 7, work_date: "2026-10-13", total_hours: 4 },
    },
  ] as const;
  const ok = await executeWeekAtomic(ops, async (entries, deleteIds) => {
    sent.push({ entries, deleteIds });
    return { entries: [{ id: 42, work_date: "2026-10-13", project_id: null }] };
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    deleteIds: [1],
    entries: [{ id: 5, work_date: "2026-10-12" }, { work_date: "2026-10-13" }],
  });
  expect(ok.rejected).toBe(false);
  expect(ok.receipts.map((r) => [r.operation.label, r.ok, r.id])).toEqual([
    ["Removed entry #1", true, 1],
    ["Mon", true, 5],
    ["Tue", true, 42],
  ]);
  const refused = await executeWeekAtomic(ops, async () => {
    throw new ApiError(400, "Denied");
  });
  expect(refused.rejected).toBe(true);
  expect(refused.receipts.every((r) => !r.ok)).toBe(true);
  const unknown = await executeWeekAtomic(ops, async () => {
    throw new TypeError("network down");
  });
  expect(unknown.rejected).toBe(false);
});
