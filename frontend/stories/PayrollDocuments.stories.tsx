import type { Meta, StoryObj } from "@storybook/react-vite";
import { useForm } from "react-hook-form";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormPage } from "../src/layouts";
import {
  Button,
  RHFField,
  InlineAlert,
  StatusBadge,
  LoadingState,
  EmptyState,
  ErrorState,
} from "../src/design-system";
import { runFormSchema, runDefaults } from "../src/features/payroll/model";
const meta = {
  title: "Workforce/Payroll and documents",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
function ValidatedPeriod() {
  const form = useForm({
    resolver: zodResolver(runFormSchema),
    defaultValues: { ...runDefaults("KWD", "2026-10-17"), title: "" },
  });
  return (
    <FormPage
      noValidate
      title="Payroll period"
      onSubmit={form.handleSubmit(() => undefined)}
      saveActions={<Button type="submit">Save payroll</Button>}
    >
      <RHFField
        control={form.control}
        name="title"
        label="Payroll title"
        required
      />
      <p>
        Submit the blank title to expose the schema error with its accessible
        field association.
      </p>
    </FormPage>
  );
}
export const SchemaValidation: Story = {
  render: () => (
    <RouterProvider
      router={createMemoryRouter([{ path: "*", element: <ValidatedPeriod /> }])}
    />
  ),
};
export const PayoutRecovery: Story = {
  render: () => (
    <InlineAlert tone="warning">
      The payout outcome is uncertain. Review persisted payroll before another
      payout.
    </InlineAlert>
  ),
};
export const ArchivedDownloadFailed: Story = {
  render: () => (
    <InlineAlert>
      Letter 8 archived successfully. Local download failed; retry downloads the
      existing PDF.
    </InlineAlert>
  ),
};
export const HiddenIdentifiers: Story = {
  render: () => (
    <InlineAlert tone="warning">
      ID / passport numbers are hidden and will be left blank. Cancel or
      generate anyway.
    </InlineAlert>
  ),
};
export const Statuses: Story = {
  render: () => (
    <div className="page-actions">
      {["DRAFT", "CALCULATED", "APPROVED", "PAID", "CANCELLED"].map((value) => (
        <StatusBadge key={value} domain="payroll" value={value} />
      ))}
    </div>
  ),
};
export const Loading: Story = {
  render: () => <LoadingState label="Loading payroll" />,
};
export const Empty: Story = {
  render: () => (
    <EmptyState
      title="No payroll runs"
      description="Create a payroll period to begin."
    />
  ),
};
export const Error: Story = { render: () => <ErrorState onRetry={() => {}} /> };

export const CompletedLetterActions: Story = {
  render: () => (
    <RouterProvider
      router={createMemoryRouter([
        {
          path: "*",
          element: (
            <FormPage
              title="Archived letter"
              noValidate
              onSubmit={(event) => event.preventDefault()}
              saveActions={
                <>
                  <Button disabled>Generate and archive PDF</Button>
                  <Button variant="secondary">Start another letter</Button>
                </>
              }
            >
              <p>Letter archived successfully. Local download requested.</p>
            </FormPage>
          ),
        },
      ])}
    />
  ),
};
