import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import { chooseOption } from "../../test/select";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  autoEnabledNotice,
  blockedOffNotice,
  enabledDependents,
  missingRequirements,
  withRequirements,
} from "./module-rules";
import { presets } from "./presets";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const box = (name: string) => screen.getByRole("checkbox", { name });

test("selecting Inventory checks Price book and locks it; clearing Inventory unlocks it", async () => {
  const { user } = await coreSetup("/organizations/new");
  await screen.findByLabelText("Business type");
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Professional Services",
  );
  expect(box("Price book")).not.toBeChecked();
  await user.click(box("Inventory"));
  expect(box("Inventory")).toBeChecked();
  expect(box("Price book")).toBeChecked();
  expect(box("Price book")).toBeDisabled();
  expect(screen.getByText(/Required by Inventory/)).toBeVisible();
  await user.click(box("Inventory"));
  expect(box("Inventory")).not.toBeChecked();
  expect(box("Price book")).toBeEnabled();
  expect(box("Price book")).toBeChecked();
});

test("Clients stays on while Customer accounts or Goods held is selected", async () => {
  const { user } = await coreSetup("/organizations/new");
  await screen.findByLabelText("Business type");
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  // The retail preset already satisfies the rules: Customer accounts is on, so Clients is locked.
  expect(box("Customer accounts")).toBeChecked();
  expect(box("Clients")).toBeChecked();
  expect(box("Clients")).toBeDisabled();
  await user.click(box("Customer accounts"));
  expect(box("Clients")).toBeEnabled();
  await user.click(box("Goods held"));
  expect(box("Clients")).toBeChecked();
  expect(box("Clients")).toBeDisabled();
});

test("selecting Goods held with Clients off turns Clients on", async () => {
  const { user } = await coreSetup("/organizations/new");
  await screen.findByLabelText("Business type");
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  await user.click(box("Customer accounts"));
  await user.click(box("Clients"));
  expect(box("Clients")).not.toBeChecked();
  await user.click(box("Goods held"));
  expect(box("Clients")).toBeChecked();
});

test("every preset is a valid module set", () => {
  for (const preset of Object.values(presets))
    for (const id of preset.modules)
      expect(missingRequirements(id, preset.modules)).toEqual([]);
});

test("rule helpers", () => {
  expect(missingRequirements("inventory", ["clients"])).toEqual(["price_book"]);
  expect(missingRequirements("inventory", ["price_book"])).toEqual([]);
  expect(missingRequirements("invoices", [])).toEqual([]);
  expect(
    enabledDependents("clients", ["customer_accounts", "goods_ledger"]),
  ).toEqual(["customer_accounts", "goods_ledger"]);
  expect(enabledDependents("price_book", ["clients"])).toEqual([]);
  expect(withRequirements(["inventory", "goods_ledger"]).sort()).toEqual([
    "clients",
    "goods_ledger",
    "inventory",
    "price_book",
  ]);
  expect(autoEnabledNotice("inventory", ["price_book"])).toBe(
    "Inventory needs Price book, so Price book was turned on too.",
  );
  expect(
    blockedOffNotice("clients", ["customer_accounts", "goods_ledger"]),
  ).toBe(
    "Clients cannot be turned off while Customer accounts and Goods held are on. Turn them off first.",
  );
});
