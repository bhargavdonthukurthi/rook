import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  cashSale,
  cashSalePayment,
  listResponse,
  openSale,
  statementResponse,
} from "../../test/account-fixtures";
import type { PdfDocumentSpec } from "../../document-engine/types";

const pdf = vi.hoisted(() => ({ render: vi.fn() }));
// Only the native PDF work is replaced; the route, session, API and spec builders are real.
vi.mock("../../document-engine", () => ({ renderPdf: pdf.render }));
vi.mock("../../api/document-fonts", () => ({
  loadDocumentFonts: async () => ({ regular: new Uint8Array() }),
}));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  pdf.render.mockReset();
  pdf.render.mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:receipt");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;
const lastSpec = () => pdf.render.mock.calls.at(-1)![0] as PdfDocumentSpec;

async function open(path: string) {
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(statementResponse),
    ),
    http.get(`${accounts}/4/settlement-preview`, () =>
      HttpResponse.json({ amount_minor: 0, settles: [], credit_left_minor: 0 }),
    ),
  );
  const route = await coreSetup(path, "owner", accountModules);
  if (path.endsWith("customer_accounts"))
    await screen.findByRole("link", { name: "Short Client" });
  else await screen.findByRole("heading", { name: "Short Client" });
  return route;
}

test("a cash sale via Save & Receipt opens the receipt preview directly, and Save & New shows a short toast", async () => {
  server.use(
    http.post(`${accounts}/4/sales`, () =>
      HttpResponse.json(
        { sale: cashSale, payment: cashSalePayment },
        { status: 201 },
      ),
    ),
  );
  const { user, router } = await open("/org/21/customer_accounts/4");
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/sales/new"),
  );
  await screen.findByRole("heading", { name: "New sale" });
  await user.click(screen.getByRole("button", { name: "Single total" }));
  await user.type(screen.getByLabelText(/^Sale total/), "5");
  await user.click(screen.getByRole("button", { name: "Paid in full" }));
  await user.click(screen.getByRole("button", { name: /Save & Receipt/ }));
  await screen.findByRole("dialog", { name: "Cash sale receipt" });
  expect(lastSpec().title).toBe("CASH SALE RECEIPT");
  expect(lastSpec().reference).toBe(cashSale.reference_no);

  // Close receipt and save another via Save & New
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("combobox", { name: "Customer" }));
  await user.click(await screen.findByRole("option", { name: /Short Client/ }));
  await user.click(screen.getByRole("button", { name: "Single total" }));
  await user.type(screen.getByLabelText(/^Sale total/), "5");
  await user.click(screen.getByRole("button", { name: "Paid in full" }));
  await user.click(screen.getByRole("button", { name: "Save & New" }));
  const announcement = await screen.findByText("Cash sale recorded.", {
    selector: "strong",
  });
  expect(announcement.closest(".toast")).toHaveTextContent(
    cashSale.reference_no,
  );
});

test("a credit sale via Save & New announces without a Print receipt action", async () => {
  server.use(
    http.post(`${accounts}/4/sales`, () =>
      HttpResponse.json({ sale: openSale, payment: null }, { status: 201 }),
    ),
  );
  const { user } = await open("/org/21/customer_accounts/4");
  await user.click(screen.getByRole("link", { name: "Record sale" }));
  await screen.findByRole("heading", { name: "New sale" });
  await user.click(screen.getByRole("button", { name: "Single total" }));
  await user.type(screen.getByLabelText(/^Sale total/), "5");
  await user.click(screen.getByRole("button", { name: "Save & New" }));
  expect(
    await screen.findByText("Sale recorded.", { selector: "strong" }),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Print receipt" })).toBeNull();
});

test("a payment from the customers list shows a toast whose Print receipt opens the payment receipt", async () => {
  server.use(
    http.post(`${accounts}/4/payments`, () =>
      HttpResponse.json(
        { ...cashSalePayment, id: 60, reference_no: "R-000060" },
        { status: 201 },
      ),
    ),
  );
  const { user } = await open("/org/21/customer_accounts");
  await user.click(
    screen.getByRole("button", { name: "Actions for Short Client" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Amount received/), "3");
  await user.click(
    within(dialog).getByRole("button", { name: "Save payment" }),
  );
  const announcement = await screen.findByText("Payment recorded.", {
    selector: "strong",
  });
  expect(announcement.closest(".toast")).toHaveTextContent("R-000060");
  await user.click(screen.getByRole("button", { name: "Print receipt" }));
  await screen.findByRole("dialog", { name: "Payment receipt" });
  expect(lastSpec().title).toBe("PAYMENT RECEIPT");
  expect(lastSpec().reference).toBe("R-000060");
  await waitFor(() => expect(pdf.render).toHaveBeenCalledOnce());
});
