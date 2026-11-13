export type VehicleItem = {
  name: string;
  hint?: string;
};

export type RetailStaffConfig = {
  outlets: string[];
  salespersons: string[];
  vehicles: VehicleItem[];
  default_outlet: string;
  default_salesperson: string;
  default_vehicle: string;
};

export const DEFAULT_SAMPLE_OUTLETS = ["Main Store", "Outlet 1", "Counter 1"];

/**
 * Parses configured retail outlets, salespersons, vehicles, and their defaults from organization meta_json.
 */
export function parseRetailStaffConfig(
  meta?: Record<string, unknown> | null,
): RetailStaffConfig {
  const m = meta ?? {};
  const outlets = Array.isArray(m.outlets)
    ? m.outlets
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter((x) => x.length > 0)
    : [];

  const salespersons = Array.isArray(m.salespersons)
    ? m.salespersons
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter((x) => x.length > 0)
    : [];

  const rawVehicles = Array.isArray(m.vehicles) ? m.vehicles : [];
  const vehicles: VehicleItem[] = rawVehicles
    .filter(
      (v): v is { name: string; hint?: string } =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as Record<string, unknown>).name === "string",
    )
    .map((v) => ({
      name: v.name.trim(),
      hint: typeof v.hint === "string" && v.hint.trim() ? v.hint.trim() : undefined,
    }))
    .filter((v) => v.name.length > 0);

  let default_outlet =
    typeof m.default_outlet === "string" ? m.default_outlet.trim() : "";
  if (!default_outlet && outlets.length > 0) {
    default_outlet = outlets[0]!;
  }

  let default_salesperson =
    typeof m.default_salesperson === "string" ? m.default_salesperson.trim() : "";
  if (!default_salesperson && salespersons.length > 0) {
    default_salesperson = salespersons[0]!;
  }

  let default_vehicle =
    typeof m.default_vehicle === "string" ? m.default_vehicle.trim() : "";
  if (!default_vehicle && vehicles.length > 0) {
    default_vehicle = vehicles[0]!.name;
  }

  return {
    outlets,
    salespersons,
    vehicles,
    default_outlet,
    default_salesperson,
    default_vehicle,
  };
}

/**
 * Returns a new meta_json object with the updated retail staff settings.
 */
export function writeRetailStaffConfig(
  currentMeta: Record<string, unknown> | null | undefined,
  patch: Partial<RetailStaffConfig>,
): Record<string, unknown> {
  const meta: Record<string, unknown> = { ...(currentMeta ?? {}) };
  if (patch.outlets !== undefined) {
    meta.outlets = patch.outlets
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (patch.salespersons !== undefined) {
    meta.salespersons = patch.salespersons
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (patch.vehicles !== undefined) {
    meta.vehicles = patch.vehicles
      .map((v) => ({
        name: v.name.trim(),
        ...(v.hint?.trim() ? { hint: v.hint.trim() } : {}),
      }))
      .filter((v) => v.name.length > 0);
  }
  if (patch.default_outlet !== undefined) {
    meta.default_outlet = patch.default_outlet.trim();
  }
  if (patch.default_salesperson !== undefined) {
    meta.default_salesperson = patch.default_salesperson.trim();
  }
  if (patch.default_vehicle !== undefined) {
    meta.default_vehicle = patch.default_vehicle.trim();
  }
  return meta;
}

/**
 * Resolves the initial active outlet for a sale.
 * Prioritizes device-stored outlet, then configured default outlet, then first available outlet.
 */
export function resolveActiveOutlet(
  config: RetailStaffConfig,
  storedOutlet?: string | null,
): string {
  const stored = storedOutlet?.trim();
  if (stored) return stored;
  if (config.default_outlet) return config.default_outlet;
  if (config.outlets.length > 0) return config.outlets[0]!;
  return "";
}

/**
 * Resolves the initial active salesperson for a sale.
 * Prioritizes device-stored salesperson, then configured default, then first configured salesperson.
 * Does not invent an unconfigured salesperson if the organization has not configured sales staff.
 */
export function resolveActiveSalesperson(
  config: RetailStaffConfig,
  storedSalesperson?: string | null,
): string {
  const stored = storedSalesperson?.trim();
  if (stored) return stored;
  if (config.default_salesperson) return config.default_salesperson;
  if (config.salespersons.length > 0) return config.salespersons[0]!;
  return "";
}

/**
 * Resolves the initial active delivery vehicle for a sale or dispatch.
 */
export function resolveActiveVehicle(
  config: RetailStaffConfig,
  storedVehicle?: string | null,
): string {
  const stored = storedVehicle?.trim();
  if (stored) return stored;
  if (config.default_vehicle) return config.default_vehicle;
  if (config.vehicles.length > 0) return config.vehicles[0]!.name;
  return "";
}
