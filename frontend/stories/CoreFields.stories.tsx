import { DateText } from "../src/design-system";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useForm } from "react-hook-form";
import {
  RHFSelect,
  RHFCheckbox,
  RHFTextarea,
  RHFBankDetails,
  Button,
} from "../src/design-system";
const meta = {
  title: "Foundation/Core form controls",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
function Fields({
  disabled = false,
  invalid = false,
}: {
  disabled?: boolean;
  invalid?: boolean;
}) {
  const form = useForm({
    defaultValues: {
      status: "Active",
      notes: "First line\nSecond line",
      default: true,
      bank: "Account: 12345",
    },
  });
  return (
    <form onSubmit={form.handleSubmit(() => undefined)}>
      <fieldset className="field-stack" disabled={disabled}>
        <RHFSelect
          control={form.control}
          name="status"
          label="Status"
          options={[
            { value: "Active", label: "Active" },
            { value: "Inactive", label: "Inactive" },
          ]}
        />
        <RHFCheckbox
          control={form.control}
          name="default"
          label="Default tax"
        />
        <RHFTextarea
          control={form.control}
          name="notes"
          label="Address or notes"
        />
        <RHFBankDetails control={form.control} name="bank" />
        {invalid && (
          <Button
            type="button"
            onClick={() =>
              form.setError("notes", { message: "Check the saved address." })
            }
          >
            Show inline error
          </Button>
        )}
      </fieldset>
    </form>
  );
}
export const Editable: Story = { render: () => <Fields /> };
export const Disabled: Story = { render: () => <Fields disabled /> };
export const Validation: Story = { render: () => <Fields invalid /> };

export const DatePresentation: Story = {
  render: () => (
    <div className="field-stack">
      <DateText value="2026-10-10" />
      <DateText value="2026-10-10 00:30:00" kind="timestamp" />
      <DateText value={null} missing="Never used" />
      <DateText value="2026-02-30" />
    </div>
  ),
};
