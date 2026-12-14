/**
 * Daily Shop Expenses & Petty Cash (Cash Out).
 * Tracks cash out from the shop till (vehicle diesel/fuel, loading labor, tea/snacks, repairs, packing supplies)
 * for drawer reconciliation during daily closing.
 */

export type ExpenseCategory =
  | "fuel"
  | "loading"
  | "refreshments"
  | "maintenance"
  | "supplies"
  | "other";

export const EXPENSE_CATEGORIES: readonly {
  value: ExpenseCategory;
  label: string;
}[] = [
  { value: "fuel", label: "Fuel & Transportation" },
  { value: "loading", label: "Loading & Labor Wages" },
  { value: "refreshments", label: "Tea & Refreshments" },
  { value: "maintenance", label: "Shop Maintenance & Repairs" },
  { value: "supplies", label: "Packing & Shop Supplies" },
  { value: "other", label: "Other Cash Out" },
] as const;

export function normalizeExpenseCategory(value: unknown): ExpenseCategory {
  if (typeof value === "string") {
    const match = EXPENSE_CATEGORIES.find((c) => c.value === value);
    if (match) return match.value;
  }
  return "other";
}

export function expenseCategoryLabel(category: string): string {
  const match = EXPENSE_CATEGORIES.find((c) => c.value === category);
  return match ? match.label : category;
}

export type DailyExpenseEntry = {
  id: string;
  date: string; // YYYY-MM-DD
  category: ExpenseCategory;
  amount_minor: number;
  note: string;
  vehicle?: string;
  staff?: string;
  created_at: string;
};

export function parseDailyExpenses(metaJson: unknown): DailyExpenseEntry[] {
  if (!metaJson || typeof metaJson !== "object") return [];
  const raw = (metaJson as Record<string, unknown>).daily_expenses;
  if (!Array.isArray(raw)) return [];

  const entries: DailyExpenseEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || !rec.id) continue;
    if (typeof rec.date !== "string" || !rec.date) continue;
    if (typeof rec.amount_minor !== "number" || rec.amount_minor <= 0) continue;

    entries.push({
      id: rec.id,
      date: rec.date,
      category: normalizeExpenseCategory(rec.category),
      amount_minor: rec.amount_minor,
      note: typeof rec.note === "string" ? rec.note : "",
      vehicle: typeof rec.vehicle === "string" && rec.vehicle ? rec.vehicle : undefined,
      staff: typeof rec.staff === "string" && rec.staff ? rec.staff : undefined,
      created_at: typeof rec.created_at === "string" ? rec.created_at : rec.date,
    });
  }

  return entries;
}

export function writeDailyExpenses(
  metaJson: unknown,
  expenses: readonly DailyExpenseEntry[],
): Record<string, unknown> {
  const base = metaJson && typeof metaJson === "object" ? { ...metaJson } : {};
  return {
    ...base,
    daily_expenses: [...expenses],
  };
}

export function addDailyExpense(
  metaJson: unknown,
  draft: Omit<DailyExpenseEntry, "id" | "created_at">,
): { nextMeta: Record<string, unknown>; added: DailyExpenseEntry } {
  const existing = parseDailyExpenses(metaJson);
  const id = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const added: DailyExpenseEntry = {
    ...draft,
    id,
    created_at: new Date().toISOString(),
  };

  const nextExpenses = [added, ...existing];
  return {
    nextMeta: writeDailyExpenses(metaJson, nextExpenses),
    added,
  };
}

export function deleteDailyExpense(
  metaJson: unknown,
  id: string,
): Record<string, unknown> {
  const existing = parseDailyExpenses(metaJson);
  const nextExpenses = existing.filter((e) => e.id !== id);
  return writeDailyExpenses(metaJson, nextExpenses);
}

export function expensesForDate(
  expenses: readonly DailyExpenseEntry[],
  date: string,
): DailyExpenseEntry[] {
  return expenses.filter((e) => e.date === date);
}

export function totalExpensesMinor(expenses: readonly DailyExpenseEntry[]): number {
  return expenses.reduce((sum, e) => sum + e.amount_minor, 0);
}
