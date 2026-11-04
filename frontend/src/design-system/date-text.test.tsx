import { test, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import * as display from "./date-text";
test("date-only display validates shared calendar semantics and never shifts by timezone", () => {
  render(<display.DateText value="2026-10-10" locale="en-US" />);
  const text = screen.getByText("Oct 10, 2026");
  expect(text).toHaveAttribute("datetime", "2026-10-10");
});
test("timestamp display retains the instant and uses requested local timezone; honest missing and invalid dates", () => {
  render(
    <>
      <display.DateText
        value="2026-10-10T00:30:00Z"
        kind="timestamp"
        locale="en-US"
        timeZone="America/Los_Angeles"
      />
      <display.DateText value={null} missing="Never used" />
      <display.DateText value="2026-02-30" />
      <display.DateText value="garbage" kind="timestamp" />
    </>,
  );
  expect(screen.getByText(/Oct 9, 2026/)).toHaveAttribute(
    "datetime",
    "2026-10-10T00:30:00Z",
  );
  expect(screen.getByText("Never used")).toBeVisible();
  expect(screen.getAllByText("Invalid date")).toHaveLength(2);
});

test("legacy Flutter ISO calendar fields preserve written date independently of offset; SQL API timestamps are UTC", () => {
  render(
    <>
      <display.DateText
        value="2026-10-10T00:30:00+14:00"
        locale="en-US"
        timeZone="America/Los_Angeles"
      />
      <display.DateText
        value="2026-10-10 00:30:00"
        kind="timestamp"
        locale="en-US"
        timeZone="America/Los_Angeles"
      />
    </>,
  );
  expect(screen.getByText("Oct 10, 2026")).toHaveAttribute(
    "datetime",
    "2026-10-10",
  );
  expect(screen.getByText(/Oct 9, 2026/)).toHaveAttribute(
    "datetime",
    "2026-10-10T00:30:00Z",
  );
});
