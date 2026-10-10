import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useForm } from "react-hook-form";
import { RHFField, RHFSelect } from "../src/design-system";
import { DocumentTableEditor } from "../src/features/documents/table-editor";
import { defaultTable } from "../src/domain/custom-table";
const meta = {
  title: "Documents/Authoring",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
function Grid({
  locked = false,
  merged = false,
}: {
  locked?: boolean;
  merged?: boolean;
}) {
  const [table, setTable] = useState({
    ...defaultTable(),
    rows: merged
      ? [
          ["Write-up", "<<", "<<", "<<", "<<"],
          ["", "Work", "2", "3", ""],
        ]
      : [["", "Work", "2", "3", ""]],
  });
  return (
    <DocumentTableEditor
      table={table}
      onChange={setTable}
      currency="KWD"
      disabled={locked}
    />
  );
}
export const Editable: Story = { render: () => <Grid /> };
export const MergedHeading: Story = { render: () => <Grid merged /> };
export const IssuedLocked: Story = { render: () => <Grid locked /> };
function SelectionFields() {
  const form = useForm({ defaultValues: { client: "", recipient: "" } });
  return (
    <div className="field-stack">
      <RHFSelect
        control={form.control}
        name="client"
        label="Saved client"
        options={[
          { value: "", label: "Manual" },
          { value: "4", label: "Client" },
        ]}
        onValueChange={(id) =>
          form.setValue("recipient", id ? "Client legal name" : "", {
            shouldDirty: true,
          })
        }
      />
      <RHFField
        control={form.control}
        name="recipient"
        label="Recipient"
        onValueChange={() => form.setValue("client", "")}
      />
    </div>
  );
}
export const SelectionFillsRecipient: Story = {
  render: () => <SelectionFields />,
};
