import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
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
  // The retail preset already satisfies the rules: Sales is on, so Customer accounts is locked, and Clients too.
  expect(box("Sales")).toBeChecked();
  expect(box("Customer accounts")).toBeChecked();
  expect(box("Customer accounts")).toBeDisabled();
  expect(box("Clients")).toBeChecked();
  expect(box("Clients")).toBeDisabled();
  await user.click(box("Sales"));
  expect(box("Customer accounts")).toBeEnabled();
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
  await user.click(box("Sales"));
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

test("every module checkbox has a one-line description and says what it needs", async () => {
  const { user } = await coreSetup("/organizations/new");
  await screen.findByLabelText("Business type");
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  expect(
    screen.getByText(/Your items and prices\. Needed for stock\./),
  ).toBeVisible();
  expect(
    screen.getByText(/Credit sales, payments and a statement for each customer\. Needs Clients\./),
  ).toBeVisible();
  expect(screen.getByText(/Stock on hand; only for items where you turn on Track stock\. Needs Price book\./)).toBeVisible();
});

test("switching the business type without touching the modules just applies the new defaults", async () => {
  const { user } = await coreSetup("/organizations/new");
  await screen.findByLabelText("Business type");
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(box("Price book")).toBeChecked();
  expect(box("Projects")).not.toBeChecked();
});

test("switching the business type after choosing modules by hand asks before replacing them", async () => {
  const { user } = await coreSetup("/organizations/new");
  await screen.findByLabelText("Business type");
  await user.click(box("Letters"));
  expect(box("Letters")).toBeChecked();
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  const dialog = await screen.findByRole("alertdialog", {
    name: "Replace your module choices with the Retail defaults?",
  });
  // Nothing has changed yet (the page behind the dialog is hidden from the accessibility tree).
  const behind = (name: string) =>
    screen.getByRole("checkbox", { name, hidden: true });
  expect(behind("Letters")).toBeChecked();
  expect(behind("Projects")).toBeChecked();
  expect(behind("Price book")).not.toBeChecked();
  await user.click(
    within(dialog).getByRole("button", { name: "Keep my choices" }),
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(box("Letters")).toBeChecked();
  expect(box("Projects")).toBeChecked();
  expect(box("Price book")).not.toBeChecked();
  // The business type itself did change.
  expect(
    (screen.getByLabelText("Business type") as HTMLInputElement).value,
  ).toBe("Direct Sales & Quick Retail");

  // Choosing another type asks again, and Replace applies that type's modules.
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Digital Agency & IT Consulting",
  );
  const again = await screen.findByRole("alertdialog", {
    name: "Replace your module choices with the Agency defaults?",
  });
  await user.click(within(again).getByRole("button", { name: "Replace" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(box("Letters")).not.toBeChecked();
  expect(box("Employees")).toBeChecked();
  // Defaults are in place, so the next switch needs no question.
  await chooseOption(
    user,
    screen.getByLabelText("Business type"),
    "Direct Sales & Quick Retail",
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(box("Price book")).toBeChecked();
});
