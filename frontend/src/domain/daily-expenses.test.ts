import { describe, expect, test } from "vitest";
import {
  addDailyExpense,
  deleteDailyExpense,
  expensesForDate,
  parseDailyExpenses,
  totalExpensesMinor,
  writeDailyExpenses,
} from "./daily-expenses";

describe("daily-expenses domain", () => {
  test("parses empty or invalid meta_json safely", () => {
    expect(parseDailyExpenses(null)).toEqual([]);
    expect(parseDailyExpenses({})).toEqual([]);
    expect(parseDailyExpenses({ daily_expenses: "invalid" })).toEqual([]);
    expect(
      parseDailyExpenses({
        daily_expenses: [
          { id: "1" }, // missing date and amount
          { id: "2", date: "2026-11-14", amount_minor: -50 }, // negative amount
        ],
      }),
    ).toEqual([]);
  });

  test("adds a new daily expense and updates meta_json", () => {
    const meta: Record<string, unknown> = { theme: "dark" };
    const { nextMeta, added } = addDailyExpense(meta, {
      date: "2026-11-14",
      category: "fuel",
      amount_minor: 50000,
      note: "Diesel for Tata Ace",
      vehicle: "Tata Ace (MH-12-AB-1234)",
      staff: "Ramesh",
    });

    expect(added.id).toMatch(/^exp_/);
    expect(added.date).toBe("2026-11-14");
    expect(added.amount_minor).toBe(50000);
    expect(nextMeta.theme).toBe("dark");

    const parsed = parseDailyExpenses(nextMeta);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.category).toBe("fuel");
    expect(parsed[0]?.note).toBe("Diesel for Tata Ace");
    expect(parsed[0]?.vehicle).toBe("Tata Ace (MH-12-AB-1234)");
  });

  test("deletes an expense by id", () => {
    const initial = writeDailyExpenses({}, [
      {
        id: "exp_1",
        date: "2026-11-14",
        category: "loading",
        amount_minor: 20000,
        note: "Labor wages",
        created_at: "2026-11-14T10:00:00Z",
      },
      {
        id: "exp_2",
        date: "2026-11-14",
        category: "refreshments",
        amount_minor: 5000,
        note: "Tea and snacks",
        created_at: "2026-11-14T11:00:00Z",
      },
    ]);

    const updated = deleteDailyExpense(initial, "exp_1");
    const parsed = parseDailyExpenses(updated);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.id).toBe("exp_2");
  });

  test("filters expenses for date and calculates total", () => {
    const expenses = [
      {
        id: "1",
        date: "2026-11-13",
        category: "fuel" as const,
        amount_minor: 30000,
        note: "Yesterday fuel",
        created_at: "2026-11-13T10:00:00Z",
      },
      {
        id: "2",
        date: "2026-11-14",
        category: "fuel" as const,
        amount_minor: 40000,
        note: "Today fuel",
        created_at: "2026-11-14T09:00:00Z",
      },
      {
        id: "3",
        date: "2026-11-14",
        category: "refreshments" as const,
        amount_minor: 6000,
        note: "Tea",
        created_at: "2026-11-14T12:00:00Z",
      },
    ];

    const todayExpenses = expensesForDate(expenses, "2026-11-14");
    expect(todayExpenses).toHaveLength(2);
    expect(totalExpensesMinor(todayExpenses)).toBe(46000);
  });
});
