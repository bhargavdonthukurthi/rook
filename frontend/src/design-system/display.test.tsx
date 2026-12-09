import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Clock } from "lucide-react";
import {
  DetailPanel,
  EmptyState,
  ErrorState,
  LoadingState,
  StatCard,
  StatusBadge,
  SummaryStrip,
  SummaryTile,
  resolveStatus,
  sanitizeErrorDetails,
  statusLabel,
  statusRegistry,
} from "./index";

describe("EmptyState", () => {
  it("first-use keeps icon, headline, one sentence and one CTA", () => {
    const { container } = render(
      <EmptyState
        title="No clients yet"
        description="Add your first client."
        action={<button type="button">New client</button>}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "No clients yet" }),
    ).toBeVisible();
    expect(screen.getByText("Add your first client.")).toBeVisible();
    expect(screen.getByRole("button", { name: "New client" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Clear filters" }),
    ).not.toBeInTheDocument();
    expect(container.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });
  it("filtered variant defaults the headline, says what is filtered and clears", async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    render(
      <EmptyState
        variant="filtered"
        description="Nothing matches Status: Paid."
        onClear={onClear}
      />,
    );
    expect(screen.getByRole("heading", { name: "No results" })).toBeVisible();
    expect(screen.getByText("Nothing matches Status: Paid.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
  it("legacy filtered prop behaves as the filtered variant without a clear button", () => {
    render(
      <EmptyState
        filtered
        title="No matching employees"
        description="Adjust filters."
      />,
    );
    expect(
      screen.getByRole("heading", { name: "No matching employees" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Clear filters" }),
    ).not.toBeInTheDocument();
  });
});

describe("ErrorState", () => {
  it("retries and keeps technical details collapsed, stripping stack frames", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { container } = render(
      <ErrorState
        onRetry={onRetry}
        code="HTTP_503"
        details={
          "Upstream timed out\n    at run (api.ts:1:2)\n    at go (x.ts:3:4)"
        }
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    expect(
      within(details as HTMLElement).getByText("HTTP_503"),
    ).toBeInTheDocument();
    expect(details).toHaveTextContent("Upstream timed out");
    expect(details).not.toHaveTextContent("api.ts");
  });
  it("renders no details section when none are given", () => {
    const { container } = render(<ErrorState />);
    expect(container.querySelector("details")).toBeNull();
  });
  it("sanitizeErrorDetails removes frames and caps length", () => {
    expect(sanitizeErrorDetails("boom\n   at a (b:1:1)")).toBe("boom");
    expect(sanitizeErrorDetails("x".repeat(2000)).length).toBeLessThanOrEqual(
      601,
    );
  });
});

describe("LoadingState", () => {
  it("exposes a polite status label and hides decorative blocks", () => {
    const { container } = render(
      <LoadingState label="Loading invoices" rows={3} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Loading invoices");
    const blocks = container.querySelectorAll(".loading-state-block");
    expect(blocks).toHaveLength(3);
    blocks.forEach((block) =>
      expect(block).toHaveAttribute("aria-hidden", "true"),
    );
  });
});

describe("StatCard delta", () => {
  it("renders icon, text and accessible direction, never colour alone", () => {
    render(
      <StatCard
        label="Invoiced"
        scope="This month"
        value="10"
        delta={{
          value: "+5%",
          direction: "up",
          tone: "success",
          label: "vs last month",
        }}
      />,
    );
    const metric = screen.getByRole("region", { name: "Invoiced" });
    expect(metric).toHaveTextContent("Increase: +5%");
    expect(metric).toHaveTextContent("vs last month");
    const delta = metric.querySelector(".stat-card-delta") as HTMLElement;
    expect(delta).toHaveClass("stat-card-delta-success");
    expect(delta.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
  it.each([
    ["down", "Decrease"],
    ["flat", "No change"],
  ] as const)(
    "announces %s as %s and defaults to neutral tone",
    (direction, text) => {
      render(
        <StatCard
          label="M"
          scope="s"
          value="1"
          delta={{ value: "0", direction }}
        />,
      );
      const metric = screen.getByRole("region", { name: "M" });
      expect(metric).toHaveTextContent(text);
      expect(metric.querySelector(".stat-card-delta")).toHaveClass(
        "stat-card-delta-neutral",
      );
    },
  );
  it("hides the delta while pending", () => {
    render(
      <StatCard
        label="M"
        scope="s"
        pending
        delta={{ value: "+1%", direction: "up" }}
      />,
    );
    expect(screen.queryByText("+1%")).not.toBeInTheDocument();
  });
});

describe("DetailPanel", () => {
  it("renders the original structure by default", () => {
    const { container } = render(
      <DetailPanel
        title="Details"
        actions={<button type="button">Edit</button>}
      >
        <p>Body</p>
      </DetailPanel>,
    );
    expect(screen.getByRole("heading", { name: "Details" })).toBeVisible();
    expect(container.querySelector(".panel-toggle")).toBeNull();
    expect(container.querySelector(".panel-content")).toBeNull();
    expect(screen.getByText("Body")).toBeVisible();
  });
  it("collapses and expands via aria-expanded and keeps header actions visible", async () => {
    const user = userEvent.setup();
    render(
      <DetailPanel
        title="Payments"
        count={3}
        collapsible
        actions={<button type="button">Record payment</button>}
      >
        <p>Payment rows</p>
      </DetailPanel>,
    );
    const toggle = screen.getByRole("button", { name: "Payments" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Payment rows")).toBeVisible();
    expect(screen.getByText("3")).toBeVisible();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Payment rows")).not.toBeVisible();
    expect(
      screen.getByRole("button", { name: "Record payment" }),
    ).toBeVisible();
    const regionId = toggle.getAttribute("aria-controls");
    expect(regionId).toBeTruthy();
    expect(document.getElementById(regionId as string)).toContainElement(
      screen.getByText("Payment rows"),
    );
    await user.click(toggle);
    expect(screen.getByText("Payment rows")).toBeVisible();
  });
  it("honours defaultOpen=false and labels the region by its title", () => {
    render(
      <DetailPanel title="Activity" collapsible defaultOpen={false}>
        <p>Hidden body</p>
      </DetailPanel>,
    );
    expect(screen.getByRole("button", { name: "Activity" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText("Hidden body")).not.toBeVisible();
  });
});

describe("statusRegistry tone standard (design-standard 3.1)", () => {
  it.each([
    ["quote", "approved", "success"],
    ["invoice", "paid", "success"],
    ["invoice", "approved", "info"],
    ["invoice", "overdue", "danger"],
    ["invoice", "rejected", "danger"],
    ["invoice", "void", "neutral"],
    ["invoice", "pending_approval", "warning"],
    ["payment_application", "draft", "neutral"],
    ["payment_application", "submitted", "warning"],
    ["payment_application", "certified", "success"],
    ["payment_application", "invoiced", "info"],
    ["payment_application", "void", "neutral"],
    ["timesheet", "APPROVED", "success"],
    ["timesheet", "SUBMITTED", "warning"],
    ["payroll", "CALCULATED", "warning"],
    ["payroll", "APPROVED", "success"],
    ["payroll", "PAID", "success"],
    ["payroll", "CANCELLED", "neutral"],
    ["reimbursement", "SUBMITTED", "warning"],
    ["reimbursement", "APPROVED", "success"],
    ["advance", "REQUESTED", "warning"],
    ["advance", "APPROVED", "success"],
    ["advance", "DISBURSED", "success"],
    ["advance", "CANCELLED", "neutral"],
    ["loan", "APPROVED", "success"],
    ["loan", "ACTIVE", "info"],
    ["loan", "DEFAULTED", "danger"],
    ["client", "Active", "success"],
    ["client", "Inactive", "neutral"],
    ["employee", "Active", "success"],
    ["employee", "On leave", "warning"],
    ["employee", "Notice Period", "warning"],
    ["employee", "Terminated", "neutral"],
    ["employee", "Archived", "neutral"],
    ["compensation", "ACTIVE", "success"],
  ] as const)("%s/%s is %s", (domain, value, tone) => {
    expect(resolveStatus(domain, value).tone).toBe(tone);
  });
  it("every entry in every domain has a text label, icon and tone", () => {
    for (const [domain, entries] of Object.entries(statusRegistry)) {
      for (const [value, definition] of Object.entries(entries)) {
        expect(definition.label, `${domain}/${value}`).not.toBe("");
        expect(definition.icon, `${domain}/${value}`).toBeTruthy();
        expect(definition.tone, `${domain}/${value}`).toMatch(
          /^(neutral|success|warning|danger|info)$/,
        );
      }
    }
  });
  it("covers team roles and all ten letter types (nine generator types plus offer) with human labels", () => {
    expect(Object.keys(statusRegistry.team_role ?? {}).sort()).toEqual([
      "admin",
      "cashier",
      "employee",
      "member",
      "owner",
      "viewer",
    ]);
    expect(statusLabel("team_role", "owner")).toBe("Owner");
    expect(Object.keys(statusRegistry.letter_type ?? {})).toHaveLength(10);
    expect(statusLabel("letter_type", "salaryRevision")).toBe(
      "Salary revision",
    );
  });
  it("renders icon plus text and falls back for unknown values", () => {
    const { container } = render(
      <>
        <StatusBadge domain="team_role" value="admin" />
        <StatusBadge domain="letter_type" value="nope" />
      </>,
    );
    expect(screen.getByText("Admin")).toBeVisible();
    expect(screen.getByText("Unknown (nope)")).toBeVisible();
    container.querySelectorAll(".status-badge").forEach((badge) => {
      expect(badge.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    });
  });
});

describe("SummaryStrip", () => {
  it("keeps one labelled region per figure and a loading state while pending", () => {
    render(
      <SummaryStrip label="Totals">
        <SummaryTile label="Hours" icon={Clock} value="8 h" scope="This week" />
        <SummaryTile label="Cost" icon={Clock} pending value="x" scope="Base" />
      </SummaryStrip>,
    );
    expect(screen.getByRole("group", { name: "Totals" })).toBeInTheDocument();
    expect(screen.getByLabelText("Hours")).toHaveTextContent("8 h");
    expect(screen.getByLabelText("Hours")).toHaveTextContent("This week");
    expect(screen.getByLabelText("Cost")).toHaveTextContent("Base");
    expect(within(screen.getByLabelText("Cost")).getByRole("status")).toBeInTheDocument();
  });
});
