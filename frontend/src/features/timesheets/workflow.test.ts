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
