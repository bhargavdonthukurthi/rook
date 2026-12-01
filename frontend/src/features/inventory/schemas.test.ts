import { expect, test } from "vitest";
import type { Item } from "../../api/items";
import {
  adjustDialogSchema,
  adjustFormSchema,
  canRemoveFor,
  movementPayload,
  movementReference,
  reasonLabels,
  startTrackingPayload,
  suggestedReason,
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

test("every manual reason has a plain label and only adjustments and returns can remove stock", () => {
  expect(reasonLabels).toEqual({
    opening: "Opening stock (what you already have)",
    purchase: "Purchase / received from supplier",
    adjustment: "Adjustment (count correction)",
    return: "Customer return",
  });
  expect(canRemoveFor("opening")).toBe(false);
  expect(canRemoveFor("purchase")).toBe(false);
  expect(canRemoveFor("adjustment")).toBe(true);
  expect(canRemoveFor("return")).toBe(false);
});

test("the suggested reason is Opening stock until an item has movements, then Purchase", () => {
  expect(suggestedReason(null, undefined)).toBe("purchase");
  expect(suggestedReason({ track_stock: false }, undefined)).toBe("opening");
  expect(suggestedReason({ track_stock: true }, false)).toBe("opening");
  expect(suggestedReason({ track_stock: true }, true)).toBe("purchase");
  // Still loading the history: Purchase until it says otherwise.
  expect(suggestedReason({ track_stock: true }, undefined)).toBe("purchase");
});

test("the dialog form needs an item and refuses to remove opening stock or purchases", () => {
  const values = { ...form, item_id: 7 };
  expect(adjustDialogSchema.safeParse(values).success).toBe(true);
  expect(
    adjustDialogSchema.safeParse({ ...values, item_id: null }).success,
  ).toBe(false);
  expect(
    adjustDialogSchema.safeParse({ ...values, direction: "out" }).success,
  ).toBe(false);
  expect(
    adjustDialogSchema.safeParse({
      ...values,
      direction: "out",
      reason: "adjustment",
    }).success,
  ).toBe(true);
});

test("starting to track an item re-sends it unchanged with only track_stock switched on", () => {
  const loaded: Item = {
    id: 4,
    name: "Salt",
    sku: "SALT-1",
    barcode: "123",
    unit: "bag",
    category: "Pantry",
    price_minor: 1500,
    cost_price_minor: 250,
    tax_rate: 5,
    track_stock: false,
    reorder_level_milli: 2000,
    archived_at: null,
    stock_on_hand_milli: null,
    meta_json: { keep: { nested: 1 } },
    created_at: null,
    updated_at: null,
  };
  expect(startTrackingPayload(loaded)).toEqual({
    name: "Salt",
    sku: "SALT-1",
    barcode: "123",
    unit: "bag",
    category: "Pantry",
    price_minor: 1500,
    cost_price_minor: 250,
    tax_rate: 5,
    track_stock: true,
    reorder_level_milli: 2000,
    // The item dialog always stamps the explicit type (no type stored means product).
    meta_json: { keep: { nested: 1 }, item_type: "product" },
  });
});
