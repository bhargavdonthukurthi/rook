import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import type { Role } from "../../api/contracts";
import { base, server } from "../../test/identity-fixtures";
import { coreClient, coreOrg, coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  statementResponse,
} from "../../test/account-fixtures";
import { bag, registerItemList, rice } from "../../test/item-fixtures";
import { chooseOption } from "../../test/select";
import {
  creditPolicyOf,
  creditTermsDefaults,
  creditTermsFormSchema,
  creditTermsPatch,
  DAYS_MESSAGE,
} from "./credit-model";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;
const OVER = "This sale would take the customer over their credit limit";

/** The statement of customer 4 with credit terms (the server adds them only for a customer that has some). */
const withTerms = (terms: Record<string, unknown>) => ({
  ...statementResponse,
  client: { ...statementResponse.client, ...terms },
});
const limited = {
  credit_days: 30,
  credit_limit_minor: 20000,
  credit_used_minor: 17000,
  credit_available_minor: 3000,
  over_limit: false,
};
const overLimit = {
  ...limited,
  credit_limit_minor: 10000,
  credit_available_minor: 0,
  over_limit: true,
};

async function openStatement(
  statement: unknown,
  role: Role = "owner",
  organization: Record<string, unknown> = coreOrg,
) {
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () => HttpResponse.json(statement as JsonBodyType)),
  );
  registerItemList([rice, bag]);
  const route = await coreSetup(
    "/org/21/customer_accounts/4",
    role,
    accountModules,
    organization,
  );
  await screen.findByRole("button", { name: "Download or share statement" });
  return route;
}
/** The text of one highlights-panel field of the statement header. */
const headerField = (label: string) =>
  screen.getByText(label).parentElement!.textContent ?? "";

// ------------------------------------------------------------------------------------------------------- the model

test("the terms form: days are a whole number from 0 to 3650 or empty, the limit zero or more or empty", () => {
  const parse = (days: string, limit: number | null) =>
    creditTermsFormSchema.safeParse({ credit_days: days, credit_limit_minor: limit });
  for (const ok of [parse("", null), parse("0", 0), parse(" 3650 ", 5)])
    expect(ok.success).toBe(true);
  for (const bad of [parse("3651", null), parse("-1", null), parse("1.5", null), parse("x", null)]) {
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]!.message).toBe(DAYS_MESSAGE);
  }
  expect(parse("", -1).success).toBe(false);
});

test("the terms patch carries only the keys that changed, null when emptied", () => {
  const before = creditTermsDefaults({ credit_days: 30, credit_limit_minor: 5000 });
  expect(before).toEqual({ credit_days: "30", credit_limit_minor: 5000 });
  expect(creditTermsPatch(before, before)).toEqual({});
  expect(creditTermsPatch(before, { ...before, credit_days: "45" })).toEqual({ credit_days: 45 });
  expect(creditTermsPatch(before, { credit_days: "", credit_limit_minor: null })).toEqual({
    credit_days: null,
    credit_limit_minor: null,
  });
  expect(creditTermsPatch(before, { ...before, credit_limit_minor: 0 })).toEqual({ credit_limit_minor: 0 });
  expect(creditTermsDefaults({})).toEqual({ credit_days: "", credit_limit_minor: null });
});

test("an organization that does not send the policy reads as off", () => {
  expect(creditPolicyOf({})).toBe("off");
  expect(creditPolicyOf({ credit_limit_policy: "block" })).toBe("block");
  expect(creditPolicyOf({ credit_limit_policy: "warn" })).toBe("warn");
  expect(creditPolicyOf({ credit_limit_policy: "weird" })).toBe("off");
});

// ------------------------------------------------------------------------------------------------------ the header

test("the statement header shows credit days, limit and what is available, and an Over limit badge only when over", async () => {
  await openStatement(withTerms(limited));
  expect(headerField("Credit days")).toContain("30 days");
  expect(headerField("Credit limit")).toMatch(/20\.000/);
  expect(headerField("Available")).toMatch(/3\.000/);
  expect(screen.queryByText("Over limit")).toBeNull();
});

