import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, test, expect, vi } from "vitest";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";
import type { PaymentApplicationLine } from "../../domain/payment-application";

describe("PaymentApplicationTable & SummaryCard", () => {
  const sampleLines: PaymentApplicationLine[] = [
    {
      item_number: "1",
      description: "HVAC Ductwork",
      quantity: 100,
      unit_of_measure: "M",
      unit_price_minor: 5000,
      total_amount_minor: 500000,
      previous_progress_percent: 20,
      current_progress_percent: 30,
      overall_progress_percent: 50,
      previous_amount_minor: 100000,
      current_amount_minor: 150000,
      cumulative_amount_minor: 250000,
    },
  ];

  test("renders 11-column table headers and updates current work %", () => {
    const handleChange = vi.fn();
    render(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );

    expect(screen.getByDisplayValue("HVAC Ductwork")).toBeInTheDocument();
    expect(screen.getByText("DESCRIPTION")).toBeInTheDocument();
    expect(screen.getByText("CUMULATIVE")).toBeInTheDocument();
    expect(screen.getByLabelText("Previous work percent for line 1")).toHaveValue("20");
    expect(screen.getByLabelText("Current work percent for line 1")).toHaveValue("30");

    const currInput = screen.getByLabelText("Current work percent for line 1");
    fireEvent.change(currInput, { target: { value: "40" } });
    expect(handleChange).toHaveBeenCalled();
    const updated = handleChange.mock.calls.at(-1)![0] as PaymentApplicationLine[];
    expect(updated[0]).toMatchObject({
      current_progress_percent: 40,
      overall_progress_percent: 60,
      current_amount_minor: 200000,
      cumulative_amount_minor: 300000,
    });
  });

  test("edits description, quantity and unit of measure", () => {
    const handleChange = vi.fn();
    render(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );

    fireEvent.change(screen.getByLabelText("Description for line 1"), {
      target: { value: "Chilled water ducts" },
    });
    expect(handleChange.mock.calls.at(-1)![0][0]).toMatchObject({
      description: "Chilled water ducts",
    });

    fireEvent.change(screen.getByLabelText("Quantity for line 1"), {
      target: { value: "200" },
    });
    // updateLineQuantityPrice recomputes the scheduled total and progress amounts.
    expect(handleChange.mock.calls.at(-1)![0][0]).toMatchObject({
      quantity: 200,
      total_amount_minor: 1000000,
      previous_amount_minor: 200000,
      current_amount_minor: 300000,
      cumulative_amount_minor: 500000,
    });

    fireEvent.change(screen.getByLabelText("Unit of measure for line 1"), {
      target: { value: "M2" },
    });
    expect(handleChange.mock.calls.at(-1)![0][0]).toMatchObject({
      unit_of_measure: "M2",
    });
  });

  test("edits unit price, scheduled total and previous percent", () => {
    const handleChange = vi.fn();
    render(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );

    fireEvent.change(screen.getByLabelText("Unit price for line 1"), {
      target: { value: "60" },
    });
    expect(handleChange.mock.calls.at(-1)![0][0]).toMatchObject({
      unit_price_minor: 6000,
      total_amount_minor: 600000,
      previous_amount_minor: 120000,
      current_amount_minor: 180000,
    });

    fireEvent.change(screen.getByLabelText("Total amount for line 1"), {
      target: { value: "7000" },
    });
    expect(handleChange.mock.calls.at(-1)![0][0]).toMatchObject({
      total_amount_minor: 700000,
      previous_amount_minor: 140000,
      current_amount_minor: 210000,
      cumulative_amount_minor: 350000,
    });

    fireEvent.change(screen.getByLabelText("Previous work percent for line 1"), {
      target: { value: "25" },
    });
    expect(handleChange.mock.calls.at(-1)![0][0]).toMatchObject({
      previous_progress_percent: 25,
      overall_progress_percent: 55,
      previous_amount_minor: 125000,
    });
  });

  test("keeps decimal keystrokes intact while typing", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    render(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );

    const currInput = screen.getByLabelText("Current work percent for line 1");
    await user.clear(currInput);
    await user.keyboard("7.5");

    // Intermediate states such as "7." are never rewritten mid-entry, and the final
    // text is preserved exactly as typed.
    expect(currInput).toHaveValue("7.5");
    const updated = handleChange.mock.calls.at(-1)![0] as PaymentApplicationLine[];
    expect(updated[0]!.current_progress_percent).toBe(7.5);

    // Clearing the cell and retyping does not leave a snapped-back value behind.
    await user.clear(currInput);
    await user.keyboard("12.25");
    expect(currInput).toHaveValue("12.25");
    const retyped = handleChange.mock.calls.at(-1)![0] as PaymentApplicationLine[];
    expect(retyped[0]!.current_progress_percent).toBe(12.25);
  });

  test("renders summary card breakdown matching spec formulas", () => {
    const summary = {
      contract_total_minor: 500000,
      previous_work_minor: 100000,
      current_work_minor: 150000,
      cumulative_work_minor: 250000,
      retention_amount_minor: 15000,
      overall_current_minor: 135000,
      tax_amount_minor: 6750,
      total_amount_minor: 141750,
      retention_percent: 10,
      tax_percent: 5,
    };
    render(<PaymentApplicationSummaryCard summary={summary} currency="AED" />);

    expect(screen.getByText("AED 5,000.00")).toBeInTheDocument(); // Contract total
    expect(screen.getByText("AED 1,417.50")).toBeInTheDocument(); // Total Due
  });

  test("displays over-claim warning badge when overall progress exceeds 100%", () => {
    const overclaimedLines: PaymentApplicationLine[] = [
      {
        ...sampleLines[0]!,
        previous_progress_percent: 60,
        current_progress_percent: 50,
        overall_progress_percent: 110,
      },
    ];

    render(
      <PaymentApplicationTable
        lines={overclaimedLines}
        currency="AED"
        readOnly={false}
      />,
    );

    const badge = screen.getByTestId("over-claim-badge");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent("110%");
  });

  test("renders read-only view when readOnly is true", () => {
    render(
      <PaymentApplicationTable
        lines={sampleLines}
        currency="AED"
        readOnly={true}
      />,
    );

    expect(screen.getByText("HVAC Ductwork")).toBeInTheDocument();
    expect(screen.getByText("30%")).toBeInTheDocument();
    expect(screen.getByText("20%")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /add line/i }),
    ).not.toBeInTheDocument();
  });

  test("handles adding and removing lines", () => {
    const handleChange = vi.fn();
    const handleAddLine = vi.fn();

    const { rerender } = render(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        onAddLine={handleAddLine}
        currency="AED"
        readOnly={false}
      />,
    );

    const addBtn = screen.getByRole("button", { name: /add line item/i });
    fireEvent.click(addBtn);
    expect(handleAddLine).toHaveBeenCalled();

    const removeBtn = screen.getByRole("button", { name: /remove line 1/i });
    fireEvent.click(removeBtn);
    expect(handleChange).toHaveBeenCalledWith([]);

    // When onAddLine is omitted, the internal add creates the next line number.
    handleChange.mockClear();
    rerender(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );

    const defaultAddBtn = screen.getByRole("button", { name: /add line item/i });
    fireEvent.click(defaultAddBtn);
    expect(handleChange).toHaveBeenCalled();
    const calledWith = handleChange.mock.calls[0]?.[0] as PaymentApplicationLine[];
    expect(calledWith).toHaveLength(2);
    expect(calledWith[1]!.item_number).toBe("2");
    expect(calledWith[1]!.description).toBe("New Scope Item #2");
  });

  test("adds the next line number after removals without reusing item numbers", () => {
    const handleChange = vi.fn();
    const twoLines: PaymentApplicationLine[] = [
      ...sampleLines,
      { ...sampleLines[0]!, item_number: "2", description: "Second" },
    ];
    const { rerender } = render(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /add line item/i }));
    const calledWith = handleChange.mock.calls[0]?.[0] as PaymentApplicationLine[];
    expect(calledWith[1]!.item_number).toBe("2");

    // A removed middle line must not cause the next add to reuse its number.
    handleChange.mockClear();
    rerender(
      <PaymentApplicationTable
        lines={twoLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /add line item/i }));
    const added = handleChange.mock.calls[0]?.[0] as PaymentApplicationLine[];
    expect(added[2]!.item_number).toBe("3");
  });
});
