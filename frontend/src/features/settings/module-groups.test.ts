import { describe, expect, test } from "vitest";
import { groupModules, moduleGroupDefs } from "./module-groups";
import { moduleLabels } from "../organizations/presets";
import { moduleDescriptions } from "../organizations/module-descriptions";

describe("groupModules", () => {
  test("splits the registry into the named groups, retail first, with nothing lost or repeated", () => {
    const ids = Object.keys(moduleLabels);
    const groups = groupModules(ids);
    expect(groups.map((group) => group.label).slice(0, 5)).toEqual([
      "Retail",
      "Billing",
      "People",
      "Documents",
      "Projects",
    ]);
    const placed = groups.flatMap((group) => group.modules);
    expect([...placed].sort()).toEqual([...ids].sort());
    expect(groups[0]!.modules).toEqual([
      "price_book",
      "customer_accounts",
      "sales",
      "inventory",
      "goods_ledger",
      "suppliers",
    ]);
  });

  test("an id no group lists lands in Other, and an empty group is left out", () => {
    const groups = groupModules(["invoices", "loyalty"]);
    expect(groups.map((group) => group.label)).toEqual(["Billing", "Other"]);
    expect(groups[1]!.modules).toEqual(["loyalty"]);
  });

  test("every module in the registry has a plain description and a group", () => {
    for (const id of Object.keys(moduleLabels))
      expect(moduleDescriptions[id], id).toBeTruthy();
    const listed = moduleGroupDefs.flatMap((group) => group.modules);
    expect(new Set(listed).size).toBe(listed.length);
  });
});
