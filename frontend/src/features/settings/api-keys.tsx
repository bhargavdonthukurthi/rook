import { DateText } from "../../design-system";
import { mapFormError } from "../../auth/form-errors";
import { useState, useMemo } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  KeyRound,
  Plus,
  Copy,
  Check,
  Clock,
  Trash2,
} from "lucide-react";
import {
  Button,
  DataTable,
  Dialog,
  ConfirmDialog,
  RHFField,
  RHFSelect,
  InlineAlert,
} from "../../design-system";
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
      title="Create API Key"
      description="Generate a secure API token to authenticate external tools and services."
      onOpenChange={(open) => {
        if (!open && !form.formState.isSubmitting) close();
      }}
      footer={
        <div className="flex items-center justify-end gap-3 w-full">
          <Button
            type="button"
            variant="ghost"
            disabled={form.formState.isSubmitting}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-api-key-form"
            pending={form.formState.isSubmitting}
          >
            Create
          </Button>
        </div>
      }
    >
      <form
        id="create-api-key-form"
        onSubmit={form.handleSubmit(create)}
        className="space-y-4 pt-1"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <RHFField
            control={form.control}
            name="name"
            label="Name"
            required
            inputProps={{
              placeholder: "e.g. CI/CD Invoicing Bot",
              disabled: form.formState.isSubmitting,
            }}
          />
          <RHFSelect
            control={form.control}
            name="expires"
            label="Expiration"
            options={[
              { value: "30", label: "In 30 days" },
              { value: "90", label: "In 90 days (Recommended)" },
              { value: "365", label: "In 1 year" },
              { value: "never", label: "Never expire" },
            ]}
          />
        </div>

        <div>
          <label className="text-xs font-semibold text-text-primary block mb-2">
            Key Permissions
          </label>
          <Controller
            control={form.control}
            name="scopes"
            render={({ field, fieldState }) => (
              <div className="space-y-2">
                <div className="max-h-60 overflow-y-auto space-y-2 p-1 border border-border/80 rounded-xl bg-surface-subtle/50">
                  {scopes.map((s) => {
                    const checked = field.value.includes(s.scope);
                    return (
                      <label
                        key={s.scope}
                        className={`flex items-start gap-3 p-2.5 rounded-lg border transition-all cursor-pointer ${
                          checked
                            ? "bg-primary/5 border-primary/40 text-text-primary"
                            : "bg-surface border-border hover:border-border-strong text-text-secondary"
                        }`}
                      >
                        <input
                          type="checkbox"
                          aria-label={s.scope}
                          checked={checked}
                          onChange={(e) =>
                            field.onChange(
                              e.target.checked
                                ? [...field.value, s.scope]
                                : field.value.filter((value) => value !== s.scope),
                            )
                          }
                          className="mt-0.5 rounded border-border text-primary focus:ring-primary/20 h-4 w-4"
                        />
                        <div className="text-xs">
                          <code className="font-mono font-medium text-text-primary block">
                            {s.scope}
                          </code>
                          <span className="text-text-tertiary text-[11px] leading-tight block mt-0.5">
                            {s.description}
                          </span>
                        </div>
                      </label>
                    );
                  })}
                </div>
                {fieldState.error && (
                  <InlineAlert tone="error">
                    {fieldState.error.message}
                  </InlineAlert>
                )}
              </div>
            )}
          />
        </div>

        {error && <InlineAlert tone="error">{error}</InlineAlert>}
      </form>
    </Dialog>
  );
}

