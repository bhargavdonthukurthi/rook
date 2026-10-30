import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { FormField, Select } from "../src/design-system";

const meta = {
  title: "Foundation/Searchable select",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const statuses = ["Draft", "Sent", "Paid", "Overdue"];
const customers = Array.from(
  { length: 1000 },
  (_, index) => `Customer ${String(index + 1).padStart(4, "0")}`,
);

function ShortListDemo({
  disabled,
  invalid,
  initial = "",
}: {
  disabled?: boolean;
  invalid?: boolean;
  initial?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div className="field-stack">
      <FormField
        label="Status"
        hint="Open the list, or type to narrow it."
        error={invalid ? "Choose a status." : undefined}
      >
        <Select
          value={value}
          disabled={disabled}
          onChange={(event) => setValue(event.target.value)}
        >
          <option value="">Any status</option>
          {statuses.map((status) => (
            <option key={status} value={status.toLowerCase()}>
              {status}
            </option>
          ))}
        </Select>
      </FormField>
    </div>
  );
}

export const ShortList: Story = { render: () => <ShortListDemo /> };

/** A thousand names: the list shows the first 200 matches; typing narrows it. */
function LongListDemo() {
  const [value, setValue] = useState("");
  return (
    <div className="field-stack">
      <FormField
        label="Customer"
        hint="1,000 customers. Type a number such as 0731 to find one."
      >
        <Select value={value} onChange={(event) => setValue(event.target.value)}>
          <option value="">All customers</option>
          {customers.map((name, index) => (
            <option key={name} value={String(index + 1)}>
              {name}
            </option>
          ))}
        </Select>
      </FormField>
      <p role="status">Selected id: {value || "none"}</p>
    </div>
  );
}

export const ThousandNames: Story = { render: () => <LongListDemo /> };

function GroupedDemo() {
  const [value, setValue] = useState("");
  return (
    <FormField
      label="Expense category"
      hint="Group titles are searchable too: try Travel."
    >
      <Select value={value} onChange={(event) => setValue(event.target.value)}>
        <option value="">Choose a category</option>
        <optgroup label="Travel">
          <option value="fuel">Fuel</option>
          <option value="flights">Flights</option>
          <option value="hotels">Hotels</option>
        </optgroup>
        <optgroup label="Office">
          <option value="stationery">Stationery</option>
          <option value="software">Software</option>
        </optgroup>
      </Select>
    </FormField>
  );
}

export const Grouped: Story = { render: () => <GroupedDemo /> };

export const Selected: Story = {
  render: () => <ShortListDemo initial="paid" />,
};
export const Disabled: Story = {
  render: () => <ShortListDemo disabled initial="paid" />,
};
export const Invalid: Story = { render: () => <ShortListDemo invalid /> };
