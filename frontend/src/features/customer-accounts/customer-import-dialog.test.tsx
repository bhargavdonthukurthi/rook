import {
  beforeAll,
  afterAll,
  afterEach,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { accountModules, listResponse } from "../../test/account-fixtures";
import { chooseOption } from "../../test/select";
import type { Role } from "../../api/contracts";

// Workers are a browser boundary: the file reader is replaced by a plain function. The dialog's own parsing, checking
// and batching stay real.
const reader = vi.hoisted(() => ({
  read: async (): Promise<Record<string, string[][]>> => ({}),
}));
vi.mock("../../import-engine", async (original) => ({
  ...(await original<typeof import("../../import-engine")>()),
  parseSpreadsheetWorker: () => reader.read(),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  reader.read = async () => ({});
});
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;

type Row = {
  name: string;
  phone?: string;
  opening_balance_minor?: number;
  opening_date?: string;
  credit_days?: number;
  credit_limit_minor?: number;
};
type ImportBody = { rows: Row[]; dry_run: boolean; duplicates: string };

/**
 * Import route double. A row named "Existing" matches a customer (action skip, with a balance unless it carries none);
 * a row named "Has balance" matches one that already has a previous balance (a warning, no balance); "Server problem"
 * is an error. Every other row is a new customer. KWD has three decimals.
 */
function importHandler(
  bodies: ImportBody[],
  options: {
    refuse?: (body: ImportBody) => boolean;
    /** The answer is lost (a dropped connection): the request may or may not have been saved. */
    drop?: (body: ImportBody) => boolean;
    /** Receives the Idempotency-Key header of every committing request (null when it has none). */
    keys?: (string | null)[];
  } = {},
) {
  return http.post(`${accounts}/import`, async ({ request }) => {
    const body = (await request.json()) as ImportBody;
    bodies.push(body);
    if (!body.dry_run) options.keys?.push(request.headers.get("Idempotency-Key"));
    if (!body.dry_run && options.drop?.(body)) return HttpResponse.error();
    const errors = body.rows.flatMap((row, index) =>
      row.name === "Server problem"
        ? [{ index, field: "name", message: "Something the server refused" }]
        : [],
    );
    const warnings = body.rows.flatMap((row, index) =>
      row.name === "Has balance" && row.opening_balance_minor
        ? [
            {
              index,
              field: "opening_balance_minor",
              message:
                "This customer already has a previous balance; the balance in this row was not added",
            },
          ]
        : [],
    );
    const results = body.rows.map((row, index) => {
      const failed = errors.some((e) => e.index === index);
      const matched = row.name === "Existing" || row.name === "Has balance";
      return {
        index,
        action: failed
          ? ("error" as const)
          : matched
            ? ("skip" as const)
            : ("create" as const),
        client_id: matched ? 4 : null,
        balance_added:
          !failed &&
          !warnings.some((w) => w.index === index) &&
          (row.opening_balance_minor ?? 0) > 0,
      };
    });
    const report = {
      dry_run: body.dry_run,
      created: results.filter((r) => r.action === "create").length,
      updated: 0,
      skipped: results.filter((r) => r.action === "skip").length,
      balances: results.filter((r) => r.balance_added).length,
      balance_total_minor: body.rows.reduce(
        (sum, row, index) =>
          sum +
          (results[index]!.balance_added
            ? (row.opening_balance_minor ?? 0)
            : 0),
        0,
      ),
      errors,
      warnings,
      results,
      // Like the server: only when some row carries a credit term.
      ...(body.rows.some(
        (row) =>
          row.credit_days !== undefined || row.credit_limit_minor !== undefined,
      )
        ? {
            terms_set: body.rows.filter(
              (row) =>
                row.credit_days !== undefined ||
                row.credit_limit_minor !== undefined,
            ).length,
          }
        : {}),
    };
    if (!body.dry_run && (errors.length > 0 || options.refuse?.(body)))
      return HttpResponse.json({ detail: report }, { status: 422 });
    return HttpResponse.json(report);
  });
}

/** Mounts the customer accounts page as `role`; the list route counts how often it is read. */
async function setup(role: Role = "owner") {
  cleanup();
  const lists = { count: 0 };
  server.use(
    http.get(accounts, () => {
      lists.count += 1;
      return HttpResponse.json(listResponse);
    }),
  );
  const route = await coreSetup(
    "/org/21/customer_accounts",
    role,
    accountModules,
  );
  await screen.findByText("Short Client");
  return { ...route, lists };
}

async function openDialog(sheet: string[][], role: Role = "owner") {
  reader.read = async () => ({ Sheet1: sheet });
  const setupResult = await setup(role);
  await setupResult.user.click(
    screen.getByRole("button", { name: "Import customers" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Import customers",
  });
  await setupResult.user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "customers.csv", { type: "text/csv" }),
  );
  await within(dialog).findByText(/Match your columns/);
  return { ...setupResult, dialog };
}

const khata = [
  ["Customer name", "Mobile", "Outstanding", "Date"],
  ["Ravi Kumar", "98765 43210", "1,250.500", "2026-03-31"],
  ["Meena", "", "0.250", ""],
  ["Plain", "", "", ""],
];

test("matches headings, checks with a dry run, shows counts and the total, then commits balances as minor units", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog, lists } = await openDialog(khata);
  expect(within(dialog).getByLabelText(/^Name/)).toHaveDisplayValue(
    "Customer name",
  );
  expect(within(dialog).getByLabelText("Phone")).toHaveDisplayValue("Mobile");
  expect(within(dialog).getByLabelText("Previous balance")).toHaveDisplayValue(
    "Outstanding",
  );
  expect(
    within(dialog).getByLabelText("Date of the balance"),
  ).toHaveDisplayValue("Date");
  await within(dialog).findByText(/3 rows found, 0 with problems/);

  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(
    /Checked 3 rows: 3 new customers, 0 already customers, 0 with problems\./,
  );
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ dry_run: true, duplicates: "skip" });
  // The balance total is shown in the organization currency (KWD, three decimals): 1,250.500 + 0.250.
  const totals = within(dialog).getByText(/Previous balances to add: 2/);
  expect(totals).toHaveTextContent(/1,250\.750/);
  const table = within(dialog).getByRole("table");
  expect(within(table).getAllByText("New customer")).toHaveLength(3);

  const lookedUp = lists.count;
  await user.click(
    within(dialog).getByRole("button", { name: "Import 3 customers" }),
  );
  await within(dialog).findByText(
    /Import finished: 3 customers added, 0 updated, 0 already there\./,
  );
  expect(
    within(dialog).getByText(/Previous balances added: 2/),
  ).toHaveTextContent(/1,250\.750/);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toMatchObject({ dry_run: false, duplicates: "skip" });
  expect(bodies[1]?.rows).toEqual([
    {
      name: "Ravi Kumar",
      phone: "98765 43210",
      opening_balance_minor: 1250500,
      opening_date: "2026-03-31",
    },
    { name: "Meena", opening_balance_minor: 250 },
    { name: "Plain" },
  ]);
  // The customer list is read again so the new customers and totals show.
  await waitFor(() => expect(lists.count).toBeGreaterThan(lookedUp));
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the choice for existing customers is sent, and a matched customer can still get a first balance", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Name", "Phone", "Balance"],
    ["Existing", "11111", "5"],
    ["Has balance", "22222", "7"],
    ["Fresh", "", ""],
  ]);
  await chooseOption(
    user,
    within(dialog).getByLabelText("If a customer already exists"),
    "Fill in blank details only",
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(
    /Checked 3 rows: 1 new customer, 2 already customers, 0 with problems\./,
  );
  expect(bodies[0]).toMatchObject({ dry_run: true, duplicates: "update" });
  const table = within(dialog).getByRole("table");
  expect(within(table).getAllByText("Already a customer")).toHaveLength(2);
  expect(
    within(table).getByText("The previous balance will be added"),
  ).toBeVisible();
  // The server's warning is shown in plain words and that balance is not counted.
  expect(
    within(table).getByText(
      "Already has a previous balance, so the balance in this row will not be added",
    ),
  ).toBeVisible();
  expect(within(dialog).getByText(/Previous balances to add: 1/)).toBeVisible();
  // Two customers would change (a new one and a first balance); the one whose balance is refused changes nothing.
  await user.click(
    within(dialog).getByRole("button", { name: "Import 2 customers" }),
  );
  await within(dialog).findByText(
    /Import finished: 1 customer added, 0 updated, 2 already there\./,
  );
});

