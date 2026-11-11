import { describe, it, expect } from "vitest";
import {
  parseRetailStaffConfig,
  writeRetailStaffConfig,
  resolveActiveOutlet,
  resolveActiveSalesperson,
} from "./outlets-staff";

describe("outlets-staff domain", () => {
  it("parses empty or missing metadata gracefully", () => {
    const config = parseRetailStaffConfig(null);
    expect(config.outlets).toEqual([]);
    expect(config.salespersons).toEqual([]);
    expect(config.default_outlet).toBe("");
    expect(config.default_salesperson).toBe("");
  });

  it("parses configured outlets, salespersons and automatic defaults", () => {
    const config = parseRetailStaffConfig({
      outlets: [" Main Store ", "Branch 2", ""],
      salespersons: [" Nikith ", "Staff B"],
    });
    expect(config.outlets).toEqual(["Main Store", "Branch 2"]);
    expect(config.salespersons).toEqual(["Nikith", "Staff B"]);
    expect(config.default_outlet).toBe("Main Store");
    expect(config.default_salesperson).toBe("Nikith");
  });

  it("honors explicit default_outlet and default_salesperson", () => {
    const config = parseRetailStaffConfig({
      outlets: ["Main Store", "Branch 2"],
      salespersons: ["Nikith", "Staff B"],
      default_outlet: "Branch 2",
      default_salesperson: "Staff B",
    });
    expect(config.default_outlet).toBe("Branch 2");
    expect(config.default_salesperson).toBe("Staff B");
  });

  it("writes retail staff config into meta_json preserving other keys", () => {
    const initialMeta = { existing_key: "preserved", outlets: ["Old"] };
    const updated = writeRetailStaffConfig(initialMeta, {
      outlets: ["Downtown", "Airport"],
      default_outlet: "Airport",
      salespersons: ["John Doe"],
      default_salesperson: "John Doe",
    });

    expect(updated).toEqual({
      existing_key: "preserved",
      outlets: ["Downtown", "Airport"],
      default_outlet: "Airport",
      salespersons: ["John Doe"],
      default_salesperson: "John Doe",
    });
  });

  it("resolves active outlet with terminal priority", () => {
    const config = {
      outlets: ["Downtown", "Airport"],
      salespersons: [],
      default_outlet: "Downtown",
      default_salesperson: "",
    };

    expect(resolveActiveOutlet(config, "Airport Terminal 1")).toBe("Airport Terminal 1");
    expect(resolveActiveOutlet(config, "")).toBe("Downtown");
    expect(resolveActiveOutlet({ ...config, default_outlet: "" }, "")).toBe("Downtown");
    expect(resolveActiveOutlet({ ...config, outlets: [], default_outlet: "" }, "")).toBe("");
  });

  it("resolves active salesperson with terminal priority and configured defaults", () => {
    const config = {
      outlets: [],
      salespersons: ["Alice", "Bob"],
      default_outlet: "",
      default_salesperson: "Bob",
    };

    expect(resolveActiveSalesperson(config, "Charlie")).toBe("Charlie");
    expect(resolveActiveSalesperson(config, "")).toBe("Bob");
    expect(
      resolveActiveSalesperson({ ...config, default_salesperson: "" }, ""),
    ).toBe("Alice");
    expect(
      resolveActiveSalesperson(
        { ...config, salespersons: [], default_salesperson: "" },
        "",
      ),
    ).toBe("");
  });
});
