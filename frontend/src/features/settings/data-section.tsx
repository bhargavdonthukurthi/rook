import { ApiError } from "../../api/errors";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useNavigate } from "react-router-dom";
import {
  Download,
  Trash2,
  AlertTriangle,
  Database,
  FileCheck2,
} from "lucide-react";
import {
  Button,
  RHFField,
  Dialog,
  InlineAlert,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";

export function DataSection() {
  const { store } = useAuth();
  const { context, organization } = useWorkspace();
  const action = useResourceAction();
  const navigate = useNavigate();
  const [files, setFiles] = useState(false);
  const [offboard, setOffboard] = useState(false);

  const schema = z.object({
    slug: z
      .string()
      .refine(
        (v) => v === organization.slug,
        "Enter the organization slug exactly.",
      ),
  });

  const form = useForm<{ slug: string }>({
    resolver: zodResolver(schema),
    defaultValues: { slug: "" },
  });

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

  async function handleOffboard(v: { slug: string }) {
    await action.run(async () => {
      await settingsApi.offboard(store.api, context, v.slug);
      try {
        await store.refreshOrgs();
      } catch {
        throw new ApiError(
          0,
          "Organization offboarding completed, but the organization list could not refresh. Reload to continue.",
        );
      }
      void navigate("/organizations");
    });
  }

  return (
    <div className="space-y-6 w-full">
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && <InlineAlert tone="success">{action.notice}</InlineAlert>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Card 1: Data Export */}
        <section className="bg-surface rounded-2xl border border-border p-6 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <div className="h-9 w-9 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
                <Database className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  Export Workspace Data
                </h3>
                <p className="text-xs text-text-secondary">
                  Download a comprehensive JSON snapshot of this organization.
                </p>
              </div>
            </div>

            <p className="text-xs text-text-secondary mt-3 leading-relaxed">
              The export bundle includes all database records: clients, projects,
              invoices, line items, retainage details, payments, employees, payroll
              runs, and security audit logs.
            </p>

            <label className="mt-4 flex items-start gap-3 p-3 rounded-xl border border-border bg-surface-subtle cursor-pointer hover:bg-surface-subtle/80 transition-colors">
              <input
                type="checkbox"
                aria-label="Include stored files"
                checked={files}
                onChange={(e) => setFiles(e.target.checked)}
                disabled={action.pending}
                className="mt-0.5 rounded border-border text-primary focus:ring-primary/20 h-4 w-4"
              />
              <div className="text-xs">
                <span className="font-medium text-text-primary block">
                  Include stored files
                </span>
                <span className="text-text-tertiary">
                  Exports document templates, uploaded logos, stamps, and letterheads where supported.
                </span>
              </div>
            </label>
          </div>

          <div className="mt-6 pt-4 border-t border-border flex items-center justify-between">
            <span className="text-[11px] text-text-tertiary flex items-center gap-1.5">
              <FileCheck2 className="h-3.5 w-3.5 text-success" />
              JSON format (UTF-8 encoded)
            </span>
            <Button
              pending={action.pending}
              onClick={() => void handleExport()}
              className="gap-2"
            >
              <Download className="h-4 w-4" />
              Export to JSON
            </Button>
          </div>
        </section>

        {/* Card 2: Danger Zone */}
        <section className="bg-surface rounded-2xl border border-destructive/30 p-6 shadow-xs flex flex-col justify-between relative overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-1 bg-destructive/60" />
          <div>
            <div className="flex items-center gap-3 mb-2">
              <div className="h-9 w-9 rounded-xl bg-destructive/10 flex items-center justify-center text-destructive">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  Danger Zone
                </h3>
                <p className="text-xs text-text-secondary">
                  Irreversible workspace offboarding actions.
                </p>
              </div>
            </div>

            <p className="text-xs text-text-secondary mt-3 leading-relaxed">
              Offboarding soft-deletes this organization and revokes access for all members
              immediately. Active API keys and pending notifications will be disabled.
            </p>

            <div className="mt-4 p-3.5 rounded-xl bg-destructive/5 border border-destructive/20 text-xs text-destructive/90">
              <span className="font-semibold block mb-0.5">Owner Restoration Only</span>
              Only organization owners can initiate recovery through the organization restoration portal.
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-border flex items-center justify-between">
            <span className="text-[11px] text-text-tertiary">
              Slug: <code className="font-mono font-medium text-text-secondary">{organization.slug}</code>
            </span>
            <Button
              variant="destructive"
              onClick={() => setOffboard(true)}
              className="gap-2"
            >
              <Trash2 className="h-4 w-4" />
              Delete organization
            </Button>
          </div>
        </section>
      </div>

      {offboard && (
        <Dialog
          open
          title="Delete Organization"
          description={`Please type "${organization.slug}" to confirm offboarding of ${organization.name}.`}
          onOpenChange={(open) => {
            if (!open && !action.pending) {
              setOffboard(false);
              form.reset();
            }
          }}
          footer={
            <div className="flex items-center justify-end gap-3 w-full">
              <Button
                variant="ghost"
                disabled={action.pending}
                onClick={() => {
                  setOffboard(false);
                  form.reset();
                }}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                pending={action.pending}
                onClick={form.handleSubmit(handleOffboard)}
              >
                Confirm offboarding
              </Button>
            </div>
          }
        >
          <form onSubmit={form.handleSubmit(handleOffboard)} className="space-y-4 pt-1">
            <RHFField
              control={form.control}
              name="slug"
              label="Organization slug"
              required
              inputProps={{
                placeholder: organization.slug,
                disabled: action.pending,
                autoFocus: true,
              }}
            />
            {action.error && (
              <InlineAlert tone="error">{action.error}</InlineAlert>
            )}
          </form>
        </Dialog>
      )}
    </div>
  );
}
