import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import type { Role } from "../../api/contracts";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";
import {
  billNumbersDefaults,
  billNumbersFormSchema,
  billNumbersPatch,
  creditPolicyDefaults,
  creditPolicyPatch,
  previewNumber,
  PREFIX_CHARACTERS,
  PREFIX_DIFFERENT,
  PREFIX_ENDING,
  PREFIX_LENGTH,
  PREFIX_RESERVED,
  prefixProblem,
} from "./retail-settings-form";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const withAccounts = ["clients", "customer_accounts"];
const retailOrg = {
  ...coreOrg,
  business_type: "retail",
  credit_limit_policy: "block",
  account_sale_prefix: "S-",
  account_receipt_prefix: "R-",
  account_return_prefix: "RT-",
};
const plainOrg = { ...coreOrg, business_type: "retail" };

type Reply = { status: number; body: unknown } | null;
async function open(
  org: Record<string, unknown>,
  role: Role = "owner",
  modules: string[] = withAccounts,
  reply: Reply = null,
) {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      if (reply) return HttpResponse.json(reply.body as JsonBodyType, { status: reply.status });
      return HttpResponse.json({ ...org, ...body });
    }),
  );
  const route = await coreSetup("/org/21/settings/general", role, modules, org);
  await screen.findByRole("heading", { name: "General Preferences" });
  return { ...route, bodies };
}
const credit = () => screen.getByRole("form", { name: "Customer credit" });
const numbers = () => screen.getByRole("form", { name: "Bill numbers" });
const retailKeys = (body: Record<string, unknown>) =>
  Object.keys(body).filter(
    (key) => key.startsWith("credit_") || /^account_(sale|receipt|return)_prefix$/.test(key),
  );

// ------------------------------------------------------------------------------------------------------------- model

test("a prefix is 1 to 10 letters, digits, - or /, ends with a non-digit and is not a reserved one (the server's words)", () => {
  expect(prefixProblem("")).toBe(PREFIX_LENGTH);
  expect(prefixProblem("   ")).toBe(PREFIX_LENGTH);
  expect(prefixProblem("ABCDEFGHIJK")).toBe(PREFIX_LENGTH);
  expect(prefixProblem("S_")).toBe(PREFIX_CHARACTERS);
  expect(prefixProblem("S 1-")).toBe(PREFIX_CHARACTERS);
  expect(prefixProblem("S-1")).toBe(PREFIX_ENDING);
  expect(prefixProblem("rf-")).toBe(PREFIX_RESERVED);
  expect(prefixProblem("OB-")).toBe(PREFIX_RESERVED);
  for (const fine of ["S-", "INV/", "Ab/9-", "x", "0123456789"[0] + "A", "  Pad-  "])
    expect(prefixProblem(fine)).toBeNull();
});

test("the three prefixes must differ, ignoring case", () => {
  const result = billNumbersFormSchema.safeParse({ sale: "A-", receipt: "a-", return: "C-" });
  expect(result.success).toBe(false);
  if (!result.success) {
    expect(result.error.issues.map((issue) => issue.message)).toEqual([PREFIX_DIFFERENT]);
    expect(result.error.issues[0]!.path).toEqual(["receipt"]);
  }
  expect(billNumbersFormSchema.safeParse({ sale: "A-", receipt: "B-", return: "C-" }).success).toBe(true);
});

test("the preview pads the number to six digits like the server", () => {
  expect(previewNumber("S-")).toBe("S-000123");
  expect(previewNumber("  INV/ ")).toBe("INV/000123");
});

test("defaults read the organization, or the S- / R- / RT- an older server implies", () => {
  expect(billNumbersDefaults(plainOrg as never)).toEqual({ sale: "S-", receipt: "R-", return: "RT-" });
  expect(billNumbersDefaults({ ...plainOrg, account_sale_prefix: "INV-" } as never).sale).toBe("INV-");
  expect(creditPolicyDefaults(plainOrg as never)).toEqual({ policy: "off" });
  expect(creditPolicyDefaults(retailOrg as never)).toEqual({ policy: "block" });
});

test("the patches carry only what changed", () => {
  const before = { sale: "S-", receipt: "R-", return: "RT-" };
  expect(billNumbersPatch(before, before)).toEqual({});
  expect(billNumbersPatch(before, { ...before, sale: " INV- " })).toEqual({ account_sale_prefix: "INV-" });
  expect(billNumbersPatch(before, { sale: "A-", receipt: "B-", return: "C-" })).toEqual({
    account_sale_prefix: "A-",
    account_receipt_prefix: "B-",
    account_return_prefix: "C-",
  });
  expect(creditPolicyPatch({ policy: "off" }, { policy: "off" })).toEqual({});
  expect(creditPolicyPatch({ policy: "off" }, { policy: "warn" })).toEqual({ credit_limit_policy: "warn" });
});

// --------------------------------------------------------------------------------------------------------- the page

