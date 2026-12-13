import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption, shownOption } from "../../test/select";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { documentFormSchema, formDefaults } from "./schemas";
import { newDocument } from "./model";
import { InvoiceExtras } from "./invoice-extras";
import type { TaxRate } from "../../api/resource-schemas";

const mockTaxes: TaxRate[] = [
  { id: 1, name: "VAT", percent: 15, is_default: true },
  { id: 2, name: "GST", percent: 5, is_default: false },
];

function TestWrapper({
  initialRetention = "0",
  initialTax = "0",
}: {
  initialRetention?: string;
  initialTax?: string;
}) {
  const doc = newDocument({ id: 1, currency: "USD", meta_json: {} }, "invoice");
  const form = useForm({
    resolver: zodResolver(documentFormSchema),
    defaultValues: {
      ...formDefaults(doc),
      issueDate: "2026-10-01",
      dueDate: "2026-10-16", // 15 days
      retentionPercent: initialRetention,
      taxPercent: initialTax,
    },
  });

  return (
    <InvoiceExtras
      form={form}
      locked={false}
      taxes={mockTaxes}
      currencyCode="USD"
      kind="invoice"
    />
  );
}

describe("InvoiceExtras", () => {
  it("applies payment term presets and updates dueDate and paymentTerms", async () => {
    const user = userEvent.setup();
    render(<TestWrapper />);

    // The Net 7/15/30 pills became a "Payment terms preset" select (document-editor redesign).
    const preset = screen.getByRole("combobox", {
      name: "Payment terms preset",
    });
    // The preset is a searchable combobox: its options appear once it is opened.
    await user.click(preset);
    expect(
      await screen.findByRole("option", { name: "Net 30" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "Net 30" }));

    const dueInput = screen.getByLabelText(/due date/i) as HTMLInputElement;
    expect(dueInput.value).toBe("2026-10-31");
  });

  it("adds and removes optional extras (retention, discount, shipping)", () => {
    render(<TestWrapper />);

    expect(
      screen.queryByLabelText(/shipping charges/i),
    ).not.toBeInTheDocument();

    expect(screen.getByLabelText("Tax rate preset")).toBeVisible();
    const disclosure = screen.getByText("More adjustments").closest("details");
    expect(disclosure).not.toBeNull();
    expect((disclosure as HTMLDetailsElement).open).toBe(false);
    fireEvent.click(screen.getByText("More adjustments"));
    expect((disclosure as HTMLDetailsElement).open).toBe(true);

    const addShippingBtn = screen.getByRole("button", {
      name: /^add shipping$/i,
    });
    fireEvent.click(addShippingBtn);

    expect(screen.getByLabelText(/shipping charges/i)).toBeInTheDocument();

    const removeShippingBtn = screen.getByRole("button", {
      name: /remove shipping/i,
    });
    fireEvent.click(removeShippingBtn);

    expect(
      screen.queryByLabelText(/shipping charges/i),
    ).not.toBeInTheDocument();
  });

  it("keeps tax controls visible while optional adjustments start collapsed", () => {
    render(<TestWrapper initialTax="15" />);
    expect(screen.getByLabelText("Tax rate preset")).toBeVisible();
    expect(screen.getByLabelText("Prices include tax (VAT-inclusive rates)")).toBeVisible();
    const disclosure = screen.getByText("More adjustments").closest("details");
    expect(disclosure).not.toBeNull();
    expect((disclosure as HTMLDetailsElement).open).toBe(false);
    fireEvent.click(screen.getByText("More adjustments"));
    expect((disclosure as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByRole("button", { name: /^add discount$/i })).toBeVisible();
  });

  it("applies a tax preset and initializes retention withholding", async () => {
    const user = userEvent.setup();
    render(<TestWrapper />);

    const taxSelect = screen.getByLabelText(/^tax$/i);
    expect(taxSelect).toBeInTheDocument();

    await chooseOption(user, taxSelect, "VAT (15%)");
    expect(shownOption(taxSelect)).toBe("VAT (15%)");

    const addRetentionBtn = screen.getByRole("button", {
      name: /^add retention$/i,
    });
    fireEvent.click(addRetentionBtn);

    const retentionInput = screen.getByLabelText(
      /withheld %/i,
    ) as HTMLInputElement;
    expect(retentionInput.value).toBe("10");
  });
});
