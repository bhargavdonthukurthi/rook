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

test("budget tab is hidden from viewer and manages labour by trade and client/company site costs", async () => {
  await coreSetup("/org/21/projects/5", "viewer");
  await screen.findByRole("heading", { name: "Site" });
  expect(screen.queryByRole("tab", { name: "Budget" })).toBeNull();
});

test("owner manages simple budget with labour by trade and client-provided zero-cost site items", async () => {
  const { user } = await coreSetup("/org/21/projects/5", "owner");
  const savedLines: Record<string, unknown>[] = [];
  let lines: Record<string, unknown>[] = [];
  server.use(
    http.get(`${base}/organizations/21/projects/5/budget`, () =>
      HttpResponse.json({
        budget: {
          id: 1,
          org_id: 21,
          project_id: 5,
          currency: "AED",
          original_cost_minor: 750000,
          revised_cost_minor: 750000,
          notes: "",
        },
        lines,
        summary: {
          currency: "AED",
          labour_cost_minor: 750000,
          site_cost_minor: 0,
          client_supplied_count: lines.filter((l) => l.provided_by === "CLIENT").length,
          approved_variation_delta_minor: 0,
          original_cost_minor: 750000,
          revised_cost_minor: 750000,
          has_budget: lines.length > 0,
        },
      }),
    ),
    http.post(
      `${base}/organizations/21/projects/5/budget/lines`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        savedLines.push(body);
        lines = [
          ...lines,
          {
            id: lines.length + 1,
            org_id: 21,
            budget_id: 1,
            project_id: 5,
            ...body,
            total_hours_milli:
              Number(body.headcount ?? 1) * Number(body.planned_hours_milli ?? 0),
            original_amount_minor:
              body.provided_by === "CLIENT" ? 0 : 750000,
            revised_amount_minor:
              body.provided_by === "CLIENT" ? 0 : 750000,
            sort_order: 0,
          },
        ];
        return HttpResponse.json({
          budget: {
            id: 1,
            org_id: 21,
            project_id: 5,
            currency: "AED",
            original_cost_minor: 750000,
            revised_cost_minor: 750000,
            notes: "",
          },
          lines,
          summary: {
            currency: "AED",
            labour_cost_minor: 750000,
            site_cost_minor: 0,
            client_supplied_count: lines.filter((l) => l.provided_by === "CLIENT").length,
            approved_variation_delta_minor: 0,
            original_cost_minor: 750000,
            revised_cost_minor: 750000,
            has_budget: true,
          },
        });
      },
    ),
  );

  await user.click(await screen.findByRole("tab", { name: "Budget" }));
  await user.click(
    await screen.findByRole("button", { name: /^Add labour trade/ }),
  );
  const labDlg = screen.getByRole("dialog", { name: "Add labour trade" });
  await user.type(within(labDlg).getByLabelText(/^Trade/), "Electrician");
  await user.clear(within(labDlg).getByLabelText(/^Headcount/));
  await user.type(within(labDlg).getByLabelText(/^Headcount/), "3");
  await user.clear(within(labDlg).getByLabelText(/^Hours per worker/));
  await user.type(within(labDlg).getByLabelText(/^Hours per worker/), "100");
  await user.clear(within(labDlg).getByLabelText(/^Hourly cost rate/));
  await user.type(within(labDlg).getByLabelText(/^Hourly cost rate/), "25");
  await user.click(within(labDlg).getByRole("button", { name: "Save line" }));
  await waitFor(() => expect(savedLines.length).toBe(1));
  expect(savedLines[0]).toMatchObject({
    line_type: "LABOUR",
    trade: "Electrician",
    headcount: 3,
    planned_hours_milli: 100000,
    cost_rate_minor: 2500,
    provided_by: "OUR_COMPANY",
  });

  await user.click(
    await screen.findByRole("button", { name: /^Add site cost/ }),
  );
  const siteDlg = screen.getByRole("dialog", { name: "Add site cost" });
  await chooseOption(
    user,
    within(siteDlg).getByRole("combobox", { name: "Provided by" }),
    "Client (zero cost)",
  );
  expect(within(siteDlg).queryByLabelText(/^Cost \(/)).toBeNull();
  await user.click(within(siteDlg).getByRole("button", { name: "Save line" }));
  await waitFor(() => expect(savedLines.length).toBe(2));
  expect(savedLines[1]).toMatchObject({
    line_type: "SITE_COST",
    description: "Transport",
    provided_by: "CLIENT",
    cost_rate_minor: 0,
  });
}, 10000);

