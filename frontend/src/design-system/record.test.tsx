import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FieldErrors } from "react-hook-form";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { DetailGrid } from "./detail-grid";
import { StatusBadge } from "./display";
import { FormErrorSummary } from "./form-error-summary";
import { HighlightsPanel } from "./highlights-panel";
import { Path } from "./path";
import { RelatedList } from "./related-list";

const fields = Array.from({ length: 9 }, (_, i) => ({
  label: `Field ${i + 1}`,
  value: `Value ${i + 1}`,
}));

test("HighlightsPanel renders the record name as h1, status, 7 fields max, and a dl", () => {
  const { container } = render(
    <HighlightsPanel
      objectLabel="Invoice"
      title="INV-0042"
      status={<StatusBadge domain="invoice" value="approved" />}
      actions={<button>Edit</button>}
      overflow={<button>More</button>}
      fields={[...fields, { label: "Blank", value: "" }]}
    />,
  );
  expect(screen.getByRole("heading", { level: 1, name: "INV-0042" })).toBeVisible();
  expect(screen.getByText("Issued")).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
  expect(screen.getByRole("button", { name: "More" })).toBeVisible();
  const dl = container.querySelector("dl");
  expect(dl).not.toBeNull();
  const terms = dl?.querySelectorAll(":scope > div > dt") ?? [];
  const definitions = dl?.querySelectorAll(":scope > div > dd") ?? [];
  expect(terms).toHaveLength(7);
  expect(definitions).toHaveLength(7);
  expect(screen.queryByText("Field 8")).toBeNull();
});

