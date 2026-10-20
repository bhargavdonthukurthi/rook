import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { InvoiceTotalsBox } from "./invoice-totals-box";

describe("InvoiceTotalsBox", () => {
  it("renders standard financial totals and suppresses zero lines", () => {
    render(
      <InvoiceTotalsBox
        breakdown={{
          subtotal: 10000, // $100.00
          discount: 0,
          net: 10000,
          tax: 1500, // $15.00
          shipping: 0,
          adjustment: 0,
          roundOff: 0,
          total: 11500, // $115.00
          retention: 0,
          balance: 11500,
        }}
        currency="USD"
        taxPercent={15}
      />,
    );

    expect(screen.getByText("Subtotal")).toBeInTheDocument();
    expect(screen.getByText("Tax (15%)")).toBeInTheDocument();
    expect(screen.getByText("Grand total")).toBeInTheDocument();

    expect(screen.queryByText(/discount/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/shipping charges/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/retention held/i)).not.toBeInTheDocument();
  });

  it("renders retention held and payable now with distinct visual treatments", () => {
    render(
      <InvoiceTotalsBox
        breakdown={{
          subtotal: 10000,
          discount: 1000, // $10.00
          net: 9000,
          tax: 1350,
          shipping: 500,
          adjustment: 0,
          roundOff: 0,
          total: 10850,
          retention: 1085, // 10%
          balance: 9765,
        }}
        currency="USD"
        discountValue={10}
        discountIsPercent={true}
        taxPercent={15}
        shippingCharges={5}
        retentionPercent={10}
      />,
    );

    expect(screen.getByText(/discount \(10%\)/i)).toBeInTheDocument();
    expect(screen.getByText("Shipping charges")).toBeInTheDocument();
    expect(screen.getByText(/retention held \(10%\)/i)).toBeInTheDocument();
    expect(screen.getByText("Payable now")).toBeInTheDocument();
  });
});
