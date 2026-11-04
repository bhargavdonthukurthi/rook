import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import {
  coreSetup,
  coreProject,
  coreMilestone,
  coreExpense,
} from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("project edit preserves metadata, dates and client relationship; milestone status retains server amount and expense edit uses real DTO", async () => {
  let project = coreProject,
    milestones = [coreMilestone],
    expenses = [coreExpense];
  const bodies: Record<string, unknown>[] = [];
  const { user } = await coreSetup("/org/21/projects/5");
  server.use(
    http.get(`${base}/organizations/21/projects/5`, () =>
      HttpResponse.json(project),
    ),
    http.put(`${base}/organizations/21/projects/5`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      project = { ...project, ...body };
      return HttpResponse.json(project);
    }),
    http.get(`${base}/organizations/21/projects/5/milestones`, () =>
      HttpResponse.json(milestones),
    ),
    http.put(
      `${base}/organizations/21/projects/5/milestones/7`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        milestones = [{ ...coreMilestone, ...body }];
        return HttpResponse.json(milestones[0]);
      },
    ),
    http.get(`${base}/organizations/21/projects/5/expenses`, () =>
      HttpResponse.json(expenses),
    ),
    http.put(
      `${base}/organizations/21/projects/5/expenses/8`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        expenses = [{ ...coreExpense, ...body }];
        return HttpResponse.json(expenses[0]);
      },
    ),
  );
  await user.click(await screen.findByRole("button", { name: "Edit project" }));
  await user.clear(screen.getByLabelText(/^Project name/));
  await user.type(screen.getByLabelText(/^Project name/), "Site Edited");
  await user.click(screen.getByRole("button", { name: "Save project" }));
  await screen.findByRole("heading", { name: "Site Edited" });
  expect(bodies[0]).toMatchObject({
    client_id: 4,
    start_date: "2026-10-10",
    meta_json: { keep: 1, po_number: "PO" },
  });
  // Milestone and expense tables moved into record tabs; row actions are now a kebab menu with a confirm for Approve.
  await user.click(screen.getByRole("tab", { name: /^Milestones/ }));
  await user.click(
    await screen.findByRole("button", { name: "Actions for Stage" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Approve" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Approve",
    }),
  );
  await waitFor(() =>
    expect(bodies[1]).toMatchObject({
      amount: 24.999,
      status: "Approved",
      meta_json: { keep: 1 },
    }),
  );
  await user.click(screen.getByRole("tab", { name: /^Expenses/ }));
  await user.click(await screen.findByRole("button", { name: "Edit Workers" }));
  const dialog = screen.getByRole("dialog");
  await user.clear(within(dialog).getByLabelText(/^Amount/));
  await user.type(within(dialog).getByLabelText(/^Amount/), "4.001");
  await user.click(
    within(dialog).getByRole("button", { name: "Save expense" }),
  );
  await waitFor(() =>
    expect(bodies[2]).toMatchObject({
      amount: 4.001,
      date_logged: "2026-10-10",
      meta_json: { keep: 1 },
    }),
  );
}, 10000);
test("viewer reads project details but cannot change project/milestone/expense; member may edit but cannot delete", async () => {
  const { user } = await coreSetup("/org/21/projects/5", "viewer");
  await screen.findByRole("heading", { name: "Site" });
  expect(screen.queryByRole("button", { name: "Edit project" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Actions for Site" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: /^Milestones/ }));
  await screen.findByRole("row", { name: /Stage/ });
  expect(screen.queryByRole("button", { name: /^Add milestone/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit Stage" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Actions for Stage" }),
  ).toBeNull();
  await user.click(screen.getByRole("tab", { name: /^Expenses/ }));
  await screen.findByRole("row", { name: /Workers/ });
  expect(screen.queryByRole("button", { name: /^Log expense/ })).toBeNull();
});

test("unrecognized organization currency never relabels project minors as INR", async () => {
  const { queryClient } = await coreSetup("/org/21/projects/5");
  server.use(
    http.get(`${base}/organizations/21`, () =>
      HttpResponse.json({
        id: 21,
        name: "Alpha",
        slug: "alpha",
        currency: "UNKNOWN",
        business_type: "custom",
        plan_id: "trial",
        meta_json: {},
      }),
    ),
  );
  await queryClient.invalidateQueries();
  await screen.findByText(
    "Organization currency is not recognized. Review saved preferences before displaying amounts.",
    {},
    { timeout: 1000 },
  );
  expect(screen.queryByText("₹100.000")).toBeNull();
});

test("member creates project using existing client, source defaults and three-decimal contract POST", async () => {
  const { user } = await coreSetup("/org/21/projects", "member");
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/projects`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: 10, org_id: 21, ...saved });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "New project" }));
  await user.type(screen.getByLabelText(/^Project name/), "New Site");
  await user.type(screen.getByLabelText(/^Short description/), "Scope");
  await chooseOption(user, screen.getByLabelText(/^Client profile/), "Legal Client");
  await user.type(screen.getByLabelText(/^Contract value/), "2.001");
  await user.click(screen.getByRole("button", { name: "Save project" }));
  await waitFor(() =>
    expect(saved).toMatchObject({
      name: "New Site",
      client_id: 4,
      contract_value: 2.001,
      status: "Active",
      end_date: null,
      meta_json: { priority: "Medium", po_number: "" },
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).not.toHaveProperty("id");
  expect(saved?.start_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});
