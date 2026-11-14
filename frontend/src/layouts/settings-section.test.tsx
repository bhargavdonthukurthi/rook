import { expect, test } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { SettingsSection, SettingsFormActions, SettingsCard } from "./settings-section";
import { Button } from "../design-system";

test("settings sections expose a named region, heading and contextual action", () => {
  render(
    <SettingsSection
      title="Document defaults"
      description="Used for new documents."
      actions={<Button>Reset defaults</Button>}
    >
      <label>
        Prefix
        <input defaultValue="INV-" />
      </label>
    </SettingsSection>,
  );
  const section = screen.getByRole("region", { name: "Document defaults" });
  expect(within(section).getByRole("heading", { level: 2 })).toHaveTextContent(
    "Document defaults",
  );
  expect(within(section).getByText("Used for new documents.")).toBeVisible();
  expect(
    within(section).getByRole("button", { name: "Reset defaults" }),
  ).toBeVisible();
  expect(within(section).getByLabelText("Prefix")).toHaveValue("INV-");
});

test("save feedback is announced and the form retains its native submit action", () => {
  const { rerender } = render(
    <form>
      <SettingsFormActions status="Unsaved changes">
        <Button type="submit">Save changes</Button>
      </SettingsFormActions>
    </form>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");
  expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
  expect(screen.getByRole("button", { name: "Save changes" })).toHaveAttribute(
    "type",
    "submit",
  );
  rerender(
    <form>
      <SettingsFormActions status="Saved ✓">
        <Button type="submit" disabled>
          Save changes
        </Button>
      </SettingsFormActions>
    </form>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Saved ✓");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
});

test("renders SettingsCard with title, description, badge, and footer actions", () => {
  render(
    <SettingsCard
      title="Identity & Tax Registration"
      description="Official legal credentials printed on tax invoices."
      badge={<span data-testid="badge">Required</span>}
      footer={<button type="submit">Save changes</button>}
    >
      <label>
        Company name
        <input aria-label="Company name" defaultValue="Nova Tech" />
      </label>
    </SettingsCard>,
  );

  expect(
    screen.getByRole("heading", { level: 2, name: "Identity & Tax Registration" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Official legal credentials printed on tax invoices."),
  ).toBeVisible();
  expect(screen.getByTestId("badge")).toHaveTextContent("Required");
  expect(screen.getByRole("button", { name: "Save changes" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Company name" })).toHaveValue("Nova Tech");
});