test("an Over limit badge shows next to the Overdue one when the customer is over their limit", async () => {
  await openStatement(withTerms(overLimit));
  expect(screen.getByText("Over limit")).toBeVisible();
  const badges = [...document.querySelectorAll(".status-badge")].map((badge) => badge.textContent);
  expect(badges).toEqual(expect.arrayContaining(["Overdue", "Over limit"]));
});

test("a customer without credit terms keeps the fields they always had", async () => {
  await openStatement(statementResponse);
  expect(screen.getByText("Credit days")).toBeVisible();
  expect(screen.queryByText("Credit limit")).toBeNull();
  expect(screen.queryByText("Available")).toBeNull();
  expect(screen.queryByText("Over limit")).toBeNull();
});

test("the credit days of the header come from the customer's own terms before the organization default", async () => {
  await openStatement(withTerms({ credit_days: 45, credit_limit_minor: null }));
  expect(headerField("Credit days")).toContain("45 days");
});

// ------------------------------------------------------------------------------------------------ edit credit terms

const menuItem = () => screen.queryByRole("menuitem", { name: "Edit credit terms" });

test.each<Role>(["owner", "admin"])("a %s can edit credit terms from More actions", async (role) => {
  const { user } = await openStatement(withTerms(limited), role);
  await user.click(screen.getByRole("button", { name: "More actions" }));
  expect(menuItem()).not.toBeNull();
});

test.each<Role>(["member", "cashier", "viewer"])("a %s is not offered Edit credit terms", async (role) => {
  const { user } = await openStatement(withTerms(limited), role);
  const more = screen.queryByRole("button", { name: "More actions" });
  if (more) {
    await user.click(more);
    expect(menuItem()).toBeNull();
  }
  expect(screen.queryByRole("menuitem", { name: "Edit credit terms" })).toBeNull();
});

test("the walk-in customer is not offered Edit credit terms (the server refuses it)", async () => {
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () => HttpResponse.json(withTerms(limited) as JsonBodyType)),
  );
  registerItemList([rice, bag]);
  const { user } = await coreSetup("/org/21/customer_accounts", "owner", accountModules);
  await screen.findByRole("link", { name: "Short Client" });
  let overviews = 0;
  server.use(
    http.get(`${base}/organizations/21/clients/4/overview`, () => {
      overviews += 1;
      return HttpResponse.json({
        client: { ...coreClient, meta_json: { ...coreClient.meta_json, walk_in: true } },
        projects: [],
        documents: [],
      });
    }),
  );
  await user.click(screen.getByRole("link", { name: "Statement Short Client" }));
  await screen.findByRole("button", { name: "Download or share statement" });
  await waitFor(() => expect(overviews).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 150));
  await user.click(screen.getByRole("button", { name: "More actions" }));
  expect(await screen.findByRole("menuitem", { name: "Record return" })).toBeVisible();
  expect(menuItem()).toBeNull();
});

test("the terms dialog is prefilled, validates, and saves only what changed", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put(`${accounts}/4/credit-terms`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({
        client_id: 4,
        credit_days: 45,
        credit_limit_minor: null,
        credit_used_minor: 17000,
        credit_available_minor: null,
        over_limit: false,
      });
    }),
  );
  const { user } = await openStatement(withTerms(limited));
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit credit terms" }));
  const dialog = await screen.findByRole("dialog", { name: /Credit terms for/ });
  const days = within(dialog).getByLabelText("Credit days");
  const limit = within(dialog).getByLabelText(/^Credit limit/);
  expect(days).toHaveValue("30");
  expect(limit).toHaveValue("20.000");
  expect(limit).toHaveAttribute("placeholder", "No limit");

  await user.clear(days);
  await user.type(days, "4000");
  await user.click(within(dialog).getByRole("button", { name: "Save credit terms" }));
  expect(await within(dialog).findByText(DAYS_MESSAGE)).toBeVisible();
  expect(bodies).toHaveLength(0);

  await user.clear(days);
  await user.type(days, "45");
  await user.clear(limit);
  await user.click(within(dialog).getByRole("button", { name: "Save credit terms" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ credit_days: 45, credit_limit_minor: null });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a background refresh while the dialog is open does not move its baseline: only what this person changed is sent", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put(`${accounts}/4/credit-terms`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({
        client_id: 4, credit_days: 45, credit_limit_minor: 25000, credit_used_minor: 17000, credit_available_minor: 8000, over_limit: false,
      });
    }),
  );
  const { user, queryClient } = await openStatement(withTerms(limited));
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit credit terms" }));
  const dialog = await screen.findByRole("dialog", { name: /Credit terms for/ });
  // Meanwhile somebody else sets the days to 45; the page refreshes behind the dialog.
  let statements = 0;
  server.use(
    http.get(`${accounts}/4/statement`, () => {
      statements += 1;
      return HttpResponse.json(withTerms({ ...limited, credit_days: 45 }) as JsonBodyType);
    }),
  );
  await queryClient.invalidateQueries({
    predicate: (query) => query.queryKey.includes("accounts"),
  });
  await waitFor(() => expect(statements).toBeGreaterThan(0));
  await waitFor(() => expect(document.body).toHaveTextContent(/45 days/));
  // This person only raises the limit.
  const limit = within(dialog).getByLabelText(/^Credit limit/);
  await user.clear(limit);
  await user.type(limit, "25");
  await user.click(within(dialog).getByRole("button", { name: "Save credit terms" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ credit_limit_minor: 25000 });
});

