import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
import {
  cashSaleDetail,
  partlyPaidDetail,
  salesModules,
  salesOrg,
  serveSales,
  type SalesServe,
} from "../../test/sales-fixtures";
import type { Role } from "../../api/contracts";
import type { PdfDocumentSpec } from "../../document-engine/types";

const pdf = vi.hoisted(() => ({ render: vi.fn() }));
// Only the native PDF work is replaced; the route, session, API and the receipt builder are real.
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 30, 12, 0, 0) });
  pdf.render.mockReset();
  pdf.render.mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:receipt");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

async function open(
  path: string,
  role: Role = "owner",
  modules: string[] = salesModules,
  serve?: SalesServe,
) {
  const requests = serveSales(serve);
  server.use(
    http.get(`${base}/organizations/:id/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 8, offset: 0 }),
    ),
    http.get(`${base}/organizations/:id/customer-accounts/:clientId/settlement-preview`, () =>
      HttpResponse.json({ amount_minor: 0, settles: [], credit_left_minor: 0 }),
    ),
  );
  const route = await coreSetup(path, role, modules, salesOrg);
  serveSales(serve, requests);
  return { ...route, requests };
}
const lastSpec = () => pdf.render.mock.calls.at(-1)![0] as PdfDocumentSpec;
const panel = async (name: string | RegExp) =>
  (await screen.findByRole("heading", { name })).closest("section")!;

test("a paid cash sale shows its header, items as paid, the payment that settled it and the totals", async () => {
  await open("/org/21/sales/12");
  expect(
    await screen.findByRole("heading", { level: 1, name: "S-000012" }),
  ).toBeVisible();
  expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Sales");
  expect(
    within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Sales" }),
  ).toHaveAttribute("href", "/org/21/sales");
  const header = within(
    screen.getByRole("heading", { level: 1, name: "S-000012" }).closest(".record-header") as HTMLElement,
  );
  expect(header.getByText("Paid")).toBeVisible();
  expect(screen.getByRole("link", { name: "Short Client" })).toHaveAttribute(
    "href",
    "/org/21/customer_accounts/4",
  );

  const items = await panel("Items");
  const lines = within(items).getAllByRole("row").slice(1);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toHaveTextContent("Rice 5kg");
  expect(lines[0]).toHaveTextContent(/3\.000/);
  expect(lines[0]).toHaveTextContent("Paid");
  expect(lines[1]).toHaveTextContent("Oil 1L");

  const paidBy = await panel(/^Paid by/);
  const payments = within(paidBy).getAllByRole("row").slice(1);
  expect(payments).toHaveLength(1);
  expect(
    within(payments[0]!).getByRole("link", { name: "R-000004" }),
  ).toHaveAttribute(
    "href",
    "/org/21/customer_accounts/4?from=2026-10-30&to=2026-10-30",
  );
  expect(payments[0]).toHaveTextContent("Paid with the sale");
  expect(payments[0]).toHaveTextContent("UPI");
  expect(payments[0]).toHaveTextContent(/5\.500/);

  const totals = within(await panel("Totals"));
  expect(totals.getByText("Bill amount").nextElementSibling).toHaveTextContent(/5\.500/);
  expect(totals.getByText("Paid").nextElementSibling).toHaveTextContent(/5\.500/);
  expect(totals.getByText("Balance").nextElementSibling).toHaveTextContent(/0\.000/);
  // Plain wording: no ledger terms anywhere.
  expect(document.body).not.toHaveTextContent(/debit|credit|settle/i);
});

test("a part-paid credit sale shows covered and open lines in plain words, its overdue badge and a Paid by list", async () => {
  await open("/org/21/sales/11");
  await screen.findByRole("heading", { level: 1, name: "S-000011" });
  expect(screen.getByText("Partly paid")).toBeVisible();
  expect(screen.getByText("Overdue")).toBeVisible();
  const lines = within(await panel("Items")).getAllByRole("row").slice(1);
  expect(lines[0]).toHaveTextContent("Widget");
  expect(lines[0]).toHaveTextContent(/Part paid \(.*6\.000 of .*10\.000\)/);
  expect(lines[1]).toHaveTextContent("Bag");
  expect(lines[1]).toHaveTextContent("1.5");
  expect(lines[1]).toHaveTextContent("Not paid");

  const payment = within(await panel(/^Paid by/)).getAllByRole("row")[1]!;
  expect(payment).toHaveTextContent("R-000003");
  expect(payment).toHaveTextContent("Cash");
  // 6.000 of the payment's 9.000 went to this bill.
  expect(payment).toHaveTextContent(/6\.000.* of .*9\.000/);
  expect(within(payment).queryByText("Paid with the sale")).toBeNull();

  const totals = within(await panel("Totals"));
  expect(totals.getByText("Balance").nextElementSibling).toHaveTextContent(/7\.000/);
});

test("Record payment opens the payment dialog for this customer", async () => {
  const { user } = await open("/org/21/sales/11");
  await user.click(await screen.findByRole("button", { name: "Record payment" }));
  expect(
    await screen.findByRole("dialog", { name: /Record payment/ }),
  ).toHaveTextContent("Ravi Stores");
});

test("a fully paid sale has no Record payment action", async () => {
  await open("/org/21/sales/12");
  await screen.findByRole("heading", { level: 1, name: "S-000012" });
  expect(screen.queryByRole("button", { name: "Record payment" })).toBeNull();
});

test("a void sale says so, with the reason, and offers no payment, receipt or void", async () => {
  await open("/org/21/sales/9");
  await screen.findByRole("heading", { level: 1, name: "S-000009" });
  expect(screen.getByText("This sale is void")).toBeVisible();
  expect(screen.getByText(/Reason: Wrong customer/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Record payment" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Receipt" })).toBeNull();
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  expect(
    screen.getByText("This sale is void, so no payment counts towards it."),
  ).toBeVisible();
  const line = within(await panel("Items")).getAllByRole("row")[1]!;
  expect(line).not.toHaveTextContent(/Not paid|Paid/);
});

test("a sale recorded as a total says it has no item lines", async () => {
  await open("/org/21/sales/11", "owner", salesModules, {
    detail: () => ({ ...partlyPaidDetail, lines: [], note: "Lump sum" }),
  });
  expect(
    await screen.findByText(/This sale was recorded as a total, without item lines. Note: Lump sum/),
  ).toBeVisible();
});

test("permissions on the sale: viewers can read and print, members can take payments, only managers void", async () => {
  for (const [role, canPay, canVoid, canReceipt] of [
    ["owner", true, true, false],
    ["admin", true, true, false],
    ["member", true, false, false],
    ["viewer", false, false, false],
  ] as const) {
    await open("/org/21/sales/11", role);
    await screen.findByRole("heading", { level: 1, name: "S-000011" });
    expect(!!screen.queryByRole("button", { name: "Record payment" }), role).toBe(canPay);
    expect(!!screen.queryByRole("button", { name: "More actions" }), role).toBe(canVoid);
    expect(!!screen.queryByRole("button", { name: "Receipt" }), role).toBe(canReceipt);
    cleanup();
    server.resetHandlers();
  }
  // A cash sale's receipt is open to everyone who can read it.
  await open("/org/21/sales/12", "viewer");
  expect(await screen.findByRole("button", { name: "Receipt" })).toBeVisible();
});

test("a manager voids the sale from its page with a reason", async () => {
  const { user, requests } = await open("/org/21/sales/11");
  await user.click(await screen.findByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Void sale" }));
  const dialog = await screen.findByRole("dialog", { name: "Void S-000011" });
  await user.type(within(dialog).getByRole("textbox", { name: /Reason/ }), "Duplicate");
  await user.click(within(dialog).getByRole("button", { name: "Void entry" }));
  await waitFor(() => expect(requests.voids).toEqual([{ id: 11, body: { reason: "Duplicate" } }]));
  // The detail is read again after the void.
  await waitFor(() => expect(requests.detail.length).toBeGreaterThan(1));
});

test("the Receipt button previews a cash sale receipt with download and share", async () => {
  const { user } = await open("/org/21/sales/12");
  await user.click(await screen.findByRole("button", { name: "Receipt" }));
  const dialog = await screen.findByRole("dialog", { name: "Cash sale receipt" });
  expect(lastSpec().title).toBe("CASH SALE RECEIPT");
  expect(lastSpec().reference).toBe("S-000012");
  expect(lastSpec().page).toMatchObject({ width: 419.53 });
  expect(within(dialog).getByRole("link", { name: "Download PDF" })).toHaveAttribute(
    "download",
    "receipt-S-000012.pdf",
  );
  expect(within(dialog).getByRole("button", { name: "Share" })).toBeVisible();

  await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Receipt (A4)" }));
  await screen.findByRole("dialog", { name: "Cash sale receipt" });
  expect(lastSpec().page).toMatchObject({ width: 595.28 });
});

test("a register row prints the receipt after loading the sale's lines", async () => {
  const { user, requests } = await open("/org/21/sales");
  await user.click(await screen.findByRole("button", { name: "Actions for S-000012" }));
  expect(requests.detail).toEqual([]);
  await user.click(await screen.findByRole("menuitem", { name: "Receipt (A5)" }));
  await screen.findByRole("dialog", { name: "Cash sale receipt" });
  expect(requests.detail).toEqual([12]);
  expect(lastSpec().reference).toBe("S-000012");
});

test("a sale that does not exist says so and links back to Sales", async () => {
  await open("/org/21/sales/999");
  expect(await screen.findByText("Sale not found")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to Sales" })).toHaveAttribute(
    "href",
    "/org/21/sales",
  );
});

test("a failed detail request offers a retry", async () => {
  let fail = true;
  const { user } = await open("/org/21/sales/12", "owner", salesModules, {
    detail: () =>
      fail
        ? new HttpResponse(JSON.stringify({ detail: "x" }), { status: 500 })
        : cashSaleDetail,
  });
  expect(await screen.findByText("Could not load this sale")).toBeVisible();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { level: 1, name: "S-000012" })).toBeVisible();
});

test("with the sales module off a sale link is unavailable", async () => {
  await open("/org/21/sales/12", "owner", ["dashboard", "clients", "customer_accounts"]);
  expect(
    await screen.findByText("This page is unavailable in your workspace."),
  ).toBeVisible();
});
