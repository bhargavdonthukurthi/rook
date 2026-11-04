import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  InlineAlert,
  LoadingState,
  ErrorState,
  EmptyState,
  MoneyText,
  StatusBadge,
} from "../src/design-system";
import { Receipts } from "../src/features/timesheets/week-dialog";
const meta = {
  title: "Workforce/Timesheets and finance",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const PartialWeekReceipts: Story = {
  render: () => (
    <Receipts
      receipts={[
        {
          operation: {
            kind: "save",
            label: "2026-10-12 / row 1",
            body: { employee_id: 7, work_date: "2026-10-12", total_hours: 8 },
          },
          ok: true,
          id: 42,
        },
        {
          operation: { kind: "delete", id: 3, label: "2026-10-13 / #3" },
          ok: false,
          error: "Locked entries cannot be modified.",
        },
      ]}
    />
  ),
};
export const CurrencyAndLifecycle: Story = {
  render: () => (
    <div className="field-stack">
      <p>
        <MoneyText currency="JPY" minor={125} /> ·{" "}
        <MoneyText currency="USD" minor={125} /> ·{" "}
        <MoneyText currency="KWD" minor={125} />
      </p>
      {(
        [
          "advance",
          "loan",
          "reimbursement",
          "timesheet",
          "ledger_direction",
          "employee_ledger",
        ] as const
      ).map((domain, i) => (
        <StatusBadge
          key={domain}
          domain={domain}
          value={
            [
              "PARTIALLY_REPAID",
              "PAID_OFF",
              "REJECTED",
              "LOCKED",
              "PAYOUT",
              "LOAN_REPAYMENT",
            ][i]!
          }
        />
      ))}
      <InlineAlert>
        Running balance is unavailable for mixed-currency ledgers. Individual
        amounts retain their original currency.
      </InlineAlert>
    </div>
  ),
};
export const Loading: Story = {
  render: () => <LoadingState label="Loading worker week" />,
};
export const Failed: Story = {
  render: () => (
    <ErrorState
      description="Persisted rows could not reload. Saved entry receipts remain available."
      onRetry={() => {}}
    />
  ),
};
export const Empty: Story = {
  render: () => (
    <EmptyState
      title="No entries this week"
      description="Log a worker week to record hours across projects."
    />
  ),
};
