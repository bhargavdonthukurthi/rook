import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QuantityInput } from "./quantity-input";

function Harness({ initial = null }: { initial?: number | null }) {
  const [value, setValue] = useState<number | null>(initial);
  return (
    <>
      <QuantityInput
        aria-label="Quantity"
        value={value}
        onChange={setValue}
        unit="kg"
      />
      <output aria-label="stored">{String(value)}</output>
    </>
  );
}

describe("QuantityInput", () => {
  it("edits thousandths and rejects a fourth decimal", async () => {
    render(<Harness />);
    const input = screen.getByLabelText("Quantity");
    await userEvent.type(input, "1.2345");
    expect(input).toHaveValue("1.234");
    expect(screen.getByLabelText("stored")).toHaveTextContent("1234");
  });
  it("shows grouped text at rest and the unit", () => {
    render(<Harness initial={1234500} />);
    expect(screen.getByLabelText("Quantity")).toHaveValue("1,234.5");
    expect(screen.getByText("kg")).toBeInTheDocument();
  });
  it("clears to null", async () => {
    render(<Harness initial={500} />);
    await userEvent.clear(screen.getByLabelText("Quantity"));
    expect(screen.getByLabelText("stored")).toHaveTextContent("null");
  });
});
