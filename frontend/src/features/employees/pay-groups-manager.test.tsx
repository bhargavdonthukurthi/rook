import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, shownOption } from "../../test/select";

const row = {
  id: 7,
  org_id: 21,
  name: "Ada Worker",
  email: "ada@example.test",
  first_name: "Ada",
  last_name: "Worker",
  joining_date: "2026-01-01",
  status: "Active",
  pii_masked: true,
  salary: null,
  national_id: "••1234",
  passport_number: "••4321",
  date_of_birth: null,
  meta_json: { keep: { deep: 1 } },
  department: "Engineering",
  employee_code: "EMP-7",
  manager_id: null,
};

let groups: Record<string, unknown>[];
function handlers() {
  groups = [];
  server.use(
    http.get(`${base}/organizations/:org/employees`, () =>
      HttpResponse.json([row]),
    ),
    http.get(`${base}/organizations/:org/employees/:id`, () =>
      HttpResponse.json(row),
    ),
    http.get(`${base}/organizations/:org/employees/:id/assignments`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/documents`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/attachments`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/employees/:id/compensations`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/pay-groups`, () =>
      HttpResponse.json(groups),
    ),
    http.get(
      `${base}/organizations/:org/employees/:id/financial-summary`,
      () =>
        HttpResponse.json({
          total_advances_minor: 0,
          total_loans_minor: 0,
          total_reimbursements_minor: 0,
          net_balance_minor: 0,
          currency: "KWD",
        }),
    ),
    http.get(`${base}/organizations/:org/employees/:id/ledger`, () =>
      HttpResponse.json([]),
    ),
    ...["advances", "loans", "reimbursements"].map((kind) =>
      http.get(`${base}/organizations/:org/${kind}`, () =>
        HttpResponse.json([]),
      ),
    ),
  );
}
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function openManager() {
  const app = await coreSetup("/org/21/employees/7", "owner", ["employees"]);
  await app.user.click(
    await screen.findByRole("tab", { name: "Compensation & Pay" }),
  );
  await app.user.click(
    (await screen.findAllByRole("button", { name: "Add revision" }))[0]!,
  );
  const dialog = screen.getByRole("dialog");
  await app.user.click(within(dialog).getByText("More options"));
  await app.user.click(
    within(dialog).getByRole("button", { name: "Manage pay groups" }),
  );
  await within(dialog).findByRole("heading", { name: "Manage pay groups" });
  return { ...app, dialog };
}

test("creating a pay group from the compensation dialog offers it and selects it", async () => {
  handlers();
  const writes: Record<string, unknown>[] = [];
  server.use(
    http.post(`${base}/organizations/21/pay-groups`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push(body);
      groups = [{ id: 5, org_id: 21, meta_json: {}, ...body }];
      return HttpResponse.json(groups[0]);
    }),
  );
  const { user, dialog } = await openManager();
  await user.click(
    within(dialog).getByRole("button", { name: "New pay group" }),
  );
  await user.type(
    within(dialog).getByLabelText(/^Pay group name/),
    "Site crew",
  );
  await chooseOption(
    user,
    within(dialog).getByLabelText("Pay frequency"),
    "weekly",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Create pay group" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    name: "Site crew",
    frequency: "WEEKLY",
    standard_hours_per_day: 8,
    standard_hours_per_week: 40,
  });
  await user.click(
    within(dialog).getByRole("button", { name: "Back to compensation" }),
  );
  // The new group is auto-selected in the compensation form.
  expect(
    shownOption(within(dialog).getByLabelText("Pay group / schedule")),
  ).toBe("Site crew (WEEKLY)");
});

test("archiving a newly selected pay group preserves history and clears the unsaved selection", async () => {
  handlers();
  groups = [
    {
      id: 5,
      org_id: 21,
      name: "Site crew",
      frequency: "WEEKLY",
      standard_hours_per_day: 9,
      standard_hours_per_week: 45,
      description: "",
      meta_json: {},
    },
  ];
  let deleted = 0;
  server.use(
    http.post(`${base}/organizations/21/payroll-setup-archives/groups/5/archive`, () => {
      deleted++;
      groups = [];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user, dialog } = await openManager();
  await user.click(
    within(dialog).getByRole("button", { name: "Back to compensation" }),
  );
  await chooseOption(
    user,
    within(dialog).getByLabelText("Pay group / schedule"),
    "Site crew (WEEKLY)",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Manage pay groups" }),
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Archive Site crew" }),
  );
  expect(
    within(dialog).getByText(
      /Existing employee history remains available/,
    ),
  ).toBeVisible();
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm archive" }),
  );
  await waitFor(() => expect(deleted).toBe(1));
  await user.click(
    within(dialog).getByRole("button", { name: "Back to compensation" }),
  );
  expect(
    shownOption(within(dialog).getByLabelText("Pay group / schedule")),
  ).toBe("Default / none");
});
