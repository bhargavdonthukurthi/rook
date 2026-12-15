import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreProject, coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("ProjectFinancials separates linked and unlinked labour, orders totals last, collapses empty sections, and removes Server report wording", async () => {
  server.use(
    http.get(`${base}/organizations/21/projects/5`, () =>
      HttpResponse.json({ ...coreProject, currency: "AED" }),
    ),
    http.get(`${base}/organizations/21/projects/5/contracts`, () =>
      HttpResponse.json([
        {
          id: 30,
          org_id: 21,
          project_id: 5,
          client_id: 4,
          contract_number: "CON-30",
          title: "Subcontract Fixed",
          contract_type: "CLIENT",
          billing_model: "LUMP_SUM",
          original_value_minor: 5000000,
          revised_value_minor: 5000000,
          currency: "AED",
          status: "ACTIVE",
        },
      ]),
    ),
    http.get(`${base}/organizations/21/projects/5/profitability`, () =>
      HttpResponse.json({
        project_id: 5,
        currency: "AED",
        pricing_mode: "LUMP_SUM",
        has_budget: false,
        budget_cost_minor: null,
        forecast_available: false,
        forecast_unavailable_reason:
          "Add a project budget to calculate forecast profit.",
        cost_visible: true,
        revenue_minor: 1800000,
        gross_invoiced_minor: 2000000,
        credit_notes_minor: 200000,
        cost_minor: 1300000,
        profit_minor: 500000,
        contract_value_minor: 5000000,
        revised_contract_value_minor: 5000000,
        cash_collected_minor: 1000000,
        outstanding_receivable_minor: 800000,
        unpaid_balance_minor: 700000,
        retention_held_minor: 100000,
        unbilled_work_minor: 0,
        subcontractor_commitments_minor: 0,
        forecast_profit_minor: null,
        gross_margin_percent: 27.78,
        cost_breakdown: {
          timesheet_or_payroll_labor_minor: 1000000,
          unlinked_labor_expense_minor: 300000,
          linked_labor_expense_minor: 200000,
          materials_minor: 0,
          equipment_minor: 0,
          total_minor: 1300000,
        },
        labor_hours: {
          regular_hours: 160,
          overtime_hours: 10,
          total_hours: 170,
        },
        invoices_count: 1,
        expenses_count: 1,
        linked_expenses_count: 1,
        timesheets_count: 5,
        reimbursements_count: 0,
      }),
    ),
  );

  await coreSetup("/org/21/projects/5?tab=financials", "owner");

  expect(
    await screen.findByText(/Financial summary in AED/i),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Server report/i)).not.toBeInTheDocument();

  // Forecast profit unavailable when LUMP_SUM / MIXED lacks budget
  expect(screen.getByText("Forecast profit")).toBeInTheDocument();
  expect(screen.getByText("Unavailable")).toBeInTheDocument();
  expect(
    screen.getByText("Add a project budget to calculate forecast profit."),
  ).toBeInTheDocument();

  // Empty sections (unbilled work & commitments both 0) collapsed, zero cost categories omitted
  expect(
    screen.queryByText("Unbilled work & commitments"),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Materials")).not.toBeInTheDocument();
  expect(screen.queryByText("Reimbursements")).not.toBeInTheDocument();

  // Linked vs unlinked labour shown separately, Total job costs last in Cost breakdown
  const costSection = screen.getByLabelText("Cost composition");
  expect(
    within(costSection).getByText("Timesheet & payroll labour"),
  ).toBeInTheDocument();
  expect(
    within(costSection).getByText("Unlinked labour expenses"),
  ).toBeInTheDocument();
  const costTerms = within(costSection).getAllByRole("term");
  expect(costTerms[costTerms.length - 1]).toHaveTextContent("Total job costs");
  expect(
    screen.getByText(/Linked labour expenses \(already covered by timesheets or payroll, excluded from total\):/i),
  ).toBeInTheDocument();

  // Total hours last in Labour hours
  const hourSection = screen.getByLabelText("Labor hours");
  const hourTerms = within(hourSection).getAllByRole("term");
  expect(hourTerms[hourTerms.length - 1]).toHaveTextContent("Total hours");
});

test("ProjectFinancials shows margin to date only for RATE_ONLY and Unavailable for MIXED without budget", async () => {
  server.use(
    http.get(`${base}/organizations/21/projects/5`, () =>
      HttpResponse.json({ ...coreProject, currency: "AED" }),
    ),
    http.get(`${base}/organizations/21/projects/5/contracts`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/21/projects/5/profitability`, () =>
      HttpResponse.json({
        project_id: 5,
        currency: "AED",
        pricing_mode: "RATE_ONLY",
        has_budget: false,
        forecast_available: false,
        cost_visible: true,
        revenue_minor: 1500000,
        cost_minor: 900000,
        profit_minor: 600000,
        gross_margin_percent: 40.0,
        cash_collected_minor: 1500000,
        unpaid_balance_minor: 0,
        retention_held_minor: 0,
        unbilled_work_minor: 0,
        cost_breakdown: {
          timesheet_or_payroll_labor_minor: 900000,
          unlinked_labor_expense_minor: 0,
          linked_labor_expense_minor: 0,
          total_minor: 900000,
        },
        labor_hours: { regular_hours: 0, overtime_hours: 0, total_hours: 0 },
        invoices_count: 1,
        expenses_count: 0,
        timesheets_count: 2,
        reimbursements_count: 0,
      }),
    ),
  );

  await coreSetup("/org/21/projects/5?tab=financials", "owner");

  expect(
    await screen.findByText(/Rate-only scope: showing margin to date/i),
  ).toBeInTheDocument();
  expect(screen.queryByText("Forecast profit")).not.toBeInTheDocument();
  expect(screen.queryByText("Remaining to bill")).not.toBeInTheDocument();
  // Zero hours collapses entire Labour hours section
  expect(screen.queryByText("Labour hours")).not.toBeInTheDocument();
});

test("viewer cannot see costs, margins, or portfolio cost/profit columns", async () => {
  server.use(
    http.get(`${base}/organizations/21/projects/profitability-summary`, () =>
      HttpResponse.json({
        currency: "AED",
        cost_visible: false,
        total_projects: 1,
        active_projects: 1,
        at_risk_projects_count: 0,
        over_budget_projects_count: 0,
        portfolio_contract_value_minor: 1000000,
        portfolio_revised_contract_value_minor: 1000000,
        portfolio_revenue_minor: 500000,
        portfolio_cost_minor: null,
        portfolio_profit_minor: null,
        portfolio_cash_collected_minor: 500000,
        portfolio_margin_percent: null,
        portfolio_burn_rate_percent: null,
        projects: [
          {
            id: 5,
            name: "Hidden Cost Job",
            status: "Active",
            currency: "AED",
            revenue_minor: 500000,
            cost_minor: null,
            profit_minor: null,
            revised_contract_value_minor: 1000000,
            cash_collected_minor: 500000,
            cost_visible: false,
          },
        ],
      }),
    ),
  );

  await coreSetup("/org/21/projects", "viewer");

  expect(
    await screen.findByText(/Portfolio summary in AED/i),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Server portfolio/i)).not.toBeInTheDocument();
  const table = screen.getByRole("table", { name: "Portfolio jobs" });
  expect(
    within(table).queryByRole("columnheader", { name: /Cost/i }),
  ).not.toBeInTheDocument();
  expect(
    within(table).queryByRole("columnheader", { name: /Profit/i }),
  ).not.toBeInTheDocument();
  expect(
    within(table).getByRole("columnheader", { name: /Revenue/i }),
  ).toBeInTheDocument();
});
