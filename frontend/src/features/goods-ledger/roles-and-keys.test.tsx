import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { localCalendarDate } from "../../domain/dates";
import { chooseOption } from "../../test/select";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const GOODS = `${base}/organizations/21/goods-ledger`;
const MODULES = ["clients", "goods_ledger"];

const suitcases = {
  id: 11,
  client_id: 4,
  client_name: "Legal Client",
  direction: "IN",
  description: "Two suitcases",
  quantity_milli: 3000,
  unit: "pcs",
  entry_date: "2026-10-20",
  ticket_ref: "T-100",
  note: "",
  released_milli: 0,
  held_milli: 3000,
  status: "held",
  releases: [],
  created_at: "2026-10-20 10:00:00",
};

type Seen = { key: string | null; body: Record<string, unknown> };
function serve(failFirst = false, delayMs = 0) {
  const receipts: Seen[] = [];
  const releases: Seen[] = [];
  server.use(
    http.get(`${GOODS}/summary`, () =>
      HttpResponse.json({ data: [], total_open_holdings: 0 }),
    ),
    http.get(GOODS, () =>
      HttpResponse.json({ data: [suitcases], total: 1, limit: 50, offset: 0 }),
    ),
    http.post(`${GOODS}/receipts`, async ({ request }) => {
      receipts.push({
        key: request.headers.get("Idempotency-Key"),
        body: (await request.json()) as Record<string, unknown>,
      });
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (failFirst && receipts.length === 1)
        return HttpResponse.json({ detail: "boom" }, { status: 503 });
      return HttpResponse.json(
        { ...suitcases, id: 50 + receipts.length },
        { status: 201 },
      );
    }),
    http.post(`${GOODS}/11/releases`, async ({ request }) => {
      releases.push({
        key: request.headers.get("Idempotency-Key"),
        body: (await request.json()) as Record<string, unknown>,
      });
      if (failFirst && releases.length === 1)
        return HttpResponse.json({ detail: "boom" }, { status: 503 });
      return HttpResponse.json({
        ...suitcases,
        released_milli: 1000,
        held_milli: 2000,
      });
    }),
  );
  return { receipts, releases };
}

async function openGoods(role: Role = "owner") {
  const setup = await coreSetup("/org/21/goods_ledger", role, MODULES);
  await screen.findByText("Two suitcases");
  return setup;
}
type User = Awaited<ReturnType<typeof openGoods>>["user"];

test("a cashier takes goods in and releases them but cannot edit or delete a holding", async () => {
  serve();
  const { user } = await openGoods("cashier");
  expect(screen.getByRole("button", { name: "Take in goods" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Release Two suitcases" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Actions for/ }));
  expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  expect(screen.getByRole("menuitem", { name: "View releases" })).toBeVisible();
});

test("a member edits a holding but cannot delete it", async () => {
  serve();
  const member = await openGoods("member");
  await member.user.click(screen.getByRole("button", { name: /^Actions for/ }));
  expect(screen.getByRole("menuitem", { name: "Edit" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
});

test("a viewer has no Take in goods and no Release", async () => {
  serve();
  await openGoods("viewer");
  expect(screen.queryByRole("button", { name: "Take in goods" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Release Two suitcases" }),
  ).toBeNull();
});

test("a cashier's entry date is locked to today", async () => {
  serve();
  const cashier = await openGoods("cashier");
  await cashier.user.click(
    screen.getByRole("button", { name: "Take in goods" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Take in goods" });
  const date = within(dialog).getByLabelText(/^Date received/);
  expect(date).toBeDisabled();
  expect(date).toHaveValue(localCalendarDate(new Date()));
});

test("an owner's entry date stays editable", async () => {
  serve();
  const owner = await openGoods("owner");
  await owner.user.click(screen.getByRole("button", { name: "Take in goods" }));
  const dialog = await screen.findByRole("dialog", { name: "Take in goods" });
  expect(within(dialog).getByLabelText(/^Date received/)).toBeEnabled();
});

async function fillReceive(user: User, dialog: HTMLElement) {
  await chooseOption(
    user,
    within(dialog).getByLabelText(/^Customer/),
    "Short Client",
  );
  await user.type(within(dialog).getByLabelText(/^Description/), "Cloth");
  await user.type(within(dialog).getByLabelText(/^Quantity/), "2");
}

test("taking goods in: a double click sends one request, a retry reuses the key, the next dialog gets a new key", async () => {
  const seen = serve(true, 100);
  const { user } = await openGoods("owner");
  await user.click(screen.getByRole("button", { name: "Take in goods" }));
  let dialog = await screen.findByRole("dialog", { name: "Take in goods" });
  await fillReceive(user, dialog);
  const save = () =>
    within(dialog).getByRole("button", { name: "Take in goods" });
  await user.dblClick(save());
  await waitFor(() => expect(seen.receipts).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(seen.receipts).toHaveLength(1);
  // The first attempt failed (503): the retry carries the same key and succeeds.
  await waitFor(() => expect(save()).toBeEnabled());
  await user.click(save());
  await waitFor(() => expect(seen.receipts).toHaveLength(2));
  expect(seen.receipts[1]!.key).toBe(seen.receipts[0]!.key);
  expect(seen.receipts[0]!.key).toMatch(/^[0-9a-f-]{36}$/);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: "Take in goods" }));
  dialog = await screen.findByRole("dialog", { name: "Take in goods" });
  await fillReceive(user, dialog);
  await user.click(
    within(dialog).getByRole("button", { name: "Take in goods" }),
  );
  await waitFor(() => expect(seen.receipts).toHaveLength(3));
  expect(seen.receipts[2]!.key).not.toBe(seen.receipts[0]!.key);
});

test("releasing: a retry after a failure reuses the key and a cashier's release is dated today", async () => {
  const seen = serve(true);
  const { user } = await openGoods("cashier");
  await user.click(
    screen.getByRole("button", { name: "Release Two suitcases" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Release goods" });
  await user.type(within(dialog).getByLabelText(/^Quantity to release/), "1");
  const save = () =>
    within(dialog).getByRole("button", { name: "Release goods" });
  await user.click(save());
  await waitFor(() => expect(seen.releases).toHaveLength(1));
  await waitFor(() => expect(save()).toBeEnabled());
  await user.click(save());
  await waitFor(() => expect(seen.releases).toHaveLength(2));
  expect(seen.releases[1]!.key).toBe(seen.releases[0]!.key);
  expect(seen.releases[1]!.body).toMatchObject({
    quantity_milli: 1000,
    entry_date: localCalendarDate(new Date()),
  });
});

test("the server's cashier message is shown as written", async () => {
  serve();
  server.use(
    http.post(`${GOODS}/11/releases`, () =>
      HttpResponse.json(
        { detail: "A cashier can only record entries dated today" },
        { status: 403 },
      ),
    ),
  );
  const { user } = await openGoods("cashier");
  await user.click(
    screen.getByRole("button", { name: "Release Two suitcases" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Release goods" });
  await user.type(within(dialog).getByLabelText(/^Quantity to release/), "1");
  await user.click(
    within(dialog).getByRole("button", { name: "Release goods" }),
  );
  expect(
    await within(dialog).findByText(
      "A cashier can only record entries dated today",
    ),
  ).toBeVisible();
});
