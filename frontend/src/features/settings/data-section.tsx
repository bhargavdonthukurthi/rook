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
import { saveBlob } from "../../api/exports";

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
        saveBlob(blob, `rook-${organization.slug}-export.json`);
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
          The JSON export includes the organization profile and settings
          (currency, time zone, sales tax, modules), members and their roles,
          customers and clients, projects with their milestones and expenses,
          quotes and invoices with their payments, letters, tax rates,
          employees, the price book (items, price lists and their prices),
          stock movements, customer account entries (sales, payments, returns
          and opening balances), goods held for customers, notification drafts,
          attachment records, API keys (never their secrets) and the audit log.
        </p>
        <p className="settings-muted">
          It does not include payroll runs, payslips, pay rates, timesheets or
          contracts.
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
              Adds the contents of files stored with employees and letters.
              Logos, stamps, signatures and letterheads are not included.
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
        <p className="settings-muted">
          <span className="font-medium">Download CSV exports.</span>{" "}
          Customers, statements, sales, payments received, items, stock, price
          lists and goods held each have an Export button at the top of their
          screen. It downloads the list you are looking at, filters included,
          as a CSV file that opens in Excel. Owners, admins, members and viewers
          can export; cost columns are left out for viewers.
        </p>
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