test("problems found in the file are listed first and block the import until those rows are left out", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Name", "Phone", "Balance"],
    ["Good", "111", "2"],
    ["Server problem", "222", ""],
    ["Negative", "333", "-5"],
    ["Good", "444", ""],
  ]);
  // A negative balance and a repeated name are caught before anything is sent.
  await within(dialog).findByText(/4 rows found, 2 with problems/);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(
    /Checked 4 rows: 1 new customer, 0 already customers, 3 with problems\./,
  );
  const rows = within(within(dialog).getByRole("table")).getAllByRole("row");
  const text = rows.map((row) => row.textContent ?? "").join("\n");
  // Server wording that is not a known message (FastAPI / pydantic text) never reaches the user.
  expect(text).toContain("Check this value");
  expect(text).not.toContain("Something the server refused");
  expect(text).toContain("Previous balance: A balance cannot be negative");
  expect(text).toContain("Same name as row 2");
  // Only the locally valid rows reached the server.
  expect(bodies[0]?.rows.map((r) => r.name)).toEqual([
    "Good",
    "Server problem",
  ]);
  const submit = within(dialog).getByRole("button", {
    name: "Import 1 customer",
  });
  expect(submit).toBeDisabled();
  await chooseOption(
    user,
    within(dialog).getByLabelText("Rows with problems"),
    "Leave those rows out and import the rest",
  );
  expect(submit).toBeEnabled();
  await user.click(submit);
  await within(dialog).findByText(/Import finished: 1 customer added/);
  expect(bodies.at(-1)).toMatchObject({ dry_run: false });
  expect(bodies.at(-1)?.rows.map((r) => r.name)).toEqual(["Good"]);
});

