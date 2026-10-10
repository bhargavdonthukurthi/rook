import { ApiError } from "../../api/errors";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useNavigate } from "react-router-dom";
import {
  Button,
  RHFField,
  Dialog,
  InlineAlert,
  FormField,
  Input,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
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
  return (
    <FormSection title="Data & Export">
      <FormField
        label="Include stored files"
        hint="Exports file references and associated file data where supported."
      >
        <Input
          type="checkbox"
          checked={files}
          onChange={(e) => setFiles(e.target.checked)}
          disabled={action.pending}
        />
      </FormField>
      <Button
        pending={action.pending}
        onClick={() =>
          void action.run(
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
          )
        }
      >
        Export to JSON
      </Button>
      <p>
        Offboarding soft-deletes this organization and revokes access. Owners
        can restore it through organization recovery.
      </p>
      <Button variant="destructive" onClick={() => setOffboard(true)}>
        Delete organization
      </Button>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
      {offboard && (
        <Dialog
          open
          title="Delete organization"
          description={`Type ${organization.slug} to confirm offboarding ${organization.name}.`}
          onOpenChange={(open) => {
            if (!open && !action.pending) {
              setOffboard(false);
              form.reset();
            }
          }}
        >
          <FormPage
            title="Confirm offboarding"
            onSubmit={form.handleSubmit(async (v) => {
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
            })}
            saveActions={
              <Button
                variant="destructive"
                type="submit"
                pending={action.pending}
              >
                Confirm offboarding
              </Button>
            }
          >
            <RHFField
              control={form.control}
              name="slug"
              label="Organization slug"
              required
              inputProps={{ disabled: action.pending }}
            />
            {action.error && (
              <InlineAlert tone="error">{action.error}</InlineAlert>
            )}
          </FormPage>
        </Dialog>
      )}
    </FormSection>
  );
}
