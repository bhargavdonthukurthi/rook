import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "../../test/select";
import { useForm } from "react-hook-form";
import { describe, expect, it } from "vitest";
import { DocumentMetadata } from "./invoice-summary-panel";
import { InvoiceExtras } from "./invoice-extras";
import { newDocument } from "./model";
import { formDefaults, type DocumentForm } from "./schemas";

function Harness({ locked = false }: { locked?: boolean }) {
  const form = useForm<DocumentForm>({
    defaultValues: {
      ...formDefaults(
        newDocument({ id: 1, currency: "USD", meta_json: {} }, "invoice"),
      ),
      issueDate: "2026-10-01",
      dueDate: "2026-10-08",
    },
  });
  return (
    <>
      <DocumentMetadata form={form} locked={locked} kind="invoice" />
      <div role="separator">Line items</div>
      <InvoiceExtras
        form={form}
        locked={locked}
        kind="invoice"
        taxes={[]}
        currencyCode="USD"
        includeDates={false}
      />
      <output aria-label="Terms preview">{form.watch("paymentTerms")}</output>
    </>
  );
}

describe("document metadata and bottom adjustments", () => {
  it("renders each date once above items, with taxes below", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const issue = screen.getByLabelText("Issue date");
    const tax = screen.getByRole("combobox", { name: "Tax rate preset" });
    const table = screen.getByRole("separator");
    expect(
      issue.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      table.compareDocumentPosition(tax) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The Net 7/15/30 pills became a "Payment terms preset" select (document-editor redesign).
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Payment terms preset" }),
      "Net 30",
    );
    expect(screen.getByLabelText("Due date")).toHaveValue("2026-10-31");
    expect(screen.getByLabelText("Terms preview")).toHaveTextContent("30 days");
    fireEvent.click(screen.getByRole("button", { name: "Add retention" }));
    expect(screen.getByLabelText("Withheld %")).toHaveValue(10);
    expect(screen.getByLabelText("Terms preview")).toHaveTextContent(
      /retention/i,
    );
    fireEvent.change(issue, { target: { value: "2026-11-01" } });
    expect(screen.getByLabelText("Due date")).toHaveValue("2026-12-01");
  });
  it("locks financial metadata while retaining issued invoice scheduling edits", async () => {
    const user = userEvent.setup();
    render(<Harness locked />);
    expect(screen.getByLabelText("Invoice number")).toBeDisabled();
    expect(screen.getByLabelText("Currency")).toBeDisabled();
    expect(screen.getByLabelText("Issue date")).toBeDisabled();
    expect(screen.getByLabelText("Due date")).not.toBeDisabled();
    // The preset select stays enabled on a locked (issued) invoice, like the due date itself.
    expect(
      screen.getByRole("combobox", { name: "Payment terms preset" }),
    ).not.toBeDisabled();
    await chooseOption(
      user,
      screen.getByRole("combobox", { name: "Payment terms preset" }),
      "Net 30",
    );
    expect(screen.getByLabelText("Due date")).toHaveValue("2026-10-31");
    expect(
      screen.getByRole("combobox", { name: "Tax rate preset" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Add retention" }),
    ).toBeDisabled();
  });
});
