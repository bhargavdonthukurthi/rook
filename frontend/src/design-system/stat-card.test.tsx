import { expect, test } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ReceiptText } from "lucide-react";
import { MoneyText, StatCard } from "./index";

test("StatCard keeps the label, currency and aggregation scope with an optional decorative icon", () => {
  const view = render(
    <StatCard
      label="Invoiced KWD"
      scope="Invoice totals"
      value={<MoneyText currency="KWD" minor={12345} locale="en-US" />}
    />,
  );
  const metric = screen.getByRole("region", { name: "Invoiced KWD" });
  expect(metric).toHaveTextContent("KWD 12.345");
  expect(within(metric).getByText("Invoice totals")).toBeVisible();
  view.rerender(
    <StatCard
      label="Invoiced KWD"
      scope="Invoice totals"
      icon={ReceiptText}
      tone="info"
      value={<MoneyText currency="KWD" minor={12345} locale="en-US" />}
    />,
  );
  expect(metric).toHaveTextContent("KWD 12.345");
  expect(within(metric).queryByRole("img")).not.toBeInTheDocument();
  expect(metric.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

test("pending icon metric announces loading and never presents its prior value as current", () => {
  render(
    <StatCard
      label="Retention locked KWD"
      scope="Settled invoices · held retention"
      icon={ReceiptText}
      tone="warning"
      pending
      value="KWD 123.000"
    />,
  );
  const metric = screen.getByRole("region", { name: "Retention locked KWD" });
  expect(within(metric).getByRole("status")).toHaveTextContent(
    "Loading Retention locked KWD",
  );
  expect(within(metric).queryByText("KWD 123.000")).not.toBeInTheDocument();
  expect(
    within(metric).getByText("Settled invoices · held retention"),
  ).toBeVisible();
});
