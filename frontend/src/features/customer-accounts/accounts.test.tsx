import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  listResponse,
  statementResponse,
} from "../../test/account-fixtures";
import type { Role } from "../../api/contracts";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;

/** Mounts the app at `path` with the customer accounts module on and the read routes served. */
async function setup(
  path: string,
  role: Role = "owner",
  statement: JsonBodyType = statementResponse as unknown as JsonBodyType,
) {
  const requests: URL[] = [];
  server.use(
    http.get(accounts, ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json(listResponse);
    }),
    http.get(`${accounts}/4/statement`, ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json(statement);
    }),
    http.get(`${base}/organizations/21/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 }),
    ),
  );
  const route = await coreSetup(path, role, accountModules);
  return { ...route, requests };
}

test("lists customers with the account summary and sends the filters to the server", async () => {
  const { user, router, requests } = await setup("/org/21/customer_accounts");
  expect(
    await screen.findByRole("link", { name: "Short Client" }),
  ).toBeVisible();
  // Summary strip: total owed, customers owing, overdue.
  expect(
    within(screen.getByRole("region", { name: "Total owed" })).getByText(
      /17\.000/,
    ),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Customers owing" })).getByText(
      "1",
    ),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Overdue" })).getByText(
      /12\.000/,
    ),
  ).toBeVisible();
  // Overdue amount with the oldest-overdue badge, and a credit balance labelled as credit.
  expect(screen.getByText("40 days overdue")).toBeVisible();
  const credit = screen
    .getByRole("link", { name: "Credit Customer" })
    .closest("tr")!;
  expect(within(credit).getByText("credit")).toBeVisible();
  expect(requests.at(-1)!.searchParams.get("limit")).toBe("20");
  expect(requests.at(-1)!.searchParams.get("overdue")).toBeNull();

  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Show" }),
    "Overdue",
  );
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("overdue")).toBe("true"),
  );
  expect(router.state.location.search).toContain("show=overdue");
  expect(
    screen.getByRole("list", { name: "Active filters" }),
  ).toHaveTextContent("Showing: Overdue");

  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Show" }),
    "Owing money",
  );
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("only_owing")).toBe("true"),
  );
  expect(requests.at(-1)!.searchParams.get("overdue")).toBeNull();

  await user.type(
    screen.getByRole("searchbox", { name: "Search Customer accounts" }),
    "short",
  );
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("q")).toBe("short"),
  );
});

test("row actions open the statement and record a payment; viewers only read", async () => {
  const owner = await setup("/org/21/customer_accounts");
  await screen.findByRole("link", { name: "Short Client" });
  expect(
    screen.getByRole("link", { name: "Statement Short Client" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/4");
  await owner.user.click(
    screen.getByRole("button", { name: "Actions for Short Client" }),
  );
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual(["Record sale", "Record payment"]);
  await owner.user.keyboard("{Escape}");
});

test("viewers cannot record anything from the list", async () => {
  await setup("/org/21/customer_accounts", "viewer");
  await screen.findByRole("link", { name: "Short Client" });
  expect(screen.queryByRole("link", { name: "Record sale" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Actions for Short Client" }),
  ).toBeNull();
  expect(
    screen.getByRole("link", { name: "Statement Short Client" }),
  ).toBeVisible();
});

test("the statement shows paid, partly paid, open and overdue with what remains and what each payment settled", async () => {
  const { user } = await setup("/org/21/customer_accounts/4");
  expect(
    await screen.findByRole("heading", { name: "Short Client" }),
  ).toBeVisible();
  // Highlights.
  expect(screen.getByText("Balance due")).toBeVisible();
  const rowFor = statementRow;

  const paid = rowFor("S-000001");
  expect(within(paid).getByText("Paid")).toBeVisible();
  expect(within(paid).getByText(/Nothing remaining/)).toBeVisible();

  const partly = rowFor("S-000002");
  expect(within(partly).getByText("Partly paid")).toBeVisible();
  expect(within(partly).getByText("Overdue")).toBeVisible();
  expect(
    within(partly).getByText(/12\.000/, { selector: "p *, p" }),
  ).toBeVisible();

  const open = rowFor("S-000003");
  expect(within(open).getByText("Open")).toBeVisible();
  expect(within(open).getByText("Overdue")).toBeVisible();

  // The payment names what it settled; the partly covered bill is called "part of".
  expect(
    within(rowFor("R-000001")).getByText("Paid S-000001, part of S-000002"),
  ).toBeVisible();

  // Lines expand with their coverage: covered marked, the partly covered flagged, open plain.
  await user.click(within(partly).getByRole("button", { name: /3 lines/ }));
  const lines = within(within(partly).getByRole("list", { name: "Lines" }));
  const sugar = lines.getByText(/Sugar/).closest("li")!;
  expect(within(sugar).getByText(/Paid/)).toBeVisible();
  const flour = lines.getByText(/Flour/).closest("li")!;
  expect(within(flour).getByText(/Partly paid \(/)).toBeVisible();
  const tea = lines.getByText(/Tea/).closest("li")!;
  expect(within(tea).queryByText(/Paid/)).toBeNull();
  await user.click(within(partly).getByRole("button", { name: /3 lines/ }));
  expect(within(partly).queryByRole("list", { name: "Lines" })).toBeNull();
});

test("a voided entry stays visible, struck through, with its reason and no balance", async () => {
  await setup("/org/21/customer_accounts/4");
  await screen.findByRole("heading", { name: "Short Client" });
  const voided = screen
    .getAllByRole("row")
    .find((row) => row.textContent?.includes("S-000004"))!;
  expect(within(voided).getByText("Voided: Wrong customer")).toBeVisible();
  // The status badge, and "Void" where the balance would be.
  expect(within(voided).getAllByText("Void")).toHaveLength(2);
  expect(within(voided).getAllByRole("cell")[5]).toHaveTextContent("Void");
  expect(
    within(voided)
      .getByText(/3\.000/)
      .closest(".line-through"),
  ).not.toBeNull();
  // No running balance and no Void action for an entry that is already void.
  expect(
    within(voided).queryByRole("button", { name: /Actions for/ }),
  ).toBeNull();
});

test("the date range is sent to the statement route", async () => {
  const { user, requests } = await setup("/org/21/customer_accounts/4");
  await screen.findByRole("heading", { name: "Short Client" });
  await user.type(screen.getByLabelText("From"), "2026-09-05");
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("from")).toBe("2026-09-05"),
  );
  await user.type(screen.getByLabelText("To"), "2026-09-30");
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("to")).toBe("2026-09-30"),
  );
});

test("viewers see the statement without any recording or void action", async () => {
  await setup("/org/21/customer_accounts/4", "viewer");
  await screen.findByRole("heading", { name: "Short Client" });
  expect(screen.queryByRole("link", { name: "Record sale" })).toBeNull();
  for (const name of [
    "Record payment",
    "Record return",
    "Previous balance",
    "More actions",
  ])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Void" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Statement PDF" }),
  ).toBeVisible();
});

test("Record sale and Record payment are the triggers; members get Return and Previous balance under More actions, never Edit credit terms, Adjustment or Refund", async () => {
  const { user } = await setup("/org/21/customer_accounts/4", "member");
  await screen.findByRole("heading", { name: "Short Client" });
  expect(screen.getByRole("link", { name: "Record sale" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Record payment" })).toBeVisible();
  // Return and Previous balance are no longer buttons of their own.
  expect(screen.queryByRole("button", { name: "Record return" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
    "Record return",
    "Previous balance",
  ]);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menuitem", { name: "Void" })).toBeNull();
});

test("owners find Return, Previous balance, Adjustment and Refund behind More actions and Void on each live row", async () => {
  const { user } = await setup("/org/21/customer_accounts/4");
  await screen.findByRole("heading", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "More actions" }));
  expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
    "Record return",
    "Previous balance",
    "Edit credit terms",
    "Adjustment",
    "Refund",
  ]);
  await user.keyboard("{Escape}");
  await user.click(
    screen.getByRole("button", { name: "Actions for S-000003" }),
  );
  expect(screen.getByRole("menuitem", { name: "Void" })).toBeVisible();
});

test("Previous balance stays in the menu but is disabled, with the reason, once one exists", async () => {
  const withOpening = {
    ...statementResponse,
    entries: [
      {
        ...(statementResponse.entries[0] as object),
        id: 40,
        entry_type: "OPENING",
        reference_no: "",
      },
    ],
  };
  const { user } = await setup(
    "/org/21/customer_accounts/4",
    "owner",
    withOpening,
  );
  await screen.findByRole("heading", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "More actions" }));
  const item = screen.getByRole("menuitem", { name: /Previous balance/ });
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveTextContent("Already recorded for this customer");
});

test("More actions on a client links to the customer account statement when the module is on", async () => {
  const { user } = await setup("/org/21/clients/4");
  await user.click(await screen.findByRole("button", { name: "More actions" }));
  expect(
    await screen.findByRole("menuitem", { name: "Open account" }),
  ).toHaveAttribute("href", "/org/21/customer_accounts/4");
});

/** The statement row whose Ref cell is exactly `reference` (other rows can mention it in their "settled" text). */
function statementRow(reference: string): HTMLElement {
  const row = screen
    .getAllByRole("row")
    .find(
      (candidate) =>
        within(candidate).queryAllByRole("cell")[1]?.textContent === reference,
    );
  if (!row) throw new Error(`No statement row ${reference}`);
  return row;
}