test("General Preferences carries both sections with their explanations, and Save is off until something changes", async () => {
  await open(retailOrg);
  const creditForm = within(credit());
  expect(creditForm.getByRole("heading", { name: "Customer credit" })).toBeVisible();
  expect(creditForm.getByRole("combobox", { name: "When a sale goes over the limit" })).toHaveValue("Block");
  expect(creditForm.getByText(/is refused\. An owner or admin can allow a single sale anyway/)).toBeVisible();
  expect(creditForm.getByRole("button", { name: "Save customer credit" })).toBeDisabled();

  const numbersForm = within(numbers());
  expect(numbersForm.getByRole("heading", { name: "Bill numbers" })).toBeVisible();
  expect(numbersForm.getByLabelText("Sales bills")).toHaveValue("S-");
  expect(numbersForm.getByLabelText("Payment receipts")).toHaveValue("R-");
  expect(numbersForm.getByLabelText("Returns")).toHaveValue("RT-");
  expect(numbersForm.getByText("Example: S-000123")).toBeVisible();
  expect(numbersForm.getByText("Example: RT-000123")).toBeVisible();
  expect(numbersForm.getByText("Changing a prefix starts a new numbering; old numbers do not change.")).toBeVisible();
  expect(numbersForm.getByRole("button", { name: "Save bill numbers" })).toBeDisabled();
});

test("an organization that never sent the settings shows the policy Off and the S- / R- / RT- prefixes", async () => {
  await open(plainOrg);
  expect(within(credit()).getByRole("combobox", { name: "When a sale goes over the limit" })).toHaveValue("Off");
  expect(within(numbers()).getByLabelText("Sales bills")).toHaveValue("S-");
});

test("the sections are not offered without Customer accounts", async () => {
  await open(retailOrg, "owner", ["clients"]);
  expect(screen.queryByRole("form", { name: "Customer credit" })).toBeNull();
  expect(screen.queryByRole("form", { name: "Bill numbers" })).toBeNull();
});

test.each<Role>(["member", "viewer"])("a %s sees both sections but cannot change them", async (role) => {
  await open(retailOrg, role);
  const creditForm = within(credit());
  const numbersForm = within(numbers());
  expect(creditForm.getByRole("combobox", { name: "When a sale goes over the limit" })).toBeDisabled();
  expect(numbersForm.getByLabelText("Sales bills")).toBeDisabled();
  expect(creditForm.queryByRole("button", { name: "Save customer credit" })).toBeNull();
  expect(numbersForm.queryByRole("button", { name: "Save bill numbers" })).toBeNull();
  expect(creditForm.getByText(/Only organization owners and administrators/)).toBeVisible();
  expect(numbersForm.getByText(/Only organization owners and administrators/)).toBeVisible();
});

test.each<Role>(["owner", "admin"])("an %s changes the policy and only credit_limit_policy is sent", async (role) => {
  const { user, bodies } = await open(retailOrg, role);
  const creditForm = within(credit());
  await chooseOption(user, creditForm.getByRole("combobox", { name: "When a sale goes over the limit" }), "Warn");
  expect(creditForm.getByText(/is recorded, and the person selling is told/)).toBeVisible();
  await user.click(creditForm.getByRole("button", { name: "Save customer credit" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(retailKeys(bodies[0]!)).toEqual(["credit_limit_policy"]);
  expect(bodies[0]).toMatchObject({ credit_limit_policy: "warn", name: "Alpha", meta_json: { unknown: { keep: 1 } } });
  await screen.findByText("Customer credit settings saved.");
});

test("typing a prefix updates the example, and saving sends only the prefixes that changed", async () => {
  const { user, bodies } = await open(retailOrg);
  const form = within(numbers());
  const sale = form.getByLabelText("Sales bills");
  await user.clear(sale);
  await user.type(sale, "INV/");
  expect(form.getByText("Example: INV/000123")).toBeVisible();
  const returns = form.getByLabelText("Returns");
  await user.clear(returns);
  await user.type(returns, "CN-");
  await user.click(form.getByRole("button", { name: "Save bill numbers" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(retailKeys(bodies[0]!).sort()).toEqual(["account_return_prefix", "account_sale_prefix"]);
  expect(bodies[0]).toMatchObject({ account_sale_prefix: "INV/", account_return_prefix: "CN-" });
  await screen.findByText("Bill number settings saved.");
});

test.each([
  ["", PREFIX_LENGTH],
  ["ABCDEFGHIJK", PREFIX_LENGTH],
  ["S_", PREFIX_CHARACTERS],
  ["S-1", PREFIX_ENDING],
  ["RF-", PREFIX_RESERVED],
])("the prefix %j is refused in the form with the server's message and nothing is sent", async (typed, message) => {
  const { user, bodies } = await open(retailOrg);
  const form = within(numbers());
  const sale = form.getByLabelText("Sales bills");
  await user.clear(sale);
  if (typed) await user.type(sale, typed);
  expect(await form.findByText(message)).toBeVisible();
  await user.click(form.getByRole("button", { name: "Save bill numbers" }));
  expect(bodies).toHaveLength(0);
});

test("two equal prefixes are refused", async () => {
  const { user, bodies } = await open(retailOrg);
  const form = within(numbers());
  const receipt = form.getByLabelText("Payment receipts");
  await user.clear(receipt);
  await user.type(receipt, "s-");
  expect(await form.findByText(PREFIX_DIFFERENT)).toBeVisible();
  await user.click(form.getByRole("button", { name: "Save bill numbers" }));
  expect(bodies).toHaveLength(0);
});

test("a server refusal is shown in its own words", async () => {
  const { user } = await open(retailOrg, "owner", withAccounts, {
    status: 422,
    body: { detail: PREFIX_DIFFERENT },
  });
  const form = within(numbers());
  const sale = form.getByLabelText("Sales bills");
  await user.clear(sale);
  await user.type(sale, "INV-");
  await user.click(form.getByRole("button", { name: "Save bill numbers" }));
  expect(await form.findByText(PREFIX_DIFFERENT)).toBeVisible();
});
