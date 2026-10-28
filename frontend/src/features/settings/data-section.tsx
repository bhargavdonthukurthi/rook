import { SettingsSection } from "../../layouts";
import { ApiError, safeMessage } from "../../api/errors";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, InlineAlert, Input } from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";

export function DataSection() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  // Remembers the failure message so the confirmation dialog can show it (the banner sits behind the modal).
  const lastError = useRef("");
  const action = useResourceAction((error) => {
    lastError.current = safeMessage(error);
  });
  const navigate = useNavigate();
  const [files, setFiles] = useState(false);
  const [offboard, setOffboard] = useState(false);

  async function handleExport() {
    await action.run(
      async () => {
        const blob = await settingsApi.export(store.api, context, files);
        if (!store.isCurrent(context)) return;
        const url = URL.createObjectURL(blob);
        try {
          const link = document.createElement("a");
          link.href = url;
          link.download = `rook-${organization.slug}-export.json`;
          link.click();
        } finally {
          URL.revokeObjectURL(url);
        }
      },
      [],
      "Export ready.",
    );
  }

  async function handleOffboard() {
    lastError.current = "";
    const done = await action.run(
      async () => {
        await settingsApi.offboard(store.api, context, organization.slug);
        try {
          await store.refreshOrgs();
        } catch {
          throw new ApiError(
            0,
            "Organization offboarding completed, but the organization list could not refresh. Reload to continue.",
          );
        }
        void navigate("/organizations");
        // No success toast: the user lands on the organization chooser, which is the confirmation.
      },
      [],
      "",
    );
    // A false result without a recorded error means the workspace changed after the delete went through.
    if (!done && lastError.current) throw new Error(lastError.current);
  }

  return (
    <div className="settings-section-stack">
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      <SettingsSection
        title="Export workspace data"
        description="Download a JSON snapshot of this organization."
      >
        <p className="settings-muted">
          The export bundle includes all database records: clients, projects,
          invoices, line items, retainage details, payments, employees, payroll
          runs, and security audit logs.
        </p>

        <label className="settings-item-row" htmlFor="export-include-files">
          <Input
            id="export-include-files"
            type="checkbox"
            aria-label="Include stored files"
            checked={files}
            onChange={(e) => setFiles(e.target.checked)}
            disabled={action.pending}
            className="settings-checkbox"
          />
          <span className="settings-option-text">
            <span className="font-medium">Include stored files</span>
            <span className="settings-muted">
              Exports document templates, uploaded logos, stamps, and
              letterheads where supported.
            </span>
          </span>
        </label>
        <div className="settings-toolbar">
          <span className="settings-muted">JSON format (UTF-8 encoded)</span>
          <Button pending={action.pending} onClick={() => void handleExport()}>
            <Download aria-hidden="true" />
            Export to JSON
          </Button>
        </div>
      </SettingsSection>
      <SettingsSection
        title="Delete organization"
        description="Organization offboarding and recovery."
        className="settings-danger-zone"
      >
        <p className="settings-muted">
          Offboarding soft-deletes this organization and revokes access for all
          members immediately. Active API keys and pending notifications will be
          disabled.
        </p>

        <div className="settings-muted">
          <strong className="settings-option-text">
            Owner Restoration Only
          </strong>
          Only organization owners can initiate recovery through the
          organization restoration portal.
        </div>
        <div className="settings-toolbar">
          <span className="settings-muted">
            Slug: <code>{organization.slug}</code>
          </span>
          <Button variant="destructive" onClick={() => setOffboard(true)}>
            <Trash2 aria-hidden="true" />
            Delete organization
          </Button>
        </div>
      </SettingsSection>

      {offboard && (
        <ConfirmDialog
          open
          title="Delete Organization"
          description={`Please type "${organization.slug}" to confirm offboarding of ${organization.name}.`}
          confirmLabel="Confirm offboarding"
          requireText={organization.slug}
          onOpenChange={(open) => {
            if (!open && !action.pending) setOffboard(false);
          }}
          onConfirm={handleOffboard}
        />
      )}
    </div>
  );
}
