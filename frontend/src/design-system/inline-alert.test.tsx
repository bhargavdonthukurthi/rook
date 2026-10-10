import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { InlineAlert } from "./inline-alert";
test("mutation errors are assertive and success feedback is polite, labelled and actionable", () => {
  const { rerender } = render(
    <InlineAlert
      tone="error"
      title="Unable to save"
      action={<button>Try again</button>}
    >
      Check the form.
    </InlineAlert>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Unable to save");
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  rerender(<InlineAlert tone="success">Member added.</InlineAlert>);
  expect(screen.getByRole("status")).toHaveTextContent("Member added.");
  expect(screen.queryByRole("alert")).toBeNull();
});
