import { expect, test } from "vitest";
import { navigation } from "./module-registry";
test("all roles can reach shared settings from mobile navigation and nested feature pages stay selected", () => {
  const items = navigation(21, ["dashboard", "invoices"], "/org/21/invoices/6");
  expect(items.find((item) => item.label === "Settings")?.href).toBe(
    "/org/21/settings",
  );
  expect(items.find((item) => item.label === "Invoices")?.current).toBe(true);
  expect(items.find((item) => item.label === "Projects")).toBeUndefined();
});
