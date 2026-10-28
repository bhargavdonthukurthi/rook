import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useForm } from "react-hook-form";
import { Button, FormField } from "../src/design-system/controls";
import {
  Combobox,
  RHFCombobox,
  type ComboboxOption,
} from "../src/design-system/combobox";
import { FileUpload } from "../src/design-system/file-upload";
import { MoneyInput, RHFMoneyInput } from "../src/design-system/money-input";

const meta = {
  title: "Foundation/Inputs",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const clients: ComboboxOption[] = [
  { value: "acme", label: "Acme Ltd", description: "Dubai, AED" },
  { value: "beta", label: "Beta Corp", description: "London, GBP" },
  { value: "closed", label: "Closed Client", disabled: true },
  { value: "delta", label: "Delta Works", description: "Mumbai, INR" },
];

function ComboboxDemo({
  disabled,
  invalid,
  creatable,
  options = clients,
  initial = null,
}: {
  disabled?: boolean;
  invalid?: boolean;
  creatable?: boolean;
  options?: readonly ComboboxOption[];
  initial?: string | null;
}) {
  const [value, setValue] = useState<string | null>(initial);
  const [created, setCreated] = useState<string | null>(null);
  return (
    <div className="field-stack">
      <FormField
        label="Client"
        hint="Type to search by name or description."
        error={invalid ? "Choose a client." : undefined}
      >
        <Combobox
          placeholder="Search clients"
          options={options}
          value={value}
          onValueChange={setValue}
          onCreate={creatable ? setCreated : undefined}
          disabled={disabled}
          clearable
        />
      </FormField>
      {created && <p role="status">Create requested for: {created}</p>}
    </div>
  );
}
export const ComboboxDefault: Story = { render: () => <ComboboxDemo /> };
export const ComboboxSelected: Story = {
  render: () => <ComboboxDemo initial="beta" />,
};
export const ComboboxCreate: Story = {
  render: () => <ComboboxDemo creatable />,
};
export const ComboboxEmpty: Story = {
  render: () => <ComboboxDemo options={[]} />,
};
export const ComboboxDisabled: Story = {
  render: () => <ComboboxDemo disabled initial="acme" />,
};
export const ComboboxInvalid: Story = {
  render: () => <ComboboxDemo invalid />,
};

function RHFDemo() {
  const form = useForm({
    defaultValues: { client: "", fee: null as number | null },
  });
  return (
    <form
      className="field-stack"
      onSubmit={form.handleSubmit(() => undefined)}
      noValidate
    >
      <RHFCombobox
        control={form.control}
        name="client"
        label="Client"
        options={clients}
        required
      />
      <RHFMoneyInput
        control={form.control}
        name="fee"
        label="Fee"
        currency="AED"
      />
      <Button
        onClick={() => form.setError("client", { message: "Choose a client." })}
      >
        Show inline error
      </Button>
    </form>
  );
}
export const ReactHookForm: Story = { render: () => <RHFDemo /> };

function MoneyDemo({
  currency,
  initial = null,
  invalid,
  disabled,
  allowNegative,
}: {
  currency: string;
  initial?: number | null;
  invalid?: boolean;
  disabled?: boolean;
  allowNegative?: boolean;
}) {
  const [minor, setMinor] = useState<number | null>(initial);
  return (
    <div className="field-stack">
      <FormField
        label={`Amount (${currency})`}
        hint="Stored as minor units."
        error={invalid ? "Enter an amount greater than zero." : undefined}
      >
        <MoneyInput
          currency={currency}
          value={minor}
          onChange={setMinor}
          disabled={disabled}
          allowNegative={allowNegative}
        />
      </FormField>
      <output>Minor units: {minor === null ? "empty" : minor}</output>
    </div>
  );
}
export const MoneyUsd: Story = {
  render: () => <MoneyDemo currency="USD" initial={123450} />,
};
export const MoneyJpyNoFraction: Story = {
  render: () => <MoneyDemo currency="JPY" initial={15005} />,
};
export const MoneyKwdThreeDigits: Story = {
  render: () => <MoneyDemo currency="KWD" initial={2345} />,
};
export const MoneyEmpty: Story = { render: () => <MoneyDemo currency="INR" /> };
export const MoneyNegativeAllowed: Story = {
  render: () => <MoneyDemo currency="USD" initial={-550} allowNegative />,
};
export const MoneyInvalid: Story = {
  render: () => <MoneyDemo currency="USD" initial={0} invalid />,
};
export const MoneyDisabled: Story = {
  render: () => <MoneyDemo currency="EUR" initial={9900} disabled />,
};

function UploadDemo({
  multiple,
  disabled,
  progress,
  error,
  initial = [],
}: {
  multiple?: boolean;
  disabled?: boolean;
  progress?: number;
  error?: string;
  initial?: File[];
}) {
  const [files, setFiles] = useState<File[]>(initial);
  return (
    <FileUpload
      label="Receipt"
      value={files}
      onChange={setFiles}
      accept=".pdf,image/*"
      maxSizeBytes={5 * 1024 * 1024}
      multiple={multiple}
      disabled={disabled}
      progress={progress}
      error={error}
    />
  );
}
const sample = (name: string, bytes: number) => {
  const file = new File(["x"], name, { type: "application/pdf" });
  Object.defineProperty(file, "size", { value: bytes });
  return file;
};
export const UploadEmpty: Story = { render: () => <UploadDemo /> };
export const UploadMultiple: Story = {
  render: () => <UploadDemo multiple />,
};
export const UploadWithFiles: Story = {
  render: () => (
    <UploadDemo
      multiple
      initial={[
        sample("invoice-0042.pdf", 250 * 1024),
        sample("scan.pdf", 5 * 1024 * 1024),
      ]}
    />
  ),
};
export const UploadProgress: Story = {
  render: () => (
    <UploadDemo
      initial={[sample("invoice-0042.pdf", 250 * 1024)]}
      progress={60}
    />
  ),
};
export const UploadServerError: Story = {
  render: () => <UploadDemo error="Upload failed. Try again." />,
};
export const UploadDisabled: Story = {
  render: () => <UploadDemo disabled />,
};