test("HighlightsPanel narrow-screen toggle exposes aria-expanded and shows extra fields", async () => {
  const user = userEvent.setup();
  const { container } = render(
    <HighlightsPanel title="INV-0042" fields={fields} />,
  );
  const toggle = screen.getByRole("button", { name: "Show more" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveAttribute("aria-controls", container.querySelector("dl")?.id);
  expect(container.querySelectorAll(".highlights-field-extra")).toHaveLength(4);
  expect(screen.getByRole("region", { name: "INV-0042 summary" })).toHaveAttribute(
    "data-expanded",
    "false",
  );
  await user.click(toggle);
  expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(screen.getByRole("region", { name: "INV-0042 summary" })).toHaveAttribute(
    "data-expanded",
    "true",
  );
});

test("HighlightsPanel has no toggle for 3 or fewer fields and shows a non-colour empty marker", () => {
  render(
    <HighlightsPanel
      title="Short"
      fields={[
        { label: "A", value: "1" },
        { label: "B", value: null },
      ]}
    />,
  );
  expect(screen.queryByRole("button", { name: /show/i })).toBeNull();
  expect(screen.getByText("Not set")).toBeInTheDocument();
});

const steps = [
  { id: "draft", label: "Draft" },
  { id: "issued", label: "Issued" },
  { id: "paid", label: "Paid", disabled: true },
];

test("Path marks the current step and conveys state in text, not colour", () => {
  render(<Path steps={steps} currentId="issued" label="Invoice progress" />);
  const list = screen.getByRole("list", { name: "Invoice progress" });
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(items[0]).not.toHaveAttribute("aria-current");
  expect(items[1]).toHaveAttribute("aria-current", "step");
  expect(items[0]).toHaveTextContent("completed");
  expect(items[1]).toHaveTextContent("current step");
  expect(items[2]).toHaveTextContent("upcoming, unavailable");
  expect(items[2]).toHaveAttribute("data-disabled", "true");
  expect(screen.queryByRole("button")).toBeNull();
});

test("Path advance button offers the next step and respects disabled / unknown / last steps", async () => {
  const user = userEvent.setup();
  const onAdvance = vi.fn();
  const { rerender } = render(
    <Path
      steps={[...steps.slice(0, 2), { id: "paid", label: "Paid" }]}
      currentId="issued"
      onAdvance={onAdvance}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Mark Issued as complete" }));
  expect(onAdvance).toHaveBeenCalledWith("paid");

  rerender(<Path steps={steps} currentId="issued" onAdvance={onAdvance} />);
  expect(screen.getByRole("button", { name: "Mark Issued as complete" })).toBeDisabled();

  rerender(<Path steps={steps} currentId="paid" onAdvance={onAdvance} />);
  expect(screen.queryByRole("button")).toBeNull();

  rerender(<Path steps={steps} currentId="void" onAdvance={onAdvance} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.querySelector("[aria-current]")).toBeNull();
});

function renderList(props: Partial<React.ComponentProps<typeof RelatedList>> = {}) {
  return render(
    <MemoryRouter>
      <RelatedList title="Payments" {...props}>
        <p>Row content</p>
      </RelatedList>
    </MemoryRouter>,
  );
}

test("RelatedList ready state shows title, count, New, body and View all", async () => {
  const user = userEvent.setup();
  const onNew = vi.fn();
  renderList({ count: 3, onNew, viewAllTo: "/payments" });
  expect(screen.getByRole("heading", { name: "Payments (3)" })).toBeVisible();
  expect(screen.getByText("Row content")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "New in Payments" }));
  expect(onNew).toHaveBeenCalledOnce();
  expect(screen.getByRole("link", { name: "View all Payments" })).toHaveAttribute(
    "href",
    "/payments",
  );
});

test("RelatedList loading, empty and error slots replace the body", async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn();
  const { rerender } = renderList({ state: "loading", viewAllTo: "/payments" });
  expect(screen.getByRole("status")).toHaveTextContent("Loading Payments");
  expect(screen.queryByText("Row content")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();

  const ui = (props: Partial<React.ComponentProps<typeof RelatedList>>) => (
    <MemoryRouter>
      <RelatedList title="Payments" {...props}>
        <p>Row content</p>
      </RelatedList>
    </MemoryRouter>
  );
  rerender(ui({ state: "empty", emptyText: "No payments recorded." }));
  expect(screen.getByText("No payments recorded.")).toBeVisible();
  expect(screen.queryByText("Row content")).toBeNull();

  rerender(ui({ state: "error", onRetry }));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load this list.");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledOnce();
});

test("DetailGrid is a semantic dl with empty, mono and masked values", async () => {
  const user = userEvent.setup();
  const onReveal = vi.fn();
  const { container, rerender } = render(
    <DetailGrid
      aria-label="Invoice details"
      items={[
        { label: "Reference", value: "INV-1", mono: true },
        { label: "Notes" },
        { label: "Memo", value: "ignored", empty: true },
        { label: "Account", kind: "masked", mask: "XXXX 1234", onReveal },
      ]}
    />,
  );
  const dl = container.querySelector("dl");
  expect(dl).toHaveAttribute("aria-label", "Invoice details");
  expect(dl?.querySelectorAll(":scope > div > dt")).toHaveLength(4);
  expect(dl?.querySelectorAll(":scope > div > dd")).toHaveLength(4);
  expect(screen.getByText("INV-1")).toHaveClass("detail-field-mono");
  expect(screen.getAllByText("Not set")).toHaveLength(2);
  expect(screen.queryByText("ignored")).toBeNull();
  expect(screen.getByText("XXXX 1234")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Reveal Account" }));
  expect(onReveal).toHaveBeenCalledOnce();

  rerender(
    <DetailGrid
      items={[
        {
          label: "Account",
          kind: "masked",
          mask: "XXXX 1234",
          revealedValue: "9876 5432 1234",
          onReveal,
        },
      ]}
    />,
  );
  expect(screen.getByText("9876 5432 1234")).toBeVisible();
  expect(screen.queryByText("XXXX 1234")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

test("FormErrorSummary renders nothing without errors", () => {
  const { container } = render(<FormErrorSummary errors={{}} getLabel={(p) => p} />);
  expect(container).toBeEmptyDOMElement();
});

type NestedForm = { client: string; lines: { quantity: number }[] };
const nestedErrors: FieldErrors<NestedForm> = {
  client: { type: "required", message: "Select a client" },
  lines: [{ quantity: { type: "min", message: "Must be at least 1" } }],
};

test("FormErrorSummary lists flattened errors and links focus the field", async () => {
  const user = userEvent.setup();
  render(
    <>
      <FormErrorSummary
        errors={nestedErrors}
        getLabel={(path) => ({ client: "Client", "lines.0.quantity": "Line 1 quantity" })[path] ?? path}
        getFieldId={(path) => `f-${path}`}
      />
      <input id="f-client" aria-label="Client field" />
      <input id="f-lines.0.quantity" aria-label="Quantity field" />
    </>,
  );
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("There are 2 problems to fix");
  expect(within(alert).getAllByRole("listitem")).toHaveLength(2);
  expect(within(alert).getAllByRole("listitem")[0]).toHaveTextContent("Select a client");
  await user.click(screen.getByRole("link", { name: "Line 1 quantity" }));
  expect(screen.getByLabelText("Quantity field")).toHaveFocus();
  await user.click(screen.getByRole("link", { name: "Client" }));
  expect(screen.getByLabelText("Client field")).toHaveFocus();
});

test("FormErrorSummary falls back to the field name when no id mapping is given", async () => {
  const user = userEvent.setup();
  render(
    <>
      <FormErrorSummary
        errors={{ email: { type: "required", message: "Required" } }}
        getLabel={() => "Email"}
      />
      <input name="email" aria-label="Email input" />
    </>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("There is 1 problem to fix");
  await user.click(screen.getByRole("link", { name: "Email" }));
  expect(screen.getByLabelText("Email input")).toHaveFocus();
});
