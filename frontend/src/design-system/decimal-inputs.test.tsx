import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MoneyInput } from "./money-input";
import { QuantityInput } from "./quantity-input";

function Money({ currency = "INR" }: { currency?: string }) {
  const [value, setValue] = useState<number | null>(null);
  return (
    <>
      <MoneyInput
        aria-label="Amount"
        currency={currency}
        value={value}
        onChange={setValue}
      />
      <span role="note" aria-label="stored">
        {String(value)}
      </span>
    </>
  );
}
function Quantity() {
  const [value, setValue] = useState<number | null>(null);
  return (
    <>
      <QuantityInput aria-label="Quantity" value={value} onChange={setValue} />
      <span role="note" aria-label="stored">
        {String(value)}
      </span>
    </>
  );
}
const stored = () => screen.getByLabelText("stored");

describe("MoneyInput reads commas without guessing", () => {
  it("reads a decimal comma as a decimal, not as a hundredfold amount", async () => {
    render(<Money />);
    const input = screen.getByLabelText("Amount");
    await userEvent.type(input, "12,50");
    expect(stored()).toHaveTextContent("1250");
    await userEvent.tab();
    expect(input).toHaveValue("12.50");
  });
  it("reads three-digit comma groups as thousands, Western and Indian", async () => {
    render(<Money />);
    const input = screen.getByLabelText("Amount");
    await userEvent.type(input, "1,234,567.89");
    expect(stored()).toHaveTextContent("123456789");
    await userEvent.clear(input);
    await userEvent.type(input, "12,34,567");
    expect(stored()).toHaveTextContent("123456700");
  });
  it("reads digits of other scripts", async () => {
    render(<Money />);
    await userEvent.type(screen.getByLabelText("Amount"), "١٢٫٥٠");
    expect(stored()).toHaveTextContent("1250");
  });
  it("says why a keystroke was refused, in a live region, and keeps the text", async () => {
    render(<Money />);
    const input = screen.getByLabelText("Amount");
    await userEvent.type(input, "12.5");
    await userEvent.type(input, "x");
    const hint = screen.getByRole("status");
    expect(hint).toHaveTextContent(
      "Only digits, a comma and a decimal point can be typed here.",
    );
    expect(input).toHaveValue("12.5");
    expect(input).toHaveAccessibleDescription(/Only digits/);
    // The next good keystroke clears it.
    await userEvent.type(input, "0");
    expect(hint).toBeEmptyDOMElement();
    await userEvent.type(input, "9");
    expect(hint).toHaveTextContent("At most 2 decimals can be typed here.");
  });
  it("keeps an ambiguous text on screen with its hint and no value, even after leaving the field", async () => {
    render(<Money currency="KWD" />);
    const input = screen.getByLabelText("Amount");
    await userEvent.type(input, "12,500");
    expect(stored()).toHaveTextContent("null");
    expect(screen.getByRole("status")).toHaveTextContent(
      "12,500 could be 12.5 or 12500. Type 12.5 or 12500 without the comma.",
    );
    await userEvent.tab();
    expect(input).toHaveValue("12,500");
    expect(screen.getByRole("status")).toHaveTextContent(
      /could be 12\.5 or 12500/,
    );
    // Fixing it clears the hint.
    await userEvent.clear(input);
    await userEvent.type(input, "12.5");
    expect(stored()).toHaveTextContent("12500");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});

describe("QuantityInput reads commas without guessing", () => {
  it("reads 1,5 as one and a half, not fifteen", async () => {
    render(<Quantity />);
    await userEvent.type(screen.getByLabelText("Quantity"), "1,5");
    expect(stored()).toHaveTextContent("1500");
  });
  it("asks about 1,500, which could be 1.5 or 1500", async () => {
    render(<Quantity />);
    const input = screen.getByLabelText("Quantity");
    await userEvent.type(input, "1,500");
    expect(stored()).toHaveTextContent("null");
    expect(screen.getByRole("status")).toHaveTextContent(
      "1,500 could be 1.5 or 1500. Type 1.5 or 1500 without the comma.",
    );
    await userEvent.tab();
    expect(input).toHaveValue("1,500");
  });
  it("reads comma groups as thousands and says why a fourth decimal is refused", async () => {
    render(<Quantity />);
    const input = screen.getByLabelText("Quantity");
    await userEvent.type(input, "1,500,000");
    expect(stored()).toHaveTextContent("1500000000");
    await userEvent.clear(input);
    await userEvent.type(input, "2.5555");
    expect(input).toHaveValue("2.555");
    expect(screen.getByRole("status")).toHaveTextContent(
      "At most 3 decimals can be typed here.",
    );
  });
});