test("files over 500 rows go in batches; a refused batch writes nothing and is reported with its rows", async () => {
  const bodies: ImportBody[] = [];
  let commits = 0;
  server.use(
    importHandler(bodies, {
      refuse: (body) => !body.dry_run && ++commits === 2,
    }),
  );
  const { user, dialog } = await openDialog([
    ["Name", "Balance"],
    ...Array.from({ length: 1200 }, (_, i) => [`Customer ${i + 1}`, "1"]),
  ]);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 1,200 rows: 1,200 new customers/);
  expect(bodies.map((b) => b.rows.length)).toEqual([500, 500, 200]);
  expect(bodies.every((b) => b.dry_run)).toBe(true);

  await user.click(
    within(dialog).getByRole("button", { name: "Import 1,200 customers" }),
  );
  await within(dialog).findByText(
    /The import stopped\. So far 500 customers added/,
  );
  expect(bodies.filter((b) => !b.dry_run).map((b) => b.rows.length)).toEqual([
    500, 500,
  ]);
  expect(
    within(dialog).getByText(
      /Batch 2 of 3 \(rows 502 to 1,001\) was not imported and nothing from it was saved/,
    ),
  ).toBeVisible();
  expect(
    within(dialog).getByText(/Batches before it \(1\) are saved/),
  ).toBeVisible();
  // The third batch was never attempted: no automatic retry or continue.
  expect(bodies.at(-1)?.dry_run).toBe(true);
});

