import { describe, it, expect } from "vitest";
import {
  parseRetailStaffConfig,
  writeRetailStaffConfig,
  resolveActiveOutlet,
  resolveActiveSalesperson,
  resolveActiveVehicle,
} from "./outlets-staff";

describe("outlets-staff domain", () => {
  it("parses empty or missing metadata gracefully", () => {
    const config = parseRetailStaffConfig(null);
    expect(config.outlets).toEqual([]);
    expect(config.salespersons).toEqual([]);
    expect(config.vehicles).toEqual([]);
    expect(config.default_outlet).toBe("");
    expect(config.default_salesperson).toBe("");
    expect(config.default_vehicle).toBe("");
  });

  it("parses configured outlets, salespersons, vehicles and automatic defaults", () => {
    const config = parseRetailStaffConfig({
      outlets: [" Main Store ", "Branch 2", ""],
      salespersons: [" Nikith ", "Staff B"],
      vehicles: [
        { name: " Tata Ace (KA-05-1234) ", hint: " Driver Ramesh " },
        { name: " Delivery Van " },
      ],
    });
    expect(config.outlets).toEqual(["Main Store", "Branch 2"]);
    expect(config.salespersons).toEqual(["Nikith", "Staff B"]);
    expect(config.vehicles).toEqual([
      { name: "Tata Ace (KA-05-1234)", hint: "Driver Ramesh" },
      { name: "Delivery Van" },
    ]);
    expect(config.default_outlet).toBe("Main Store");
    expect(config.default_salesperson).toBe("Nikith");
    expect(config.default_vehicle).toBe("Tata Ace (KA-05-1234)");
  });

  it("honors explicit default_outlet, default_salesperson and default_vehicle", () => {
    const config = parseRetailStaffConfig({
      outlets: ["Main Store", "Branch 2"],
      salespersons: ["Nikith", "Staff B"],
      vehicles: [{ name: "Tata Ace" }, { name: "Delivery Van" }],
      default_outlet: "Branch 2",
      default_salesperson: "Staff B",
      default_vehicle: "Delivery Van",
    });
    expect(config.default_outlet).toBe("Branch 2");
    expect(config.default_salesperson).toBe("Staff B");
    expect(config.default_vehicle).toBe("Delivery Van");
  });

  it("writes retail staff config into meta_json preserving other keys", () => {
    const initialMeta = { existing_key: "preserved", outlets: ["Old"] };
    const updated = writeRetailStaffConfig(initialMeta, {
      outlets: ["Downtown", "Airport"],
      default_outlet: "Airport",
      salespersons: ["John Doe"],
      default_salesperson: "John Doe",
      vehicles: [{ name: "Tempo Trax", hint: "Driver Suresh" }],
      default_vehicle: "Tempo Trax",
    });

    expect(updated).toEqual({
      existing_key: "preserved",
      outlets: ["Downtown", "Airport"],
      default_outlet: "Airport",
      salespersons: ["John Doe"],
      default_salesperson: "John Doe",
      vehicles: [{ name: "Tempo Trax", hint: "Driver Suresh" }],
      default_vehicle: "Tempo Trax",
    });
  });

  it("resolves active outlet with terminal priority", () => {
    const config = {
      outlets: ["Downtown", "Airport"],
      salespersons: [],
      vehicles: [],
      default_outlet: "Downtown",
      default_salesperson: "",
      default_vehicle: "",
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
      vehicles: [],
      default_outlet: "",
      default_salesperson: "Bob",
      default_vehicle: "",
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

  it("resolves active vehicle with terminal priority and configured defaults", () => {
    const config = {
      outlets: [],
      salespersons: [],
      vehicles: [{ name: "Tata Ace" }, { name: "Delivery Van" }],
      default_outlet: "",
      default_salesperson: "",
      default_vehicle: "Delivery Van",
    };

    expect(resolveActiveVehicle(config, "Local Bike")).toBe("Local Bike");
    expect(resolveActiveVehicle(config, "")).toBe("Delivery Van");
    expect(
      resolveActiveVehicle({ ...config, default_vehicle: "" }, ""),
    ).toBe("Tata Ace");
    expect(
      resolveActiveVehicle({ ...config, vehicles: [], default_vehicle: "" }, ""),
    ).toBe("");
  });
});
