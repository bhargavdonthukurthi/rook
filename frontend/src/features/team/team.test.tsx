import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, optionLabels } from "../../test/select";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const person = (user_id: number, name: string, role: Role) => ({
  user_id,
  display_name: name,
  username: name.toLowerCase().replace(/\s/g, ""),
  email: `${user_id}@example.test`,
  role,
  joined_at: "2026-01-01T00:00:00Z",
});
const members = [
  person(7, "A User", "owner"),
  person(8, "Till Person", "cashier"),
  person(9, "Reader", "viewer"),
];
const CASHIER_LINE =
  "Records authorized counter sales, payments and line returns; cannot change catalog prices, record standalone stock movements, or refund; cost prices hidden.";

const RETAIL_MODULES = ["sales", "customer_accounts", "clients", "team"];

async function openTeam(role: Role = "owner", modules: string[] = RETAIL_MODULES) {
  const setup = await coreSetup("/org/21/team", role, modules);
  server.use(
    http.get(`${base}/organizations/21/members`, () => HttpResponse.json(members)),
  );
  await screen.findByText("Till Person");
  return setup;
}

test("the member list shows a cashier with the Cashier badge and the Role filter lists Cashier", async () => {
  const { user } = await openTeam();
  const row = screen.getByRole("row", { name: /Till Person/ });
  expect(within(row).getByText("Cashier")).toBeVisible();
  const labels = await optionLabels(user, screen.getByLabelText("Role"));
  expect(labels).toEqual(["All roles", "Owner", "Admin", "Member", "Cashier", "Viewer"]);
});

test("an owner picks Cashier when adding a member, sees what a cashier can do, and the role is sent", async () => {
  const { user } = await openTeam();
  let posted: Record<string, unknown> | undefined;
  let currentMembers = [...members];
  server.use(
    http.get(`${base}/organizations/21/members`, () => HttpResponse.json(currentMembers)),
    http.post(`${base}/organizations/21/members`, async ({ request }) => {
      posted = (await request.json()) as Record<string, unknown>;
      const created = person(10, "New Cashier", "cashier");
      currentMembers = [...currentMembers, created];
      return HttpResponse.json(created);
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Add member" }));
  const dialog = await screen.findByRole("dialog");
  const roleField = within(dialog).getByLabelText("Access role");
  expect(await optionLabels(user, roleField)).toEqual(["Owner", "Admin", "Member", "Cashier", "Viewer"]);
  // One plain line per role, shown under the picker.
  expect(within(dialog).getByText(/^Creates and edits records/)).toBeVisible();
  await chooseOption(user, roleField, "Cashier");
  expect(within(dialog).getByText(CASHIER_LINE)).toBeVisible();
  await user.type(within(dialog).getByLabelText(/^Full name/), "New Cashier");
  await user.type(within(dialog).getByLabelText(/^Work email/), "10@example.test");
  await user.click(within(dialog).getByRole("button", { name: "Add member" }));
  await waitFor(() => expect(posted).toBeDefined());
  expect(posted).toMatchObject({ role: "cashier", display_name: "New Cashier" });
  expect(await screen.findByText("New Cashier")).toBeVisible();
});

test("an admin can grant Cashier, Member and Viewer but not Admin or Owner", async () => {
  const { user } = await openTeam("admin");
  await user.click(await screen.findByRole("button", { name: "Add member" }));
  const dialog = await screen.findByRole("dialog");
  expect(await optionLabels(user, within(dialog).getByLabelText("Access role"))).toEqual([
    "Member",
    "Cashier",
    "Viewer",
  ]);
});

test("change role offers Cashier with its description and sends it", async () => {
  const { user } = await openTeam();
  let changed: unknown;
  server.use(
    http.put(`${base}/organizations/21/members/9/role`, async ({ request }) => {
      changed = await request.json();
      return HttpResponse.json({ status: "ok", role: "cashier" });
    }),
  );
  const row = screen.getByRole("row", { name: /Reader/ });
  await user.click(within(row).getByRole("button", { name: /^Actions for/ }));
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  const dialog = await screen.findByRole("dialog");
  const roleField = within(dialog).getByLabelText("Organization role");
  expect(within(dialog).getByText(/^Read-only access/)).toBeVisible();
  await chooseOption(user, roleField, "Cashier");
  expect(within(dialog).getByText(CASHIER_LINE)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(changed).toEqual({ role: "cashier" }));
});

test("non-retail workspace hides Cashier on Add member and requires explicit replacement for existing Cashier", async () => {
  const { user } = await openTeam("owner", ["clients", "invoices", "team"]);
  expect(
    await screen.findByText(/counter workflows.*disabled/i),
  ).toBeVisible();

  await user.click(await screen.findByRole("button", { name: "Add member" }));
  const addDialog = await screen.findByRole("dialog");
  expect(
    await optionLabels(user, within(addDialog).getByLabelText("Access role")),
  ).toEqual(["Owner", "Admin", "Member", "Viewer"]);
  await user.click(within(addDialog).getByRole("button", { name: "Cancel" }));

  const row = screen.getByRole("row", { name: /Till Person/ });
  await user.click(within(row).getByRole("button", { name: /^Actions for/ }));
  await user.click(screen.getByRole("menuitem", { name: "Change role" }));
  const roleDialog = await screen.findByRole("dialog");
  expect(within(roleDialog).getByText(/Current role:/i)).toBeVisible();
  expect(within(roleDialog).getByText(/Select a replacement role to continue/i)).toBeVisible();
  await user.click(within(roleDialog).getByRole("button", { name: "Save role" }));
  expect(
    await within(roleDialog).findByText("Choose a valid replacement role before saving."),
  ).toBeVisible();
});