test("a lost answer is not reported as 'nothing was saved'; the import continues with the remaining batches", async () => {
  const bodies: ImportBody[] = [];
  const keys: (string | null)[] = [];
  let commits = 0;
  server.use(
    importHandler(bodies, { drop: () => ++commits === 2, keys }),
  );
  const { user, dialog, lists } = await openDialog([
    ["Name", "Balance"],
    ...Array.from({ length: 1200 }, (_, i) => [`Customer ${i + 1}`, "1"]),
  ]);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 1,200 rows/);
  const lookedUp = lists.count;
  await user.click(
    within(dialog).getByRole("button", { name: "Import 1,200 customers" }),
  );
  await within(dialog).findByText(
    /The import stopped\. So far 500 customers added/,
  );
  expect(
    within(dialog).getByText(/Batch 2 of 3 .* may have been saved/),
  ).toBeVisible();
  expect(
    within(dialog).getByText(/Check the customer list before importing again/),
  ).toBeVisible();
  expect(within(dialog).queryByText(/nothing from it was saved/)).toBeNull();
  // The list is read again: the doubtful batch may be in it.
  await waitFor(() => expect(lists.count).toBeGreaterThan(lookedUp));
  // Continue sends batches 2 and 3 only; the first is not sent again.
  const sentBefore = bodies.filter((b) => !b.dry_run).length;
  await user.click(
    within(dialog).getByRole("button", {
      name: "Continue with 2 remaining batches",
    }),
  );
  await within(dialog).findByText(
    /Import finished: 1,200 customers added, 0 updated, 0 already there\./,
  );
  const resent = bodies.filter((b) => !b.dry_run).slice(sentBefore);
  expect(resent.map((b) => b.rows.length)).toEqual([500, 200]);
  expect(resent[0]?.rows[0]?.name).toBe("Customer 501");
  // One Idempotency-Key per committing batch: batch 2 is retried under the key it was first sent with, batch 3 has its own.
  expect(keys).toHaveLength(4);
  expect(keys.every((key) => key !== null && key !== "")).toBe(true);
  expect(keys[2]).toBe(keys[1]);
  expect(new Set(keys).size).toBe(3);
  expect(keys[3]).not.toBe(keys[0]);
  expect(
    within(dialog).queryByRole("button", { name: /Continue with/ }),
  ).toBeNull();
});

test("a refused (422) batch offers no continue: the file has to be fixed", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies, { refuse: () => true }));
  const { user, dialog } = await openDialog([
    ["Name", "Balance"],
    ["Ravi", "1"],
  ]);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await user.click(
    within(dialog).getByRole("button", { name: "Import 1 customer" }),
  );
  await within(dialog).findByText(/nothing from it was saved/);
  expect(
    within(dialog).queryByRole("button", { name: /Continue with/ }),
  ).toBeNull();
});

test("a duplicate between two batches is caught in the file, not left to the server", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Name", "Phone"],
    ...Array.from({ length: 600 }, (_, i) => [
      `Customer ${i + 1}`,
      `90000${String(i).padStart(5, "0")}`,
    ]),
    ["Another name", "9000000000"],
  ]);
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(
    /Checked 601 rows: 600 new customers, 0 already customers, 1 with problems/,
  );
  expect(within(dialog).getByText(/Same phone number as row 2/)).toBeVisible();
});

test("a file without a Name column cannot be checked until it is matched", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Thing", "Amount"],
    ["Ravi", "1"],
  ]);
  expect(
    within(dialog).getByText("Match the Name column to continue."),
  ).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Check file" }),
  ).toBeDisabled();
  await chooseOption(user, within(dialog).getByLabelText(/^Name/), "Thing");
  expect(
    within(dialog).getByRole("button", { name: "Check file" }),
  ).toBeEnabled();
});

