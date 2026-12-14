import { SettingsSection } from "../../layouts";
import { ApiError, safeMessage } from "../../api/errors";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Archive, Download, ExternalLink, Trash2, Upload } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  FormField,
  InlineAlert,
  Input,
  buttonVariants,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { saveBlob } from "../../api/exports";
import {
  CLIENTS_IMPORT_CONFIG,
  EMPLOYEES_IMPORT_CONFIG,
  SUPPLIERS_IMPORT_CONFIG,
  TIMESHEETS_IMPORT_CONFIG,
  SpreadsheetImportDialog,
  type SpreadsheetImportConfig,
} from "../imports/public";

const BUNDLE_DATASETS: { id: string; label: string; moduleId?: string }[] = [
  { id: "clients", label: "Clients", moduleId: "clients" },
  { id: "suppliers", label: "Suppliers", moduleId: "suppliers" },
  { id: "purchases", label: "Purchases & AP", moduleId: "suppliers" },
  { id: "items", label: "Catalog & Items", moduleId: "price_book" },
  { id: "invoices", label: "Invoices", moduleId: "invoices" },
  { id: "quotes", label: "Quotes", moduleId: "quotes" },
  { id: "credit_notes", label: "Credit Notes", moduleId: "credit_notes" },
  { id: "payments", label: "Invoice Payments", moduleId: "invoices" },
  { id: "sales", label: "Counter Sales", moduleId: "sales" },
  { id: "projects", label: "Projects", moduleId: "projects" },
  { id: "employees", label: "Employees", moduleId: "employees" },
  { id: "timesheets", label: "Timesheets", moduleId: "timesheets" },
  { id: "payroll", label: "Payroll Runs", moduleId: "payroll" },
  { id: "events", label: "Audit Log" },
  { id: "settings", label: "Org Settings & Tax JSON" },
];

