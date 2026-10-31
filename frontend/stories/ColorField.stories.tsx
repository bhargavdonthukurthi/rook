import { useEffect, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ColorField, type ColorFieldProps } from "../src/design-system";

// Colour picker for user data (document accent, brand): swatches, native colour control and a hex field that only reports
// valid colours. Light/dark is switched with the toolbar (global "theme").
const meta = {
  title: "Inputs/ColorField",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Demo({
  initial = "#0F766E",
  typed,
  ...props
}: Partial<Omit<ColorFieldProps, "value" | "onChange">> & {
  initial?: string;
  /** Text to type into the hex field on mount, to show the invalid-draft state. */
  typed?: string;
}) {
  const [value, setValue] = useState(initial);
  const hex = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = hex.current;
    if (!typed || !input) return;
    // Same path as typing: the native setter, then the input event React listens to.
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, typed);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, [typed]);
  return (
    <div className="field-stack">
      <ColorField
        label="Accent colour"
        {...props}
        ref={hex}
        value={value}
        onChange={setValue}
      />
      <p role="status">Stored value: {value}</p>
    </div>
  );
}

export const Default: Story = {
  name: "Default (no value yet)",
  render: () => <Demo initial="" hint="Used for titles and table headers." />,
};
export const WithValue: Story = {
  render: () => (
    <Demo initial="#1E3A8A" hint="Used for titles and table headers." />
  ),
};
export const LegacyValue: Story = {
  name: "Legacy value (no hash)",
  render: () => (
    <Demo
      initial="a1b2c3"
      hint="Shown as #A1B2C3; stored as is until the user edits it."
    />
  ),
};
export const InvalidDraft: Story = {
  name: "Invalid draft (stored value unchanged)",
  render: () => <Demo typed="#12zz" />,
};
export const LowContrast: Story = {
  name: "Low contrast",
  render: () => <Demo initial="#FDE047" />,
};
export const Disabled: Story = {
  render: () => <Demo initial="#BE123C" disabled />,
};
export const WithError: Story = {
  render: () => <Demo error="Choose a colour that is readable on white." />,
};
