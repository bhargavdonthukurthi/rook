import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileText, MoreHorizontal } from "lucide-react";
import type { FieldErrors } from "react-hook-form";
import { Link } from "react-router-dom";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  MoneyText,
  StatusBadge,
} from "../src/design-system";
import { DetailGrid } from "../src/design-system/detail-grid";
import { FormErrorSummary } from "../src/design-system/form-error-summary";
import { HighlightsPanel } from "../src/design-system/highlights-panel";
import { Path } from "../src/design-system/path";
import {
  RelatedList,
  type RelatedListState,
} from "../src/design-system/related-list";
import { FormPage, FormSection, RecordPage } from "../src/layouts";

const meta = {
  title: "Layouts/RecordPage",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const steps = [
  { id: "draft", label: "Draft" },
  { id: "pending_approval", label: "Pending approval" },
  { id: "approved", label: "Issued" },
  { id: "partially_paid", label: "Part paid" },
  { id: "paid", label: "Paid" },
];
const tabs = ["Details", "Related", "Activity"];

function InvoiceRecord({
  related = "ready",
  initialStep = "approved",
}: {
  related?: RelatedListState;
  initialStep?: string;
}) {
  const [step, setStep] = useState(initialStep);
  const [tab, setTab] = useState("Details");
  return (
    <RecordPage
      breadcrumbs={
        <>
          <Link to="/invoices">Invoices</Link> &rsaquo; INV-0042
        </>
      }
      highlights={
        <HighlightsPanel
          icon={<FileText />}
          objectLabel="Invoice"
          title="INV-0042"
          status={<StatusBadge domain="invoice" value={step} />}
          actions={
            <>
              <Button>Record payment</Button>
              <Button variant="secondary">Edit</Button>
            </>
          }
          overflow={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="More actions" variant="secondary">
                  <MoreHorizontal aria-hidden="true" />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem>Duplicate</DropdownMenuItem>
                <DropdownMenuItem>Download PDF</DropdownMenuItem>
                <DropdownMenuItem variant="destructive">Void</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          }
          fields={[
            { label: "Client", value: <Link to="/clients/1">Acme Ltd</Link> },
            { label: "Project", value: "Warehouse fit-out" },
            { label: "Issue date", value: "12 Oct 2026" },
            { label: "Due date", value: "11 Nov 2026" },
            {
              label: "Total",
              value: <MoneyText minor={1250000} currency="USD" />,
            },
            {
              label: "Balance",
              value: <MoneyText minor={500000} currency="USD" />,
            },
            { label: "Currency", value: "USD" },
          ]}
        />
      }
      path={
        <Path
          steps={steps}
          currentId={step}
          label="Invoice progress"
          onAdvance={setStep}
        />
      }
      tabs={
        // Placeholder: the shared Tabs component is a separate deliverable.
        <div role="tablist" aria-label="Record sections" className="page-actions">
          {tabs.map((name) => (
            <Button
              key={name}
              role="tab"
              variant={tab === name ? "secondary" : "ghost"}
              aria-selected={tab === name}
              onClick={() => setTab(name)}
            >
              {name}
            </Button>
          ))}
        </div>
      }
    >
      <section className="detail-panel" aria-label="Details">
        <h2>Details</h2>
        <DetailGrid
          items={[
            { label: "Reference", value: "INV-0042", mono: true },
            { label: "Purchase order", value: "PO-8812", mono: true },
            { label: "Payment terms", value: "Net 30 days" },
            { label: "Retention", value: "5%" },
            { label: "Notes", empty: true },
            {
              label: "Bank account",
              kind: "masked",
              mask: "•••• 1234",
              onReveal: () => undefined,
            },
          ]}
        />
      </section>
      <RelatedList
        title="Line items"
        count={2}
        state={related}
        onNew={() => undefined}
        viewAllTo="/invoices/42/lines"
        emptyText="No line items yet."
        onRetry={() => undefined}
        flush
      >
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Description</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Site preparation</td>
              <td>
                <MoneyText minor={750000} currency="USD" />
              </td>
            </tr>
            <tr>
              <td>Fit-out labour</td>
              <td>
                <MoneyText minor={500000} currency="USD" />
              </td>
            </tr>
          </tbody>
        </table>
      </RelatedList>
      <RelatedList
        title="Payments"
        count={0}
        state="empty"
        emptyText="No payments recorded."
        onNew={() => undefined}
      />
    </RecordPage>
  );
}

export const Populated: Story = { render: () => <InvoiceRecord /> };
export const FirstStep: Story = {
  render: () => <InvoiceRecord initialStep="draft" />,
};
export const RelatedLoading: Story = {
  render: () => <InvoiceRecord related="loading" />,
};
export const RelatedError: Story = {
  render: () => <InvoiceRecord related="error" />,
};
export const RelatedEmpty: Story = {
  render: () => <InvoiceRecord related="empty" />,
};

type InvoiceForm = { client: string; lines: { quantity: number }[] };
const invoiceErrors: FieldErrors<InvoiceForm> = {
  client: { type: "required", message: "Select a client" },
  lines: [{ quantity: { type: "min", message: "Must be at least 1" } }],
};

export const FormWithErrorSummary: Story = {
  render: () => (
    <FormPage
      title="New invoice"
      noValidate
      onSubmit={(event) => event.preventDefault()}
      saveActions={<Button type="submit">Save</Button>}
      errorSummary={
        <FormErrorSummary
          errors={invoiceErrors}
          getLabel={(path) =>
            path === "client" ? "Client" : "Line 1 quantity"
          }
          getFieldId={(path) => `field-${path.replaceAll(".", "-")}`}
        />
      }
    >
      <FormSection title="Details">
        <label className="form-field">
          <span className="field-label">Client</span>
          <input id="field-client" className="input" aria-invalid="true" />
        </label>
        <label className="form-field">
          <span className="field-label">Line 1 quantity</span>
          <input id="field-lines-0-quantity" className="input" />
        </label>
      </FormSection>
    </FormPage>
  ),
};
