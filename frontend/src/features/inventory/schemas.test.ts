import { expect, test } from "vitest";
import {
  adjustFormSchema,
  movementPayload,
  movementReference,
  type AdjustForm,
} from "./schemas";

const form: AdjustForm = {
  reason: "purchase",
  direction: "in",
  quantity_milli: 2500,
  unit_cost_minor: 1250,
  note: "  Weekly order ",
  movement_date: "2026-10-05",
};

test("the form needs a positive quantity and a real date", () => {
  expect(adjustFormSchema.safeParse(form).success).toBe(true);
  expect(
    adjustFormSchema.safeParse({ ...form, quantity_milli: null }).success,
  ).toBe(false);
  expect(
    adjustFormSchema.safeParse({ ...form, quantity_milli: 0 }).success,
  ).toBe(false);
  expect(
    adjustFormSchema.safeParse({ ...form, quantity_milli: -5 }).success,
  ).toBe(false);
  expect(
    adjustFormSchema.safeParse({ ...form, movement_date: "2026-02-30" })
      .success,
  ).toBe(false);
  expect(adjustFormSchema.safeParse({ ...form, reason: "sale" }).success).toBe(
    false,
  );
});

test("payload sign comes from the direction and the unit cost only travels with purchases", () => {
  expect(movementPayload(7, form)).toEqual({
    item_id: 7,
    quantity_milli: 2500,
    reason: "purchase",
    unit_cost_minor: 1250,
    note: "Weekly order",
    movement_date: "2026-10-05",
  });
  expect(
    movementPayload(7, {
      ...form,
      direction: "out",
      reason: "adjustment",
      note: "",
    }),
  ).toEqual({
    item_id: 7,
    quantity_milli: -2500,
    reason: "adjustment",
    movement_date: "2026-10-05",
  });
  expect(
    movementPayload(7, { ...form, unit_cost_minor: null }),
  ).not.toHaveProperty("unit_cost_minor");
});

test("references are plain text built from the type and id", () => {
  expect(movementReference("sale", 12)).toBe("Sale 12");
  expect(movementReference("invoice", "INV-7")).toBe("Invoice INV-7");
  expect(movementReference("goods_ledger", 3)).toBe("Goods ledger 3");
  expect(movementReference(null, 3)).toBe("");
  expect(movementReference("sale", null)).toBe("");
});
