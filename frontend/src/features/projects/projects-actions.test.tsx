import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import {
  coreSetup,
  coreProject,
  coreMilestone,
  coreExpense,
} from "../../test/core-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("project children create and archive with captured tenant, parent, dates and source percentage calculation", async () => {
  let milestones = [coreMilestone],
    expenses = [coreExpense];
  const writes: unknown[] = [];
  const { user } = await coreSetup("/org/21/projects/5?tab=milestones");
  server.use(
    http.get(`${base}/organizations/21/projects/5/milestones`, () =>
      HttpResponse.json(milestones),
    ),
    http.post(
      `${base}/organizations/21/projects/5/milestones`,
      async ({ request }) => {
        const body = (await request.json()) as typeof coreMilestone;
        writes.push(body);
        milestones = [...milestones, { ...body, id: 10, project_id: 5 }];
        return HttpResponse.json(milestones[1]);
      },
    ),
    http.post(`${base}/organizations/21/project-record-archives/milestones/10/archive`, () => {
      milestones = milestones.filter((m) => m.id !== 10);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${base}/organizations/21/projects/5/expenses`, () =>
      HttpResponse.json(expenses),
    ),
    http.post(
      `${base}/organizations/21/projects/5/expenses`,
      async ({ request }) => {
        const body = (await request.json()) as typeof coreExpense;
        writes.push(body);
        expenses = [...expenses, { ...body, id: 11, project_id: 5 }];
        return HttpResponse.json(expenses[1]);
      },
    ),
  );
  await user.click(
    await screen.findByRole("button", { name: /^Add milestone/ }),
  );
  let dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Milestone title/), "Finish");
  await user.type(within(dialog).getByLabelText(/^Billing percentage/), "12.5");
  await user.click(
    within(dialog).getByRole("button", { name: "Save milestone" }),
  );
  await screen.findByText("Finish");
  expect(writes[0]).toMatchObject({
    title: "Finish",
    billing_percentage: 12.5,
    amount: 12.5,
    status: "Pending",
    invoice_id: null,
  });
  const row = screen.getByRole("row", { name: /Finish/ });
  await user.click(
    within(row).getByRole("button", { name: "Actions for Finish" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  await user.click(
    await screen.findByRole("button", { name: "Confirm archive" }),
  );
  await waitFor(() => expect(screen.queryByText("Finish")).toBeNull());
  await user.click(screen.getByRole("tab", { name: /^Expenses/ }));
  await user.click(await screen.findByRole("button", { name: /^Log expense/ }));
  dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Description/), "Cement");
  await user.type(within(dialog).getByLabelText(/^Amount/), "3.001");
  await user.click(
    within(dialog).getByRole("button", { name: "Save expense" }),
  );
  await screen.findByText("Cement");
  expect(writes[1]).toMatchObject({
    type: "Labor",
    description: "Cement",
    amount: 3.001,
  });
  expect(coreProject.meta_json.keep).toBe(1);
});
test("member edits but has no manage-only deletion actions", async () => {
  const { user } = await coreSetup("/org/21/projects/5", "member");
  await screen.findByRole("heading", { name: "Site" });
  expect(screen.getByRole("button", { name: "Edit project" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Actions for Site" })).toBeNull();
  // Pending milestone: a member may edit and approve it (kebab) but there is no Delete item.
  await user.click(screen.getByRole("tab", { name: /^Milestones/ }));
  await user.click(
    await screen.findByRole("button", { name: "Actions for Stage" }),
  );
  expect(screen.getByRole("menuitem", { name: "Approve" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("tab", { name: /^Expenses/ }));
  // Member has the primary Edit but no kebab at all (Delete is the only kebab item and is manage-only).
  expect(
    await screen.findByRole("button", { name: "Edit Workers" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Actions for Workers" }),
  ).toBeNull();
});
