import { DateText } from "../../design-system";
import { mapFormError } from "../../auth/form-errors";
import { useState, useMemo } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  Dialog,
  ConfirmDialog,
  RHFField,
  RHFSelect,
  InlineAlert,
  FormField,
  Input,
} from "../../design-system";
import { FormPage, FormSection } from "../../layouts";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { safeMessage, isAbort } from "../../api/errors";
import type { ApiKeyInfo } from "../../api/resource-schemas";
import { apiKeyFormSchema, type ApiKeyForm } from "./schemas";
function CreateKeyDialog({
  scopes,
  close,
  reveal,
}: {
  scopes: readonly { scope: string; description: string }[];
  close: () => void;
  reveal: (secret: string) => void;
}) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const [error, setError] = useState("");
  const form = useForm<ApiKeyForm>({
    resolver: zodResolver(apiKeyFormSchema),
    defaultValues: { name: "", scopes: [], expires: "90" },
  });
  async function create(v: ApiKeyForm) {
    setError("");
    try {
      const result = await settingsApi.createKey(store.api, context, {
        name: v.name,
        scopes: v.scopes,
        expires_in_days: v.expires === "never" ? null : Number(v.expires),
      });
      if (!store.isCurrent(context)) return;
      form.reset(v);
      reveal(result.key);
      await cache.invalidateQueries({
        queryKey: queryKey(context, "api-keys"),
      });
    } catch (e) {
      if (store.isCurrent(context) && !isAbort(e)) {
        mapFormError(e, form.setError, ["name", "scopes", "expires"]);
        setError(safeMessage(e));
      }
    }
  }
  return (
    <Dialog
      open
      title="Create API key"
      description="Choose only the permissions this integration needs."
      onOpenChange={(open) => {
        if (!open && !form.formState.isSubmitting) close();
      }}
    >
      <FormPage
        title="Key permissions"
        unsaved={form.formState.isDirty}
        onSubmit={form.handleSubmit(create)}
        saveActions={
          <Button type="submit" pending={form.formState.isSubmitting}>
            Create
          </Button>
        }
      >
        <fieldset
          className="field-stack"
          disabled={form.formState.isSubmitting}
        >
          <RHFField control={form.control} name="name" label="Name" required />
          <RHFSelect
            control={form.control}
            name="expires"
            label="Expires"
            options={[
              { value: "30", label: "In 30 days" },
              { value: "90", label: "In 90 days" },
              { value: "365", label: "In a year" },
              { value: "never", label: "Never" },
            ]}
          />
          <Controller
            control={form.control}
            name="scopes"
            render={({ field, fieldState }) => (
              <>
                <h3>Permissions</h3>
                {scopes.map((s) => (
                  <FormField label={s.scope} hint={s.description} key={s.scope}>
                    <Input
                      type="checkbox"
                      checked={field.value.includes(s.scope)}
                      onChange={(e) =>
                        field.onChange(
                          e.target.checked
                            ? [...field.value, s.scope]
                            : field.value.filter((value) => value !== s.scope),
                        )
                      }
                    />
                  </FormField>
                ))}
                {fieldState.error && (
                  <InlineAlert tone="error">
                    {fieldState.error.message}
                  </InlineAlert>
                )}
              </>
            )}
          />
        </fieldset>
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
      </FormPage>
    </Dialog>
  );
}
export function ApiKeysSection() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const [create, setCreate] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [remove, setRemove] = useState<ApiKeyInfo | null>(null);
  const keys = useQuery({
    queryKey: queryKey(context, "api-keys"),
    queryFn: ({ signal }) => settingsApi.keys(store.api, context, signal),
    retry: false,
  });
  const scopes = useQuery({
    queryKey: queryKey(context, "api-key-scopes"),
    queryFn: ({ signal }) => settingsApi.scopes(store.api, context, signal),
    retry: false,
  });
  const columns = useMemo<ColumnDef<ApiKeyInfo>[]>(
    () => [
      { accessorKey: "name", header: "Name" },
      { accessorKey: "key_prefix", header: "Prefix" },
      {
        accessorKey: "scopes",
        header: "Permissions",
        cell: ({ row }) => row.original.scopes.join(", "),
      },
      {
        accessorKey: "expires_at",
        header: "Expires",
        cell: ({ row }) => (
          <DateText
            value={row.original.expires_at}
            kind="timestamp"
            missing="Never"
          />
        ),
      },
      {
        accessorKey: "last_used_at",
        header: "Last used",
        cell: ({ row }) => (
          <DateText
            value={row.original.last_used_at}
            kind="timestamp"
            missing="Never used"
          />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) =>
          row.original.revoked_at ? (
            <span>Revoked</span>
          ) : (
            <Button variant="ghost" onClick={() => setRemove(row.original)}>
              Revoke key
            </Button>
          ),
      },
    ],
    [],
  );
  return (
    <FormSection title="Integrations & API">
      <Button disabled={!scopes.isSuccess} onClick={() => setCreate(true)}>
        Create key
      </Button>
      <DataTable
        mode="client"
        label="API keys"
        data={keys.data ?? []}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={keys.isPending}
        error={keys.isError ? safeMessage(keys.error) : undefined}
        onRetry={() => void keys.refetch()}
      />
      {scopes.isError && (
        <InlineAlert
          tone="error"
          action={
            <Button onClick={() => void scopes.refetch()}>
              Retry permissions
            </Button>
          }
        >
          {safeMessage(scopes.error)}
        </InlineAlert>
      )}
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
      {create && (
        <CreateKeyDialog
          scopes={scopes.data ?? []}
          close={() => setCreate(false)}
          reveal={(value) => {
            setCreate(false);
            setSecret(value);
          }}
        />
      )}
      {secret && (
        <Dialog
          open
          title="Save your API key"
          description="This key is shown only once. Save it securely before closing."
          onOpenChange={(open) => {
            if (!open) setSecret(null);
          }}
          footer={
            <Button onClick={() => setSecret(null)}>I've saved it</Button>
          }
        >
          <code>{secret}</code>
          <Button
            onClick={() =>
              void action.run(
                () => navigator.clipboard.writeText(secret),
                [],
                "Copied to clipboard.",
              )
            }
          >
            Copy key
          </Button>
        </Dialog>
      )}
      {remove && (
        <ConfirmDialog
          open
          title="Revoke API key"
          description={`Revoke ${remove.name}? Integrations using it will stop working.`}
          confirmLabel="Confirm revocation"
          onOpenChange={(open) => {
            if (!open) setRemove(null);
          }}
          onConfirm={async () => {
            if (
              !(await action.run(
                () => settingsApi.revokeKey(store.api, context, remove.id),
                ["api-keys"],
                "Key revoked.",
              ))
            )
              throw Error("Revoke failed");
            setRemove(null);
          }}
        />
      )}
      <p>
        Webhook and accounting connections are not available in the current
        source application.
      </p>
    </FormSection>
  );
}