test("saving the dialog without a change sends nothing and closes it", async () => {
  const { user } = await openStatement(withTerms(limited));
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit credit terms" }));
  const dialog = await screen.findByRole("dialog", { name: /Credit terms for/ });
  await user.click(within(dialog).getByRole("button", { name: "Save credit terms" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// -------------------------------------------------------------------------------------------------------------- list

const withLimitRows = {
  ...listResponse,
  data: [
    { ...listResponse.data[0], ...overLimit, over_limit: true },
    listResponse.data[1],
  ],
  summary: { ...listResponse.summary, customers_over_limit: 1 },
};

test("the customer list badges a customer over their limit and offers the Over credit limit filter", async () => {
  const requests: URL[] = [];
  server.use(
    http.get(accounts, ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json(withLimitRows);
    }),
  );
  const { user } = await coreSetup("/org/21/customer_accounts", "owner", accountModules);
  const row = (await screen.findByRole("link", { name: "Short Client" })).closest("tr")!;
  expect(within(row).getByText("Over limit")).toBeVisible();
  const other = screen.getByRole("link", { name: "Credit Customer" }).closest("tr")!;
  expect(within(other).queryByText("Over limit")).toBeNull();
  await chooseOption(user, screen.getByRole("combobox", { name: "Show" }), "Over credit limit");
  await waitFor(() => expect(requests.at(-1)!.searchParams.get("over_limit")).toBe("true"));
  expect(screen.getByRole("list", { name: "Active filters" })).toHaveTextContent(
    "Showing: Over credit limit",
  );
});

test("the filter is not offered, and no badge shows, while nobody has a limit", async () => {
  server.use(http.get(accounts, () => HttpResponse.json(listResponse)));
  const { user } = await coreSetup("/org/21/customer_accounts", "owner", accountModules);
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("combobox", { name: "Show" }));
  const options = within(await screen.findByRole("listbox")).getAllByRole("option");
  expect(options.map((option) => option.textContent)).not.toContain("Over credit limit");
  expect(screen.queryByText("Over limit")).toBeNull();
});

// --------------------------------------------------------------------------------------------------------- sale dialog

const retailOrg = (policy: string) => ({ ...coreOrg, business_type: "retail", credit_limit_policy: policy });

type Check = { over_by_minor: number; limit_minor?: number | null };
async function openSale(policy: string, role: Role, check: Check | null, statement: unknown = withTerms(limited)) {
  const checks: URL[] = [];
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.get(`${accounts}/4/credit-check`, ({ request }) => {
      checks.push(new URL(request.url));
      const over = check?.over_by_minor ?? 0;
      return HttpResponse.json({
        limit_minor: check ? (check.limit_minor === undefined ? 20000 : check.limit_minor) : null,
        balance_minor: 17000,
        balance_after_minor: 17000 + 9000,
        over_by_minor: over,
        policy,
        allowed: !(policy === "block" && over > 0),
      });
    }),
    http.post(`${accounts}/4/sales`, async ({ request }) => {
      bodies.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ sale: cashSale, payment: cashSalePayment }, { status: 201 });
    }),
  );
  const route = await openStatement(statement, role, retailOrg(policy));
  await route.user.click(screen.getByRole("link", { name: "Record sale" }));
  const dialog = (await screen.findByRole("heading", { name: "New sale" })).closest(
    ".pos-page",
  ) as HTMLElement;
  await route.user.click(within(dialog).getByRole("button", { name: "Single total" }));
  await route.user.type(within(dialog).getByLabelText(/^Sale total/), "9");
  return { ...route, dialog, checks, bodies };
}
const saveButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: /Save & New/ });

