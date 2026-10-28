import { Receipt, Users } from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Button,
  DetailPanel,
  EmptyState,
  ErrorState,
  LoadingState,
  MoneyText,
  StatCard,
  StatusBadge,
  statusRegistry,
} from "../src/design-system";
// Light/dark is switched with the Storybook toolbar (global "theme").
const meta = {
  title: "Foundation/Display",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const EmptyFirstUse: Story = {
  render: () => (
    <EmptyState
      title="No clients yet"
      description="Add your first client to start quoting and invoicing."
      action={<Button>New client</Button>}
    />
  ),
};
export const EmptyFiltered: Story = {
  render: () => (
    <EmptyState
      variant="filtered"
      description="No clients match Status: Inactive and search “acme”."
      onClear={() => {}}
    />
  ),
};
export const ErrorWithDetails: Story = {
  render: () => (
    <ErrorState
      title="Could not load invoices"
      description="Check your connection and try again."
      onRetry={() => {}}
      code="HTTP_503"
      details={
        "Service unavailable: upstream did not respond.\n    at fetchInvoices (api.ts:42:7)"
      }
    />
  ),
};
export const ErrorSimple: Story = {
  render: () => <ErrorState onRetry={() => {}} />,
};
export const Loading: Story = {
  render: () => <LoadingState label="Loading invoices" rows={4} />,
};
export const StatDeltas: Story = {
  render: () => (
    <div className="dashboard-view">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Invoiced"
          scope="This month"
          icon={Receipt}
          tone="info"
          value={<MoneyText minor={1250000} currency="USD" locale="en-US" />}
          delta={{
            value: "+12.4%",
            direction: "up",
            tone: "success",
            label: "vs last month",
          }}
        />
        <StatCard
          label="Overdue"
          scope="All open invoices"
          icon={Receipt}
          tone="danger"
          value={<MoneyText minor={420000} currency="USD" locale="en-US" />}
          delta={{
            value: "+8.1%",
            direction: "up",
            tone: "danger",
            label: "vs last month",
          }}
        />
        <StatCard
          label="Headcount"
          scope="Active employees"
          icon={Users}
          value="24"
          delta={{ value: "0", direction: "flat", label: "vs last month" }}
        />
        <StatCard
          label="Expenses"
          scope="This month"
          value={<MoneyText minor={310000} currency="USD" locale="en-US" />}
          delta={{
            value: "-3.2%",
            direction: "down",
            tone: "success",
            label: "vs last month",
          }}
        />
        <StatCard label="Collected" scope="This month" pending />
      </div>
    </div>
  ),
};
export const CollapsibleDetailPanel: Story = {
  render: () => (
    <div className="grid gap-4">
      <DetailPanel title="Plain panel (unchanged)">
        <p>Existing usages render exactly as before.</p>
      </DetailPanel>
      <DetailPanel
        title="Payments"
        count={3}
        collapsible
        actions={<Button size="sm">Record payment</Button>}
      >
        <p>Open by default.</p>
      </DetailPanel>
      <DetailPanel title="Activity" count={12} collapsible defaultOpen={false}>
        <p>Closed by default.</p>
      </DetailPanel>
    </div>
  ),
};
export const StatusRegistryGallery: Story = {
  render: () => (
    <div className="grid gap-4">
      {Object.entries(statusRegistry).map(([domain, entries]) => (
        <DetailPanel
          key={domain}
          title={domain}
          count={Object.keys(entries).length}
        >
          <div className="flex flex-wrap gap-2">
            {Object.keys(entries).map((value) => (
              <StatusBadge key={value} domain={domain} value={value} />
            ))}
          </div>
        </DetailPanel>
      ))}
      <DetailPanel title="unknown fallback">
        <StatusBadge domain="invoice" value="mystery" />
      </DetailPanel>
    </div>
  ),
};
