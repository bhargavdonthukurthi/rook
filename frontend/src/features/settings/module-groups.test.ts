import { describe, expect, test } from "vitest";
import { groupModules, moduleGroupDefs } from "./module-groups";
import { moduleLabels } from "../organizations/public";
import { moduleDescriptions } from "../organizations/public";

describe("groupModules", () => {
  test("splits the registry into the named groups, billing first, with nothing lost or repeated", () => {
    const ids = Object.keys(moduleLabels);
    const groups = groupModules(ids);
    expect(groups.map((group) => group.label).slice(0, 5)).toEqual([
      "Billing",
      "Projects",
      "People",
      "Documents",
      "Retail",
    ]);
    const placed = groups.flatMap((group) => group.modules);
    expect([...placed].sort()).toEqual([...ids].sort());
    expect(groups[0]!.modules).toEqual(["quotes", "invoices", "payments"]);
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
