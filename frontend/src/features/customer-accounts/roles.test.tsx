import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  statementResponse,
} from "../../test/account-fixtures";
import type { Role } from "../../api/contracts";
import { localCalendarDate } from "../../domain/dates";
import { addDays } from "./model";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.events.removeAllListeners();
  server.resetHandlers();
});
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;

/** Mounts the app as `role` (a fresh page each call, so one test can walk through several roles). */
async function setup(path: string, role: Role) {
  cleanup();
  const urls: string[] = [];
  server.events.removeAllListeners();
  server.events.on("request:start", ({ request }) => {
    urls.push(new URL(request.url).pathname);
  });
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(statementResponse as unknown as JsonBodyType),
    ),
    http.get(`${base}/organizations/21/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 }),
    ),
  );
  const route = await coreSetup(path, role, accountModules);
  return { ...route, urls };
}

async function openStatement(role: Role) {
  const route = await setup("/org/21/customer_accounts/4", role);
  // A cashier cannot read the customer overview, so the name is the statement's own.
  await screen.findByRole("heading", {
    name: role === "cashier" ? "Legal Client" : "Short Client",
  });
  return route;
}

/** The "More actions" menu entries of the statement; null when the menu is not offered. */
async function menuItems(role: Role) {
  const { user } = await openStatement(role);
  const more = screen.queryByRole("button", { name: "More actions" });
  if (!more) return null;
  await user.click(more);
  const items = screen.getAllByRole("menuitem").map((i) => i.textContent);
  await user.keyboard("{Escape}");
  return items;
}

async function openReturn(role: Role) {
  const route = await openStatement(role);
  await route.user.click(screen.getByRole("button", { name: "More actions" }));
  await route.user.click(
    screen.getByRole("menuitem", { name: "Record return" }),
  );
  return { ...route, dialog: await screen.findByRole("dialog") };
}

test("the customer list offers Record sale, Record payment and the row menu to the till roles only", async () => {
  for (const [role, till] of [
    ["viewer", false],
    ["cashier", true],
    ["member", true],
    ["owner", true],
  ] as const) {
    await setup("/org/21/customer_accounts", role);
    await screen.findByRole("link", { name: "Short Client" });
    expect(
      !!screen.queryByRole("link", { name: "Record sale" }),
      `${role} Record sale`,
    ).toBe(till);
    expect(
      !!screen.queryByRole("button", { name: "Record payment" }),
      `${role} Record payment`,
    ).toBe(till);
    expect(
      !!screen.queryByRole("button", { name: "Actions for Short Client" }),
      role,
    ).toBe(till);
  }
});

test("the statement shows the till buttons to every role but a viewer", async () => {
  for (const [role, till] of [
    ["viewer", false],
    ["cashier", true],
    ["member", true],
    ["owner", true],
  ] as const) {
    await openStatement(role);
    expect(
      !!screen.queryByRole("link", { name: "Record sale" }),
      `${role} Record sale`,
    ).toBe(till);
    expect(
      !!screen.queryByRole("button", { name: "Record payment" }),
      `${role} Record payment`,
    ).toBe(till);
    expect(
      screen.getByRole("button", { name: "Download or share statement" }),
    ).toBeVisible();
  }
});

test("More actions: a cashier gets Record return only; Previous balance needs a member, Adjustment and Refund an owner or admin", async () => {
  expect(await menuItems("viewer")).toBeNull();
  expect(await menuItems("cashier")).toEqual(["Record return"]);
  expect(await menuItems("member")).toEqual([
    "Record return",
    "Previous balance",
  ]);
  expect(await menuItems("admin")).toEqual([
    "Record return",
    "Previous balance",
    "Edit credit terms",
    "Adjustment",
    "Refund",
  ]);
  expect(await menuItems("owner")).toEqual([
    "Record return",
    "Previous balance",
    "Edit credit terms",
    "Adjustment",
    "Refund",
  ]);
});

test("Void is offered on a statement row to an owner or admin only", async () => {
  for (const [role, canVoid] of [
    ["cashier", false],
    ["member", false],
    ["admin", true],
    ["owner", true],
  ] as const) {
    const { user } = await openStatement(role);
    // Without Void the row has a receipt button and no menu at all.
    const menu = screen.queryByRole("button", { name: "Actions for S-000003" });
    expect(!!menu, role).toBe(canVoid);
    if (!menu) continue;
    await user.click(menu);
    expect(screen.getByRole("menuitem", { name: "Void" }), role).toBeVisible();
    await user.keyboard("{Escape}");
  }
});

test("a cashier's statement does not call the customer overview, which only back-office roles may read", async () => {
  const { urls } = await openStatement("cashier");
  expect(urls.some((url) => url.endsWith("/clients/4/overview"))).toBe(false);
  expect(urls.some((url) => url.endsWith("/customer-accounts/4/statement"))).toBe(
    true,
  );
});

test("a cashier's return is by lines only and cannot be refunded now", async () => {
  const { dialog } = await openReturn("cashier");
  expect(within(dialog).getByLabelText("Item 1 description")).toBeVisible();
  expect(
    within(dialog).queryByRole("group", { name: "Enter return as" }),
  ).toBeNull();
  expect(
    within(dialog).queryByRole("button", { name: "Single total" }),
  ).toBeNull();
  expect(
    within(dialog).queryByRole("checkbox", { name: "Refund the customer now" }),
  ).toBeNull();
});

test("a member's return can be entered by amount but not refunded now; an owner can do both", async () => {
  for (const [role, refund] of [
    ["member", false],
    ["owner", true],
  ] as const) {
    const { dialog } = await openReturn(role);
    expect(
      within(dialog).getByRole("button", { name: "Single total" }),
    ).toBeVisible();
    expect(
      !!within(dialog).queryByRole("checkbox", {
        name: "Refund the customer now",
      }),
      role,
    ).toBe(refund);
  }
});

test("a cashier's sale, payment and return dates are fixed to today with the reason; other roles can change them", async () => {
  const today = localCalendarDate(new Date());
  const hint = "Cashiers can only record entries dated today.";
  for (const [role, locked] of [
    ["cashier", true],
    ["member", false],
    ["owner", false],
  ] as const) {
    for (const [open, label] of [
      ["Record sale", /^Sale date/],
      ["Record payment", /^Payment date/],
      ["Record return", /^Return date/],
    ] as const) {
      const { user } = await openStatement(role);
      if (open === "Record return") {
        await user.click(screen.getByRole("button", { name: "More actions" }));
        await user.click(screen.getByRole("menuitem", { name: open }));
      } else if (open === "Record sale") {
        await user.click(screen.getByRole("link", { name: open }));
      } else {
        await user.click(screen.getByRole("button", { name: open }));
      }
      const container =
        open === "Record sale"
          ? ((await screen.findByRole("heading", { name: "New sale" })).closest(
              ".pos-page",
            ) as HTMLElement)
          : await screen.findByRole("dialog");
      if (open === "Record sale") {
        await user.click(
          within(container).getByRole("button", { name: "Edit sale date" }),
        );
      }
      const date = within(container).getByLabelText(label);
      const who = `${role} ${open}`;
      expect(date, who).toHaveValue(today);
      expect((date as HTMLInputElement).disabled, who).toBe(locked);
      expect(!!within(container).queryByText(hint), who).toBe(locked);
    }
  }
});

test("a cashier's sale is sent dated today", async () => {
  const bodies: Record<string, unknown>[] = [];
  const { user } = await openStatement("cashier");
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      );
    }),
  );
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  await screen.findByRole("heading", { name: "New sale" });
  await user.type(screen.getByLabelText("Item 1 description"), "Rice");
  await user.type(screen.getByLabelText("Item 1 quantity"), "1");
  await user.type(screen.getByLabelText("Item 1 unit price"), "2");
  await user.click(screen.getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]!.entry_date).toBe(localCalendarDate(new Date()));
});

test("?new=sale redirects to /sales/new with locked date for a cashier", async () => {
  const { user, router } = await setup(
    "/org/21/customer_accounts?new=sale",
    "cashier",
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  await screen.findByRole("heading", { name: "New sale" });
  await user.click(screen.getByRole("button", { name: "Edit sale date" }));
  expect(screen.getByLabelText(/^Sale date/)).toBeDisabled();
});

test("a viewer gets no dialog from ?new=payment", async () => {
  await setup("/org/21/customer_accounts?new=payment", "viewer");
  await screen.findByRole("link", { name: "Short Client" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

/** The list route, with Short Client on 45 days of credit (a cashier gets this from the search row, never from the customer record). */
function withCreditDays() {
  server.use(
    http.get(accounts, () =>
      HttpResponse.json({
        ...listResponse,
        data: listResponse.data.map((row) =>
          row.client_id === 4 ? { ...row, credit_days: 45 } : row,
        ),
      }),
    ),
  );
}

async function cashierCreditSale(chip?: string) {
  const bodies: Record<string, unknown>[] = [];
  const { user } = await setup("/org/21/customer_accounts", "cashier");
  withCreditDays();
  server.use(
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        { sale: cashSale, payment: null },
        { status: 201 },
      );
    }),
  );
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  await screen.findByRole("heading", { name: "New sale" });
  await user.click(screen.getByRole("button", { name: "Credit (Unpaid)" }));
  await user.click(screen.getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  const today = localCalendarDate(new Date());
  await waitFor(() =>
    expect(screen.getByLabelText("Due date")).toHaveValue(
      addDays(today, 45),
    ),
  );
  if (chip)
    await user.click(
      within(
        screen.getByRole("group", { name: "Quick due dates" }),
      ).getByRole("button", { name: chip }),
    );
  await user.type(screen.getByLabelText("Item 1 description"), "Rice");
  await user.type(screen.getByLabelText("Item 1 quantity"), "1");
  await user.type(screen.getByLabelText("Item 1 unit price"), "2");
  await user.click(screen.getByRole("button", { name: "Save & New" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  return { body: bodies[0]!, today };
}

test("a cashier's credit sale shows the customer's credit days but sends no due date, so the server applies the customer's terms", async () => {
  const { body } = await cashierCreditSale();
  expect(body).not.toHaveProperty("due_date");
});

test("a due date the cashier chose is sent", async () => {
  const { body, today } = await cashierCreditSale("30 days");
  expect(body.due_date).toBe(addDays(today, 30));
});
