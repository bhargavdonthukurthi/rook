import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("Data & Export documents the modular ZIP archive, bulk importers, and full JSON snapshot", async () => {
  await coreSetup("/org/21/settings/data");
  const jsonDescription = (
    await screen.findByText(/Includes organization configuration/)
  ).closest("p") as HTMLElement;
  const text = jsonDescription.textContent?.replace(/\s+/g, " ") ?? "";
  for (const part of [
    "clients, suppliers",
    "contracts",
    "price book",
    "inventory movements",
    "payroll",
    "timesheets",
    "never secrets",
    "audit events",
  ]) {
    expect(text).toContain(part);
  }
  expect(
    screen.getByRole("button", { name: "Download .zip archive" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Export to JSON" })).toBeVisible();
});

test("Data & Export offers modular CSV bundle datasets and bulk spreadsheet import buttons", async () => {
  await coreSetup("/org/21/settings/data", "owner", [
    "clients",
    "suppliers",
    "employees",
    "timesheets",
  ]);
  expect(
    await screen.findByRole("heading", { name: "Modular ZIP backup archive" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Import Clients" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Import Suppliers" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Import Employees" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Import Timesheets" }),
  ).toBeVisible();
});