export function DataSection() {
  const { store } = useAuth();
  const { context, organization, role, modules } = useWorkspace();
  // Remembers the failure message so the confirmation dialog can show it (the banner sits behind the modal).
  const lastError = useRef("");
  const action = useResourceAction((error) => {
    lastError.current = safeMessage(error);
  });
  const navigate = useNavigate();

  const [selectedDatasets, setSelectedDatasets] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [includeZipFiles, setIncludeZipFiles] = useState(true);
  const [files, setFiles] = useState(false);
  const [offboard, setOffboard] = useState(false);
  const [activeImport, setActiveImport] =
    useState<SpreadsheetImportConfig | null>(null);

  const isOwner = role === "owner";
  const allSelected = selectedDatasets.length === 0;

  function toggleDataset(id: string) {
    setSelectedDatasets((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleBundleExport() {
    await action.run(
      async () => {
        const blob = await settingsApi.exportBundle(store.api, context, {
          datasets: allSelected ? undefined : selectedDatasets,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          includeFiles: includeZipFiles,
        });
        if (!store.isCurrent(context)) return;
        saveBlob(blob, `rook-${organization.slug}-bundle.zip`);
      },
      [],
      "Archive ready.",
    );
  }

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
      },
      [],
      "",
    );
    if (!done && lastError.current) throw new Error(lastError.current);
  }

  const importCards: {
    label: string;
    moduleId: string;
    config: SpreadsheetImportConfig;
  }[] = [
    { label: "Import Clients", moduleId: "clients", config: CLIENTS_IMPORT_CONFIG },
    {
      label: "Import Suppliers",
      moduleId: "suppliers",
      config: SUPPLIERS_IMPORT_CONFIG,
    },
    {
      label: "Import Employees",
      moduleId: "employees",
      config: EMPLOYEES_IMPORT_CONFIG,
    },
    {
      label: "Import Timesheets",
      moduleId: "timesheets",
      config: TIMESHEETS_IMPORT_CONFIG,
    },
  ];
  const visibleImports = importCards.filter((c) => modules.includes(c.moduleId));

  return (
    <div className="settings-section-stack">
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

      <SettingsSection
        title="Modular ZIP backup archive"
        description="Download Excel-ready CSV datasets, organization configuration JSON, and stored attachments streamed into a single .zip archive."
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium">
              Datasets ({allSelected ? "All modules" : `${selectedDatasets.length} selected`})
            </span>
            {!allSelected && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setSelectedDatasets([])}
              >
                Select all
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
            {BUNDLE_DATASETS.filter(
              (d) => !d.moduleId || modules.includes(d.moduleId),
            ).map((dataset) => {
              const checked =
                allSelected || selectedDatasets.includes(dataset.id);
              return (
                <label
                  key={dataset.id}
                  htmlFor={`bundle-ds-${dataset.id}`}
                  className="settings-item-row"
                >
                  <Input
                    id={`bundle-ds-${dataset.id}`}
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      if (allSelected) {
                        const visibleIds = BUNDLE_DATASETS.filter(
                          (d) => !d.moduleId || modules.includes(d.moduleId),
                        ).map((d) => d.id);
                        setSelectedDatasets(
                          visibleIds.filter((id) => id !== dataset.id),
                        );
                      } else {
                        toggleDataset(dataset.id);
                      }
                    }}
                    disabled={action.pending}
                    className="settings-checkbox"
                  />
                  <span className="text-sm">{dataset.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="Date from (optional)">
            <Input
              id="bundle-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
          </FormField>
          <FormField label="Date to (optional)">
            <Input
              id="bundle-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </FormField>
        </div>

        <label className="settings-item-row" htmlFor="bundle-include-files">
          <Input
            id="bundle-include-files"
            type="checkbox"
            checked={includeZipFiles}
            onChange={(e) => setIncludeZipFiles(e.target.checked)}
            disabled={action.pending}
            className="settings-checkbox"
          />
          <span className="settings-option-text">
            <span className="font-medium">
              Include attachments & compliance documents
            </span>
            <span className="settings-muted">
              Streams stored employee, supplier, and letter files into /files/
              inside the archive with a manifest CSV.
            </span>
          </span>
        </label>

        <div className="settings-toolbar">
          <span className="settings-muted">
            PKZIP archive (UTF-8 CSV + JSON + /files/)
          </span>
          <Button
            pending={action.pending}
            onClick={() => void handleBundleExport()}
          >
            <Archive aria-hidden="true" />
            Download .zip archive
          </Button>
        </div>
      </SettingsSection>

      {visibleImports.length > 0 && (
        <SettingsSection
          title="Bulk spreadsheet imports"
          description="Import or update master records and work logs from CSV or Excel with dry-run validation."
        >
          <div className="flex flex-wrap gap-2">
            {visibleImports.map((item) => (
              <Button
                key={item.config.id}
                type="button"
                variant="secondary"
                onClick={() => setActiveImport(item.config)}
              >
                <Upload aria-hidden="true" />
                {item.label}
              </Button>
            ))}
          </div>
        </SettingsSection>
      )}

      <SettingsSection
        title="Export workspace data"
        description="Download a single raw JSON snapshot of this organization."
      >
        <p className="settings-muted">
          Includes organization configuration, members, clients, suppliers,
          projects, contracts, quotes, invoices, payments, letters, tax rates,
          price book, inventory movements, workforce, payroll, timesheets, API
          key metadata (never secrets), and audit events.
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
              Marks file metadata export (use Modular ZIP above to download
              attachment file contents).
            </span>
          </span>
        </label>
        <div className="settings-toolbar">
          <span className="settings-muted">JSON format (UTF-8 encoded)</span>
          <Button
            variant="secondary"
            pending={action.pending}
            onClick={() => void handleExport()}
          >
            <Download aria-hidden="true" />
            Export to JSON
          </Button>
        </div>
      </SettingsSection>

      {isOwner && (
        <SettingsSection
          title="Delete organization"
          description="Organization offboarding and recovery."
          className="settings-danger-zone"
        >
          <p className="settings-muted">
            Offboarding soft-deletes this organization and revokes access for
            all members immediately. Active API keys and pending notifications
            will be disabled.
          </p>

          <div className="settings-muted">
            <strong className="settings-option-text">
              Owner Restoration Only
            </strong>
            Only organization owners can initiate recovery through the
            organization switcher & recovery portal during the grace window.
          </div>
          <div className="settings-toolbar">
            <span className="settings-muted">
              Slug: <code>{organization.slug}</code>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/organizations"
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                <ExternalLink aria-hidden="true" />
                Recovery & orgs portal
              </Link>
              <Button variant="destructive" onClick={() => setOffboard(true)}>
                <Trash2 aria-hidden="true" />
                Delete organization
              </Button>
            </div>
          </div>
        </SettingsSection>
      )}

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

      {activeImport && (
        <SpreadsheetImportDialog
          config={activeImport}
          open
          onOpenChange={(open) => {
            if (!open) setActiveImport(null);
          }}
        />
      )}
    </div>
  );
}
