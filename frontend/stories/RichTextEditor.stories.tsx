import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  RichTextEditor,
  type RichTextEditorProps,
  type RichTextVariable,
} from "../src/design-system";

// Rich text for document template blocks and letters. Output is HTML within the PDF engine's contract (p, br, strong, em,
// u, lists, h1-h4, text-align on blocks); the editor itself is loaded on demand. Light/dark is switched with the toolbar.
const meta = {
  title: "Inputs/RichTextEditor",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const VARIABLES: RichTextVariable[] = [
  { key: "doc.reference", label: "Reference number", group: "Document" },
  { key: "doc.issue_date", label: "Issue date", group: "Document" },
  { key: "client.name", label: "Client name", group: "Client" },
  { key: "company.name", label: "Company name", group: "Company" },
  { key: "totals.total", label: "Total", group: "Totals" },
];

const SAMPLE =
  "<h2>Terms</h2><p>Payment is due within <strong>30 days</strong> of the invoice date.</p>" +
  "<ul><li><p>Late payments carry a charge</p><ul><li><p>Reviewed monthly</p></li></ul></li><li><p>Goods remain our property until paid</p></li></ul>" +
  '<p style="text-align:right">Prepared for {{client.name}}, {{doc.reference}}</p>';

function Demo({
  initial = SAMPLE,
  ...props
}: Partial<Omit<RichTextEditorProps, "value" | "onChange">> & { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <div className="field-stack">
      <RichTextEditor
        ariaLabel="Terms"
        variables={VARIABLES}
        {...props}
        value={value}
        onChange={setValue}
      />
      <p role="status" style={{ overflowWrap: "anywhere" }}>
        Stored HTML: {value || "(empty)"}
      </p>
    </div>
  );
}

export const Default: Story = {
  name: "Default (formatted content)",
  render: () => <Demo />,
};
export const Empty: Story = {
  name: "Empty with placeholder",
  render: () => <Demo initial="" placeholder="Write the terms and conditions" />,
};
export const UnknownVariable: Story = {
  name: "Unknown variable warning",
  render: () => (
    <Demo initial="<p>Dear {{client.nam}}, your total is {{totals.total}}.</p>" />
  ),
};
export const LongText: Story = {
  name: "Long text warning",
  render: () => <Demo initial={`<p>${"Lorem ipsum dolor sit amet. ".repeat(560)}</p>`} />,
};
export const NoVariables: Story = {
  name: "No variable picker (letters without merge fields)",
  render: () => <Demo variables={undefined} initial="<p>Plain letter text.</p>" />,
};
export const ReadOnly: Story = {
  name: "Read only",
  render: () => <Demo readOnly />,
};
export const Tall: Story = {
  name: "Taller editing area",
  render: () => <Demo minHeight="20rem" />,
};
