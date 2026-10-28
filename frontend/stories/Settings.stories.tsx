import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, InlineAlert } from "../src/design-system";
import { SettingsSection, SettingsFormActions } from "../src/layouts";
import "../src/design-system/settings.css";

const meta = {
  title: "Layouts/Settings",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
function Example({
  state,
}: {
  state: "editing" | "saving" | "saved" | "failed";
}) {
  const pending = state === "saving";
  const status = {
    editing: "Unsaved changes",
    saving: "Saving…",
    saved: "Saved ✓",
    failed: "Save failed",
  }[state];
  return (
    <div className="settings-page">
      <form
        className="settings-content settings-section-stack"
        onSubmit={(e) => e.preventDefault()}
      >
        <SettingsSection
          title="Document defaults"
          description="Defaults applied to new quotes and invoices."
        >
          <div className="settings-field-grid">
            <label className="form-field">
              <span className="field-label">Quote prefix</span>
              <input className="input" defaultValue="Q-" disabled={pending} />
            </label>
            <label className="form-field">
              <span className="field-label">Invoice prefix</span>
              <input className="input" defaultValue="INV-" disabled={pending} />
            </label>
          </div>
        </SettingsSection>
        {state === "failed" && (
          <InlineAlert tone="error">
            The settings could not be saved. Your edits are still here.
          </InlineAlert>
        )}
        <SettingsFormActions status={status}>
          <Button type="submit" pending={pending} disabled={state === "saved"}>
            Save changes
          </Button>
        </SettingsFormActions>
      </form>
    </div>
  );
}
export const Editing: Story = { render: () => <Example state="editing" /> };
export const Saving: Story = { render: () => <Example state="saving" /> };
export const Saved: Story = { render: () => <Example state="saved" /> };
export const Failed: Story = { render: () => <Example state="failed" /> };