test("policy off never asks the server about the limit", async () => {
  const { dialog, checks, user } = await openSale("off", "owner", { over_by_minor: 6000 });
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(checks).toHaveLength(0);
  expect(within(dialog).queryByText("Over credit limit")).toBeNull();
  expect(saveButton(dialog)).toBeEnabled();
  await user.click(saveButton(dialog));
});

test("warn: a notice says how far over, Save stays on, and the sale goes without an override", async () => {
  const { dialog, checks, bodies, user } = await openSale("warn", "member", { over_by_minor: 6000 });
  const notice = await within(dialog).findByText(/over their credit limit by/);
  expect(notice).toHaveTextContent(/This sale takes Short Client over their credit limit by .*6\.000/);
  expect(notice.closest("[role=status]")).toHaveTextContent("The sale will still be recorded.");
  expect(checks.at(-1)!.searchParams.get("amount_minor")).toBe("9000");
  expect(within(dialog).queryByRole("checkbox", { name: "Allow this sale anyway" })).toBeNull();
  expect(saveButton(dialog)).toBeEnabled();
  await user.click(saveButton(dialog));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).not.toHaveProperty("override_credit_limit");
});

test("only the part not paid now is checked", async () => {
  const { dialog, checks, user } = await openSale("warn", "owner", { over_by_minor: 0 });
  await within(dialog).findByLabelText(/^Paid now/);
  await waitFor(() => expect(checks.at(-1)?.searchParams.get("amount_minor")).toBe("9000"));
  await user.type(within(dialog).getByLabelText(/^Paid now/), "4");
  await waitFor(() => expect(checks.at(-1)!.searchParams.get("amount_minor")).toBe("5000"));
  await user.click(within(dialog).getByRole("button", { name: "Paid in full" }));
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect(checks.map((url) => url.searchParams.get("amount_minor"))).not.toContain("0");
});

test("a customer without a limit shows no notice even under block", async () => {
  const { dialog, checks } = await openSale("block", "owner", { over_by_minor: 0, limit_minor: null });
  await waitFor(() => expect(checks.length).toBeGreaterThan(0));
  expect(within(dialog).queryByText("Over credit limit")).toBeNull();
  expect(saveButton(dialog)).toBeEnabled();
});

test.each<Role>(["member", "cashier"])("block: a %s sees the reason, Save is off and there is no override", async (role) => {
  const { dialog } = await openSale("block", role, { over_by_minor: 6000 });
  const notice = await within(dialog).findByText(/over their credit limit by/);
  expect(notice.closest("[role=alert]")).toHaveTextContent(/ask an owner or admin to allow it/i);
  expect(within(dialog).queryByRole("checkbox", { name: "Allow this sale anyway" })).toBeNull();
  await waitFor(() => expect(saveButton(dialog)).toBeDisabled());
});

test.each<Role>(["owner", "admin"])("block: an %s must tick Allow this sale anyway, which sends override_credit_limit", async (role) => {
  const { dialog, bodies, user } = await openSale("block", role, { over_by_minor: 6000 });
  const allow = await within(dialog).findByRole("checkbox", { name: "Allow this sale anyway" });
  await waitFor(() => expect(saveButton(dialog)).toBeDisabled());
  await user.click(allow);
  await waitFor(() => expect(saveButton(dialog)).toBeEnabled());
  await user.click(saveButton(dialog));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ amount_minor: 9000, override_credit_limit: true });
});

