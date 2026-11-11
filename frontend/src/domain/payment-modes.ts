/** Pure domain logic for organization payment modes (Cash, UPI, Card, Bank, Credit). */

export type PaymentModeId = "cash" | "upi" | "card" | "bank" | "credit";

export type PaymentModeConfig = {
  cash: boolean;
  upi: boolean;
  card: boolean;
  bank: boolean;
  credit: boolean;
  default_method: PaymentModeId;
  upi_id: string;
};

export const DEFAULT_PAYMENT_CONFIG: PaymentModeConfig = {
  cash: true,
  upi: true,
  card: false,
  bank: false,
  credit: true,
  default_method: "cash",
  upi_id: "",
};

export function parsePaymentConfig(metaJson: unknown): PaymentModeConfig {
  if (!metaJson || typeof metaJson !== "object") return DEFAULT_PAYMENT_CONFIG;
  const raw = (metaJson as Record<string, unknown>).payment_modes;
  if (!raw || typeof raw !== "object") return DEFAULT_PAYMENT_CONFIG;
  const r = raw as Record<string, unknown>;
  return {
    cash: r.cash !== false,
    upi: r.upi !== false,
    card: r.card === true,
    bank: r.bank === true,
    credit: r.credit !== false,
    default_method:
      typeof r.default_method === "string" &&
      ["cash", "upi", "card", "bank", "credit"].includes(r.default_method)
        ? (r.default_method as PaymentModeId)
        : "cash",
    upi_id: typeof r.upi_id === "string" ? r.upi_id : "",
  };
}

export function writePaymentConfig(
  metaJson: unknown,
  patch: Partial<PaymentModeConfig>,
): Record<string, unknown> {
  const current = parsePaymentConfig(metaJson);
  const base =
    metaJson && typeof metaJson === "object"
      ? { ...(metaJson as Record<string, unknown>) }
      : {};
  return {
    ...base,
    payment_modes: {
      ...current,
      ...patch,
    },
  };
}
