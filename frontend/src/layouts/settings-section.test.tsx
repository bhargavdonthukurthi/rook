import { expect, test } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { SettingsSection, SettingsFormActions } from "./settings-section";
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
