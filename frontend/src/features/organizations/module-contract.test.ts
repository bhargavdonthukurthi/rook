import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { moduleRegistry, moduleVisible, navigation } from "../../app/module-registry";
import { moduleDescriptions } from "./module-descriptions";
import {
  moduleRequires,
  normalizeModuleId,
  withRequirements,
} from "./module-rules";
import { moduleLabels, presets } from "./presets";

function parseRustStringArray(source: string, constName: string): string[] {
  const re = new RegExp(
    `pub const ${constName}[^=]*=\\s*\\[([\\s\\S]*?)\\];`,
    "m",
  );
  const match = source.match(re);
  if (!match?.[1]) throw new Error(`Could not find ${constName} in modules.rs`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

describe("cross-layer module contract (Rust <-> React)", () => {
  const rustModulesPath = path.resolve(
    process.cwd(),
    "../rust_api/src/modules.rs",
  );
  const rustSrc = readFileSync(rustModulesPath, "utf8");

  test("React moduleLabels and moduleRegistry match Rust CANONICAL_MODULE_IDS exactly (19 IDs)", () => {
    const rustIds = parseRustStringArray(rustSrc, "CANONICAL_MODULE_IDS");
    expect(rustIds).toHaveLength(19);
    expect(Object.keys(moduleLabels)).toEqual(rustIds);
    expect(moduleRegistry.map((m) => m.id)).toEqual(rustIds);
    for (const id of rustIds) {
      expect(moduleDescriptions[id]).toBeTruthy();
    }
    const payApp = moduleRegistry.find((m) => m.id === "payment_applications");
    expect(payApp?.route).toBe("payment-applications");
  });

  test("all 5 business-type presets match between Rust and React", () => {
    expect([...presets.subcontractor.modules]).toEqual(
      parseRustStringArray(rustSrc, "SUBCONTRACTOR_PRESET_MODULES"),
    );
    expect([...presets.agency.modules]).toEqual(
      parseRustStringArray(rustSrc, "AGENCY_PRESET_MODULES"),
    );
    expect([...presets.professional.modules]).toEqual(
      parseRustStringArray(rustSrc, "PROFESSIONAL_PRESET_MODULES"),
    );
    expect([...presets.retail.modules]).toEqual(
      parseRustStringArray(rustSrc, "RETAIL_PRESET_MODULES"),
    );
    expect([...presets.custom.modules]).toEqual(
      parseRustStringArray(rustSrc, "CANONICAL_MODULE_IDS"),
    );
  });

  test("dependencies match Rust module_dependencies and navigation preserves /payment-applications URL", () => {
    expect(moduleRequires.timesheets).toEqual(["employees"]);
    expect(moduleRequires.payroll).toEqual(["employees"]);
    expect(moduleRequires.payment_applications).toEqual([
      "projects",
      "invoices",
    ]);
    expect(withRequirements(["payment_applications"]).sort()).toEqual([
      "invoices",
      "payment_applications",
      "projects",
    ]);
    expect(normalizeModuleId("payment-applications")).toBe(
      "payment_applications",
    );

    // Broad visibility fallbacks are gone: invoices alone must NOT show payment_applications
    expect(moduleVisible("payment_applications", ["invoices"])).toBe(false);
    expect(moduleVisible("payment_applications", ["projects", "invoices"])).toBe(
      false,
    );
    expect(
      moduleVisible("payment_applications", [
        "payment_applications",
        "projects",
        "invoices",
      ]),
    ).toBe(true);
    expect(moduleVisible("timesheets", ["projects"])).toBe(false);
    expect(moduleVisible("timesheets", ["employees"])).toBe(false);
    expect(moduleVisible("timesheets", ["timesheets", "employees"])).toBe(true);
    expect(moduleVisible("payroll", ["employees"])).toBe(false);
    expect(moduleVisible("payroll", ["payroll", "employees"])).toBe(true);

    const nav = navigation(
      21,
      ["payment_applications", "projects", "invoices"],
      "/org/21/payment-applications",
      "owner",
    );
    const payAppNav = nav.find((i) => i.label === "Payment Applications");
    expect(payAppNav?.href).toBe("/org/21/payment-applications");
    expect(payAppNav?.current).toBe(true);
  });
});
