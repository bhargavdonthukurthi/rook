import { render, screen, fireEvent } from "@testing-library/react";
import { describe, test, expect, vi } from "vitest";
import { PaymentApplicationTable } from "./payment-application-table";
import { PaymentApplicationSummaryCard } from "./payment-application-summary-card";

describe("PaymentApplicationTable & SummaryCard", () => {
  const sampleLines = [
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

    expect(screen.getByText("HVAC Ductwork")).toBeInTheDocument();
    expect(screen.getByText("20%")).toBeInTheDocument();

    const currInput = screen.getByRole("spinbutton");
    fireEvent.change(currInput, { target: { value: "40" } });
    expect(handleChange).toHaveBeenCalled();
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
    const overclaimedLines = [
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
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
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

    const addBtn = screen.getByRole("button", { name: /add line/i });
    fireEvent.click(addBtn);
    expect(handleAddLine).toHaveBeenCalled();

    const removeBtn = screen.getByRole("button", { name: /remove line/i });
    fireEvent.click(removeBtn);
    expect(handleChange).toHaveBeenCalledWith([]);

    // When onAddLine is omitted, internal add line creates a line
    handleChange.mockClear();
    rerender(
      <PaymentApplicationTable
        lines={sampleLines}
        onChange={handleChange}
        currency="AED"
        readOnly={false}
      />,
    );

    const defaultAddBtn = screen.getByRole("button", { name: /add line/i });
    fireEvent.click(defaultAddBtn);
    expect(handleChange).toHaveBeenCalled();
    const calledWith = handleChange.mock.calls[0]?.[0];
    expect(calledWith).toHaveLength(2);
  });
});
