import { SettingsSection } from "../../layouts";
import { mapFormError } from "../../auth/form-errors";
import { useState, useMemo } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { KeyRound, Plus, Copy, Check, Clock, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  DateText,
  EmptyState,
  Dialog,
  ConfirmDialog,
  FormDialog,
  Input,
  RHFField,
  RHFSelect,
  RowActions,
  InlineAlert,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { safeMessage, isAbort } from "../../api/errors";
import type { Role } from "../../api/contracts";
import type { ApiKeyInfo } from "../../api/resource-schemas";
import { ROLES } from "../../auth/permissions";
import { apiKeyFormSchema, type ApiKeyForm } from "./schemas";

/**
 * Scopes listed in backend `SCOPES` metadata that currently have no active endpoint
 * in `required_route_scope` (denied on every route by commit 516bf126). Keep them out
 * of the new-key wizard so admins only grant working scopes.
 */
const UNMAPPED_API_KEY_SCOPES = new Set([
  "documents:draft",
  "sales:write",
  "inventory:write",
  "inventory:adjust",
  "timesheets:write",
  "settings:write",
]);

const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  cashier: "Cashier",
  viewer: "Viewer",
  employee: "Employee",
};

function scopesForRole(
  role: Role,
  available: readonly { scope: string }[],
): string[] {
  const all = available.map((s) => s.scope);
  if (role === "owner" || role === "admin") return all;
  if (role === "viewer") {
    return all.filter((s) => s.endsWith(":read"));
  }
  if (role === "cashier") {
    const allowed = new Set([
      "org:read",
      "clients:read",
      "price_book:read",
      "price_book:price",
      "customer_accounts:read",
      "customer_accounts:write",
      "sales:read",
      "sales:write",
      "inventory:read",
      "inventory:write",
      "goods_ledger:read",
      "goods_ledger:write",
    ]);
    return all.filter((s) => allowed.has(s));
  }
  // Member: read + standard write/draft/record/price, excluding admin-only manage/settings/adjust.
  const restricted = new Set([
    "documents:manage",
    "customer_accounts:manage",
    "inventory:adjust",
    "settings:write",
  ]);
  return all.filter((s) => !restricted.has(s));
}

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
    <FormDialog
      open
      title="Create API Key"
      description="Generate a secure API token to authenticate external tools and services."
      submitLabel="Create"
      dirty={form.formState.isDirty}
      pending={form.formState.isSubmitting}
      error={error}
      onOpenChange={(open) => {
        if (!open && !form.formState.isSubmitting) close();
      }}
      onSubmit={form.handleSubmit(create)}
    >
      <div className="settings-field-grid">
        <RHFField
          control={form.control}
          name="name"
          label="Name"
          required
          inputProps={{ placeholder: "e.g. CI/CD Invoicing Bot" }}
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

      <fieldset className="settings-scope-fieldset">
        <legend className="field-label">Key Permissions</legend>
        <Controller
          control={form.control}
          name="scopes"
          render={({ field, fieldState }) => (
            <>
              <div
                className="flex flex-wrap items-center gap-2 mb-2"
                role="group"
                aria-label="Role presets"
              >
                <span className="settings-muted">Role preset:</span>
                {ROLES.map((r) => (
                  <Button
                    key={r}
                    type="button"
                    variant="secondary"
                    size="xs"
                    onClick={() => field.onChange(scopesForRole(r, scopes))}
                  >
                    {ROLE_LABELS[r]}
                  </Button>
                ))}
                {field.value.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => field.onChange([])}
                  >
                    Clear
                  </Button>
                )}
              </div>
              <div className="settings-scope-list">
                {scopes.map((s) => {
                  const checked = field.value.includes(s.scope);
                  return (
                    <label
                      key={s.scope}
                      htmlFor={`api-key-scope-${s.scope}`}
                      className="settings-scope-option"
                      data-checked={checked || undefined}
                    >
                      <Input
                        id={`api-key-scope-${s.scope}`}
                        type="checkbox"
                        aria-label={s.scope}
                        checked={checked}
                        className="settings-checkbox"
                        onChange={(e) =>
                          field.onChange(
                            e.target.checked
                              ? [...field.value, s.scope]
                              : field.value.filter(
                                  (value) => value !== s.scope,
                                ),
                          )
                        }
                      />
                      <span>
                        <code>{s.scope}</code>
                        <span className="settings-muted">{s.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {fieldState.error && (
                <p role="alert" className="field-error">
                  {fieldState.error.message}
                </p>
              )}
            </>
          )}
        />
      </fieldset>
    </FormDialog>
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
      tableTextColumn({
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <div className="settings-key-name">
            <span className="settings-module-icon">
              <KeyRound aria-hidden="true" />
            </span>
            <span>
              <span className="font-medium">{row.original.name}</span>
              <code className="settings-muted">
                Prefix: {row.original.key_prefix}...
              </code>
            </span>
          </div>
        ),
      }),
      tableTextColumn({
        accessorKey: "scopes",
        header: "Scopes",
        cell: ({ row }) => {
          const list = row.original.scopes;
          return (
            <div className="settings-badge-row">
              {list.slice(0, 3).map((s) => (
                <Badge key={s}>
                  <code>{s}</code>
                </Badge>
              ))}
              {list.length > 3 && (
                <span className="text-muted">+{list.length - 3} more</span>
              )}
            </div>
          );
        },
      }),
      tableTokenColumn({
        accessorKey: "expires_at",
        header: "Expires",
        cell: ({ row }) => (
          <div className="settings-icon-text">
            <Clock aria-hidden="true" />
            <DateText
              value={row.original.expires_at}
              kind="timestamp"
              missing="Never"
            />
          </div>
        ),
      }),
      tableTokenColumn({
        accessorKey: "last_used_at",
        header: "Last Used",
        cell: ({ row }) => (
          <DateText
            value={row.original.last_used_at}
            kind="timestamp"
            missing="Never used"
          />
        ),
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "Actions",
          cell: ({ row }) =>
            row.original.revoked_at ? (
              <Badge>Revoked</Badge>
            ) : (
              <RowActions
                subject={row.original.name}
                primary={{
                  label: "Revoke",
                  icon: <Trash2 />,
                  onSelect: () => setRemove(row.original),
                }}
              />
            ),
        },
        "actions",
      ),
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
    <div className="settings-section-stack">
      <SettingsSection
        title="API keys"
        description="Manage programmatic access for external tools and integrations."
        actions={
          <Button disabled={!scopes.isSuccess} onClick={() => setCreate(true)}>
            <Plus aria-hidden="true" /> Create key
          </Button>
        }
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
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

        {keys.isSuccess && keys.data.length === 0 ? (
          <div className="settings-empty" role="status">
            <EmptyState
              title="No API keys yet."
              description="Create a key when an integration needs access."
            />
          </div>
        ) : (
          <DataTable
            mode="client"
            variant="embedded"
            label="API Keys"
            data={keys.data ?? []}
            columns={columns}
            getRowId={(r) => String(r.id)}
            loading={keys.isPending}
            error={keys.isError ? safeMessage(keys.error) : undefined}
            onRetry={() => void keys.refetch()}
          />
        )}
      </SettingsSection>

      {create && (
        <CreateKeyDialog
          scopes={(scopes.data ?? []).filter(
            (s) => !UNMAPPED_API_KEY_SCOPES.has(s.scope),
          )}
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
          <div className="settings-section-body">
            <div className="settings-secret">
              <span className="selectable-secret">{secret}</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={copySecretToClipboard}
              >
                {copied ? (
                  <>
                    <Check aria-hidden="true" className="settings-copied" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" />
                    Copy
                  </>
                )}
              </Button>
            </div>

            <InlineAlert tone="warning">
              Anyone with access to this token has the configured permissions
              across your organization. Store it securely in your secret manager
              or environment configuration.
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
            const revoked = await action.run(
              () => settingsApi.revokeKey(store.api, context, remove.id),
              ["api-keys"],
              "API key revoked.",
            );
            // Keep the dialog open with the failure shown instead of closing as if it worked.
            if (!revoked) throw new Error("The key could not be revoked.");
            setRemove(null);
          }}
        />
      )}
    </div>
  );
}
