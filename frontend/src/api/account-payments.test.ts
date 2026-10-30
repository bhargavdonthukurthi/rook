import { expect, test } from "vitest";
import { accountPaymentsPageSchema } from "./account-payments";

test("an account payments page parses, filling missing optional fields", () => {
  const page = accountPaymentsPageSchema.parse({
    data: [
      {
        id: 3,
        client_id: 4,
        client_name: "Ravi",
        amount_minor: 2500,
        currency: "KWD",
        entry_date: "2026-10-12",
        method: null,
        reference_no: "R-000003",
        note: null,
        related_entry_id: null,
        settles: null,
      },
    ],
    total: 1,
    limit: 50,
    offset: 0,
  });
  expect(page.data[0]).toMatchObject({ method: "", note: "", related_entry_id: null, settles: [] });
});

test("an amount beyond the safe integer range is rejected", () => {
  expect(() =>
    accountPaymentsPageSchema.parse({
      data: [
        {
          id: 3,
          client_id: 4,
          client_name: "Ravi",
          amount_minor: 2 ** 60,
          currency: "KWD",
          entry_date: "2026-10-12",
          method: "cash",
          reference_no: "",
          note: "",
          related_entry_id: null,
          settles: [],
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    }),
  ).toThrow();
});
