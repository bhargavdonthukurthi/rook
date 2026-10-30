import { expect, test } from "vitest";
import { daysHeld, daysHeldText, readStatus } from "./model";
import {
  editPayload,
  receiveFormSchema,
  receivePayload,
  releaseFormSchema,
} from "./schemas";
import type { GoodsHolding } from "../../api/goods";

test("daysHeld counts calendar days and never goes negative", () => {
  expect(daysHeld("2026-10-01", "2026-10-11")).toBe(10);
  expect(daysHeld("2026-10-11", "2026-10-11")).toBe(0);
  expect(daysHeld("2026-10-20", "2026-10-11")).toBe(0);
  expect(daysHeld("2026-02-27", "2026-03-01")).toBe(2);
  expect(daysHeld("not a date", "2026-10-11")).toBeUndefined();
  expect(daysHeldText(1)).toBe("1 day");
  expect(daysHeldText(3)).toBe("3 days");
});

test("the status filter defaults to held for unknown values", () => {
  expect(readStatus(null)).toBe("held");
  expect(readStatus("bogus")).toBe("held");
  expect(readStatus("all")).toBe("all");
  expect(readStatus("released")).toBe("released");
});

const valid = {
  client_id: "4",
  description: "  Tool box ",
  quantity_milli: 1500,
  unit: "",
  entry_date: "2026-10-30",
  ticket_ref: "",
  note: "",
};

test("receive form needs a customer, description and a positive quantity", () => {
  expect(receiveFormSchema.safeParse(valid).success).toBe(true);
  expect(
    receiveFormSchema.safeParse({ ...valid, quantity_milli: null }).success,
  ).toBe(false);
  expect(
    receiveFormSchema.safeParse({ ...valid, quantity_milli: 0 }).success,
  ).toBe(false);
  expect(receiveFormSchema.safeParse({ ...valid, client_id: "" }).success).toBe(
    false,
  );
  expect(
    receiveFormSchema.safeParse({ ...valid, entry_date: "2026-02-30" }).success,
  ).toBe(false);
  const parsed = receiveFormSchema.parse(valid);
  // Optional text is omitted rather than sent empty.
  expect(receivePayload(parsed)).toEqual({
    client_id: 4,
    description: "Tool box",
    quantity_milli: 1500,
    entry_date: "2026-10-30",
  });
});

test("release form caps the quantity at what is still held", () => {
  const schema = releaseFormSchema({ held_milli: 2500, unit: "kg" });
  const base = { quantity_milli: 2500, entry_date: "2026-10-30", note: "" };
  expect(schema.safeParse(base).success).toBe(true);
  const over = schema.safeParse({ ...base, quantity_milli: 2501 });
  expect(over.success).toBe(false);
  expect(over.error?.issues[0]?.message).toBe("Only 2.5 kg is still held.");
  expect(schema.safeParse({ ...base, quantity_milli: 0 }).success).toBe(false);
});

test("edit payload skips locked fields once releases exist", () => {
  const current = {
    description: "A",
    unit: "kg",
    ticket_ref: "T1",
    note: "",
    releases: [{ id: 1 }],
  } as unknown as GoodsHolding;
  expect(
    editPayload(
      { description: "B", unit: "g", ticket_ref: "T2", note: "n" },
      current,
    ),
  ).toEqual({ ticket_ref: "T2", note: "n" });
});