test("block: lowering the amount under the limit turns the block off and sends no override", async () => {
  const { dialog, checks, bodies, user } = await openSale("block", "owner", { over_by_minor: 6000 });
  await user.click(await within(dialog).findByRole("checkbox", { name: "Allow this sale anyway" }));
  server.use(
    http.get(`${accounts}/4/credit-check`, ({ request }) => {
      checks.push(new URL(request.url));
      return HttpResponse.json({
        limit_minor: 20000, balance_minor: 17000, balance_after_minor: 18000, over_by_minor: 0, policy: "block", allowed: true,
      });
    }),
  );
  const total = within(dialog).getByLabelText(/^Sale total/);
  await user.clear(total);
  await user.type(total, "1");
  await waitFor(() => expect(within(dialog).queryByText("Over credit limit")).toBeNull());
  await waitFor(() => expect(saveButton(dialog)).toBeEnabled());
  await user.click(saveButton(dialog));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).not.toHaveProperty("override_credit_limit");
});

test("block: the Allow-anyway tick does not carry over to another amount (or customer): it starts unticked and Save is off again", async () => {
  const { dialog, bodies, user } = await openSale("block", "owner", { over_by_minor: 6000 });
  const allow = await within(dialog).findByRole("checkbox", { name: "Allow this sale anyway" });
  await user.click(allow);
  await waitFor(() => expect(saveButton(dialog)).toBeEnabled());
  // A bigger sale is over the limit by more: the answer for 10 is 7,000 over.
  server.use(
    http.get(`${accounts}/4/credit-check`, () =>
      HttpResponse.json({
        limit_minor: 20000, balance_minor: 17000, balance_after_minor: 27000, over_by_minor: 7000, policy: "block", allowed: false,
      }),
    ),
  );
  const total = within(dialog).getByLabelText(/^Sale total/);
  await user.clear(total);
  await user.type(total, "10");
  await waitFor(() =>
    expect(within(dialog).getByText(/over their credit limit by/)).toHaveTextContent(/7[.,]000/),
  );
  expect(within(dialog).getByRole("checkbox", { name: "Allow this sale anyway" })).not.toBeChecked();
  await waitFor(() => expect(saveButton(dialog)).toBeDisabled());
  expect(bodies).toHaveLength(0);
});

test("the Allow-anyway checkbox sits outside the alert, so ticking it does not re-announce the alert", async () => {
  const { dialog } = await openSale("block", "owner", { over_by_minor: 6000 });
  const allow = await within(dialog).findByRole("checkbox", { name: "Allow this sale anyway" });
  expect(allow.closest("[role=alert],[role=status]")).toBeNull();
  expect(within(dialog).getByText(/over their credit limit by/).closest("[role=status]")).not.toBeNull();
});

test.each([
  ["member", true],
  ["owner", false],
] as const)("block: while the check is on its way, a %s's Save is off: %s", async (role, off) => {
  const { dialog } = await openSale("block", role, { over_by_minor: 0 });
  // Right after typing, the 300 ms wait has not even sent the request yet.
  if (off) expect(saveButton(dialog)).toBeDisabled();
  else expect(saveButton(dialog)).toBeEnabled();
  // Once the answer (not over the limit) is in, anyone can save.
  await waitFor(() => expect(saveButton(dialog)).toBeEnabled());
});

test("the server's refusal is shown in the dialog in its own words", async () => {
  const { dialog, user } = await openSale("warn", "owner", { over_by_minor: 0 });
  server.use(
    http.post(`${accounts}/4/sales`, () => HttpResponse.json({ detail: OVER }, { status: 409 })),
  );
  await user.click(saveButton(dialog));
  expect(await within(dialog).findByText(OVER)).toBeVisible();
});

test("a sale recorded over the limit under warn says so in a toast", async () => {
  const { dialog, user } = await openSale("warn", "owner", { over_by_minor: 6000 });
  server.use(
    http.post(`${accounts}/4/sales`, () =>
      HttpResponse.json(
        {
          sale: cashSale,
          payment: cashSalePayment,
          credit_warning: { limit_minor: 20000, balance_after_minor: 26000, over_by_minor: 6000 },
        },
        { status: 201 },
      ),
    ),
  );
  await user.click(saveButton(dialog));
  expect(await screen.findByText("Customer is over their credit limit")).toBeVisible();
});
