import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { CurrencyAmount } from "./currency-amount";

describe("CurrencyAmount", () => {
  it("renders a right-aligned tabular container with separate currency prefix and full digits", () => {
    const { container } = render(
      <CurrencyAmount minor={13692000} currency="AED" locale="en-IN" />,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveClass(
      "ml-auto",
      "max-w-[148px]",
      "text-right",
      "leading-tight",
      "tabular-nums",
    );

    const spans = root.querySelectorAll("span");
    expect(spans).toHaveLength(2);
    expect(spans[0]).toHaveClass(
      "mr-1",
      "inline-block",
      "text-xs",
      "text-muted-foreground",
    );
    expect(spans[0]!.textContent).toBe("AED");
    expect(spans[1]).toHaveClass("inline-block", "[overflow-wrap:anywhere]");
    expect(spans[1]!.textContent).toBe("1,36,920.00");
  });

  it("displays 100% of 15+ digit and MAX_SAFE_INTEGER figures without K/M/B compaction or ellipsis", () => {
    render(
      <>
        <CurrencyAmount minor={103948738737795} currency="AED" locale="en-IN" />
        <CurrencyAmount
          minor={Number.MAX_SAFE_INTEGER}
          currency="USD"
          locale="en-US"
          bold
        />
      </>,
    );

    expect(screen.getByText("10,39,48,73,87,377.95")).toBeVisible();
    expect(screen.getByText("90,071,992,547,409.91")).toBeVisible();
    expect(screen.queryByText(/\.\.\.|[KMB]$/)).toBeNull();
  });

  it("keeps negative and explicit sign prefixes attached to the digit span", () => {
    const { container } = render(
      <>
        <CurrencyAmount minor={-1} currency="USD" locale="en-US" />
        <CurrencyAmount minor={5000} currency="INR" locale="en-IN" sign="-" />
      </>,
    );
    const amounts = container.querySelectorAll("div");
    expect(amounts[0]!.querySelectorAll("span")[0]!.textContent).toBe("USD");
    expect(amounts[0]!.querySelectorAll("span")[1]!.textContent).toBe("-0.01");
    expect(amounts[1]!.querySelectorAll("span")[0]!.textContent).toBe("INR");
    expect(amounts[1]!.querySelectorAll("span")[1]!.textContent).toBe("-50.00");
  });
});