test("the template download is a CSV whose headings the importer matches", async () => {
  const blobs: Blob[] = [];
  const revoke = vi.fn();
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      blobs.push(blob);
      return "blob:template";
    },
    revokeObjectURL: revoke,
  });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  const { user } = await setup();
  await user.click(screen.getByRole("button", { name: "Import customers" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Import customers",
  });
  await user.click(
    within(dialog).getByRole("button", { name: "Download CSV template" }),
  );
  expect(click).toHaveBeenCalled();
  const text = await blobs[0]!.text();
  expect(text.split("\r\n")[0]).toBe(
    "Name,Phone,Email,Address,Previous balance,Date of the balance,Due date,Credit days,Credit limit",
  );
  click.mockRestore();
  Reflect.deleteProperty(URL, "createObjectURL");
  // Revoked a moment after the click, not in the same tick; the stub stays so the late call never fails.
  expect(revoke).not.toHaveBeenCalled();
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:template"), {
    timeout: 3000,
  });
});

test("an unreadable file shows the reader's message and keeps the dialog usable", async () => {
  reader.read = async () => {
    throw new Error("Choose a spreadsheet smaller than 10 MB.");
  };
  const { user } = await setup();
  await user.click(screen.getByRole("button", { name: "Import customers" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Import customers",
  });
  await user.upload(
    within(dialog).getByLabelText(/Choose file/),
    new File(["x"], "big.csv", { type: "text/csv" }),
  );
  expect(
    await within(dialog).findByText("Choose a spreadsheet smaller than 10 MB."),
  ).toBeVisible();
  expect(
    within(dialog).queryByRole("button", { name: "Check file" }),
  ).toBeNull();
});

test.each([
  ["owner", true],
  ["admin", true],
  ["member", true],
  ["cashier", false],
  ["viewer", false],
] as const)("%s: the Import customers action is %s", async (role, offered) => {
  await setup(role);
  const button = screen.queryByRole("button", { name: "Import customers" });
  if (offered) expect(button).toBeVisible();
  else expect(button).toBeNull();
});

test("credit days and the credit limit are matched, previewed, sent as whole days and minor units, and counted", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Name", "Credit period", "Credit limit"],
    ["Ravi", "30 days", "5,000.500"],
    ["Meena", "", "0"],
    ["Plain", "", ""],
  ]);
  expect(within(dialog).getByLabelText("Credit days")).toHaveDisplayValue(
    "Credit period",
  );
  expect(within(dialog).getByLabelText("Credit limit")).toHaveDisplayValue(
    "Credit limit",
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText("Credit terms to set: 2 customers.");
  expect(bodies[0]?.rows).toEqual([
    { name: "Ravi", credit_days: 30, credit_limit_minor: 5000500 },
    { name: "Meena", credit_limit_minor: 0 },
    { name: "Plain" },
  ]);
  const table = within(dialog).getByRole("table");
  expect(within(table).getByText(/30 days/)).toBeVisible();
  expect(within(table).getByText(/no credit/)).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Import 3 customers" }),
  );
  await within(dialog).findByText("Credit terms set: 2 customers.");
});

test("a bad credit term is a problem before anything is sent, and a file without terms shows no terms line", async () => {
  const bodies: ImportBody[] = [];
  server.use(importHandler(bodies));
  const { user, dialog } = await openDialog([
    ["Name", "Credit days"],
    ["Ravi", "4000"],
  ]);
  await within(dialog).findByText(/1 row found, 1 with problems/);
  expect(
    within(dialog).getByRole("button", { name: "Check file" }),
  ).toBeDisabled();
  await chooseOption(
    user,
    within(dialog).getByLabelText("Credit days"),
    "Not in my file",
  );
  await user.click(within(dialog).getByRole("button", { name: "Check file" }));
  await within(dialog).findByText(/Checked 1 row: 1 new customer/);
  expect(within(dialog).queryByText(/Credit terms to set/)).toBeNull();
});