export function ApiKeysSection() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const action = useResourceAction();
  const [create, setCreate] = useState(false);
  const [copied, setCopied] = useState(false);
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
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-surface-subtle flex items-center justify-center text-text-tertiary">
              <KeyRound className="h-3.5 w-3.5" />
            </div>
            <div>
              <span className="font-medium text-text-primary block">
                {row.original.name}
              </span>
              <span className="text-[11px] font-mono text-text-tertiary">
                Prefix: {row.original.key_prefix}...
              </span>
            </div>
          </div>
        ),
      },
      {
        accessorKey: "scopes",
        header: "Scopes",
        cell: ({ row }) => {
          const list = row.original.scopes;
          return (
            <div className="flex flex-wrap gap-1 max-w-xs">
              {list.slice(0, 3).map((s) => (
                <span
                  key={s}
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-surface-subtle text-text-secondary border border-border/60"
                >
                  {s}
                </span>
              ))}
              {list.length > 3 && (
                <span className="text-[10px] text-text-tertiary self-center">
                  +{list.length - 3} more
                </span>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "expires_at",
        header: "Expires",
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5 text-xs text-text-secondary">
            <Clock className="h-3 w-3 text-text-tertiary" />
            <DateText
              value={row.original.expires_at}
              kind="timestamp"
              missing="Never"
            />
          </div>
        ),
      },
      {
        accessorKey: "last_used_at",
        header: "Last Used",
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
            <span className="text-xs text-text-tertiary italic">Revoked</span>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive gap-1.5"
              onClick={() => setRemove(row.original)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Revoke
            </Button>
          ),
      },
    ],
    [],
  );

  function copySecretToClipboard() {
    if (!secret) return;
    void navigator.clipboard.writeText(secret);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-6 w-full">
      {/* Top Banner & Action */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-5 rounded-2xl bg-surface border border-border shadow-xs">
        <div className="flex items-center gap-3.5">
          <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-text-primary">
              API Keys & Developer Integrations
            </h3>
            <p className="text-xs text-text-secondary mt-0.5">
              Generate programmatic API tokens for CI pipelines, automations, and third-party accounting software.
            </p>
          </div>
        </div>

        <Button
          disabled={!scopes.isSuccess}
          onClick={() => setCreate(true)}
          className="gap-2 shrink-0"
        >
          <Plus className="h-4 w-4" />
          Create key
        </Button>
      </div>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && <InlineAlert tone="success">{action.notice}</InlineAlert>}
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

      {/* Keys Table */}
      <div className="rounded-2xl border border-border bg-surface overflow-hidden shadow-xs">
        <DataTable
          mode="client"
          label="API Keys"
          data={keys.data ?? []}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={keys.isPending}
          error={keys.isError ? safeMessage(keys.error) : undefined}
          onRetry={() => void keys.refetch()}
        />
      </div>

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

      {/* Secret Key Revealed Dialog */}
      {secret && (
        <Dialog
          open
          title="Save Your API Key"
          description="Make sure to copy your personal access token now. You won't be able to see it again!"
          onOpenChange={(open) => {
            if (!open) {
              setSecret(null);
              setCopied(false);
            }
          }}
          footer={
            <Button
              onClick={() => {
                setSecret(null);
                setCopied(false);
              }}
            >
              I've saved it
            </Button>
          }
        >
          <div className="space-y-4 pt-2">
            <div className="p-3.5 rounded-xl bg-surface-subtle border border-border flex items-center justify-between gap-3 font-mono text-xs text-text-primary select-all break-all">
              <span>{secret}</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={copySecretToClipboard}
                className="gap-1.5 shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </Button>
            </div>

            <InlineAlert tone="warning">
              Anyone with access to this token has the configured permissions across your organization. Store it securely in your secret manager or environment configuration.
            </InlineAlert>
          </div>
        </Dialog>
      )}

      {/* Revoke Key Dialog */}
      {remove && (
        <ConfirmDialog
          open
          title="Revoke API Key"
          description={`Are you sure you want to revoke the key "${remove.name}"? Any active integrations using this key will immediately fail.`}
          confirmLabel="Revoke Key"
          destructive
          onOpenChange={(open) => {
            if (!open) setRemove(null);
          }}
          onConfirm={async () => {
            await action.run(
              () => settingsApi.revokeKey(store.api, context, remove.id),
              ["api-keys"],
              "API key revoked.",
            );
            setRemove(null);
          }}
        />
      )}
    </div>
  );
}
