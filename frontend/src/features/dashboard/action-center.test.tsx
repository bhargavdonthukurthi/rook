import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Dashboard } from "../../api/dashboard";
import { formatProjectScope } from "../projects/schemas";
import { ModuleSetupPrompts, NeedsAttentionQueue } from "./action-center";

const baseDashboard: Dashboard = {
  stats: {
    employees: 0,
    quotes: 1,
    invoices: 2,
    clients: 1,
    projects: 0,
    payments: 1,
    timesheets: 0,
    payroll_runs: 0,
    milestones: 0,
    contracts: 0,
  },
  total_expenses_minor: 0,
  by_currency: [],
  projects_profitability: [],
  upcoming_retentions: [],
  recent_documents: [],
  invoice_summaries: [],
  needs_attention: {
    overdue_invoices: {
      count: 14,
      by_currency: [{ currency: "AED", total_minor: 16059699 }],
    },
    pending_approval_invoices: { count: 0, by_currency: [] },
    expiring_quotes_7d: {
      count: 2,
      by_currency: [{ currency: "AED", total_minor: 50000 }],
    },
    upcoming_milestones_7d: { count: 3 },
    pending_timesheets: { count: 4 },
  },
  upcoming_7d: [],
  cash_summary: {
    collected_month_by_currency: [],
    overdue_by_currency: [],
    due_soon_7d_by_currency: [],
    due_soon_count: 0,
    expected_receipts_by_currency: [],
  },
  active_projects_summary: [],
  recent_activity_feed: [],
};

describe("Phase 1 & 2 Dashboard Action Center and Scope helpers", () => {
  it("renders attention queue items only for enabled modules", () => {
    render(
      <MemoryRouter>
        <NeedsAttentionQueue
          data={baseDashboard}
          maturedCount={0}
          maturedByCurrency={[]}
          modules={["dashboard", "invoices"]}
          base="/org/21"
          userRole="owner"
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("14 overdue")).toBeVisible();
    expect(screen.getByText(/160,596\.99|1,60,596\.99/)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Review overdue invoices" }),
    ).toHaveAttribute("href", "/org/21/invoices?status=overdue");
    expect(screen.queryByText(/expiring/)).not.toBeInTheDocument();
    expect(screen.queryByText(/milestone/)).not.toBeInTheDocument();
    expect(screen.queryByText(/timesheet/)).not.toBeInTheDocument();
  });

  it("shows setup prompts for enabled empty modules and explains missing dependencies", () => {
    render(
      <MemoryRouter>
        <ModuleSetupPrompts
          data={baseDashboard}
          modules={["dashboard", "projects", "timesheets"]}
          base="/org/21"
          userRole="owner"
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("link", { name: "Create your first project" }),
    ).toHaveAttribute("href", "/org/21/projects?new=1");
    expect(
      screen.getByText(/Turn on Employees in Workspace Settings > Modules/i),
    ).toBeVisible();
  });

  it("formats numeric or empty project scopes clearly", () => {
    expect(formatProjectScope("12")).toBe("Scope not specified");
    expect(formatProjectScope("   ")).toBe("Scope not specified");
    expect(formatProjectScope("Exterior HVAC & MEP works")).toBe(
      "Exterior HVAC & MEP works",
    );
  });
});