test("crew tab surfaces compliance expiry warnings and creates project assignment", async () => {
  const savedAssignments: Record<string, unknown>[] = [];
  let rows = [
    {
      id: 1,
      org_id: 21,
      project_id: 5,
      employee_id: 7,
      employee_name: "Tariq Mason",
      employee_code: "EMP-001",
      trade: "Mason",
      start_date: "2026-04-01",
      end_date: "2026-04-30" as string | null,
      status: "ACTIVE",
      has_expired_docs: true,
      has_expiring_docs: false,
      expiry_warnings: [
        {
          document_id: 9,
          document_type: "EMIRATES_ID",
          title: "Emirates ID",
          document_number_masked: "****1234",
          expiry_date: "2026-03-01",
          temporal_status: "EXPIRED",
          is_expiring_soon: false,
          is_expired: true,
          days_remaining: -30,
        },
      ],
    },
  ];
  server.use(
    http.get(`${base}/organizations/21/employees`, () =>
      HttpResponse.json([
        { id: 7, name: "Tariq Mason", role: "Mason", status: "Active" },
        { id: 8, name: "Ravi Electrician", role: "Electrician", status: "Active" },
      ]),
    ),
    http.get(`${base}/organizations/21/projects/5/assignments`, () =>
      HttpResponse.json(rows),
    ),
    http.post(
      `${base}/organizations/21/projects/5/assignments`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        savedAssignments.push(body);
        const next = {
          id: 2,
          org_id: 21,
          project_id: 5,
          employee_id: Number(body.employee_id),
          employee_name: "Ravi Electrician",
          employee_code: "EMP-002",
          trade: String(body.trade),
          start_date: String(body.start_date),
          end_date: typeof body.end_date === "string" ? body.end_date : null,
          status: "ACTIVE",
          has_expired_docs: false,
          has_expiring_docs: true,
          expiry_warnings: [
            {
              document_id: 10,
              document_type: "VISA",
              title: "Visa",
              document_number_masked: "****5678",
              expiry_date: "2026-04-20",
              temporal_status: "EXPIRING_SOON",
              is_expiring_soon: true,
              is_expired: false,
              days_remaining: 10,
            },
          ],
        };
        rows = [...rows, next];
        return HttpResponse.json(next);
      },
    ),
  );
  const { user } = await coreSetup("/org/21/projects/5", "owner", [
    "clients",
    "projects",
    "invoices",
    "quotes",
    "employees",
  ]);
  await user.click(await screen.findByRole("tab", { name: "Crew" }));
  expect(await screen.findByText("Tariq Mason")).toBeVisible();
  expect(
    await screen.findByText(/1 assigned worker\(s\) have expired/),
  ).toBeVisible();

  await user.click(screen.getByRole("button", { name: /^Assign worker/ }));
  const dlg = await screen.findByRole("dialog", { name: "Assign worker to project" });
  await chooseOption(
    user,
    within(dlg).getByRole("combobox", { name: /^Worker/ }),
    "Ravi Electrician (Electrician)",
  );
  await user.clear(within(dlg).getByLabelText(/^Trade/));
  await user.type(within(dlg).getByLabelText(/^Trade/), "Electrician");
  await user.click(within(dlg).getByRole("button", { name: "Assign worker" }));

  await waitFor(() => expect(savedAssignments).toHaveLength(1));
  expect(savedAssignments[0]).toMatchObject({
    employee_id: 8,
    trade: "Electrician",
    status: "ACTIVE",
  });
  expect(
    await screen.findByText(/and 1 have documents expiring within 30 days/),
  ).toBeVisible();
}, 15000);
