import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { LogOut, RefreshCw } from "lucide-react";
import { SettingsSection } from "../../layouts";
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  DateText,
  EmptyState,
  ErrorState,
  InlineAlert,
  LoadingState,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import {
  securityApi,
  type ActiveSession,
  type SecurityActivityItem,
} from "../../api/security";
import { safeMessage } from "../../api/errors";

export function AccountSecuritySection() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const queryClient = useQueryClient();
  const [revokeTarget, setRevokeTarget] = useState<ActiveSession | null>(null);
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const userKey = store.getSnapshot().user?.id ?? "anon";
  const sessionsKey = ["account-security", "sessions", userKey] as const;
  const activityKey = ["account-security", "activity", userKey] as const;

  const sessionsQuery = useQuery({
    queryKey: sessionsKey,
    queryFn: ({ signal }) =>
      securityApi.listSessions(store.api, context, signal),
    retry: false,
  });

  const activityQuery = useQuery({
    queryKey: activityKey,
    queryFn: ({ signal }) =>
      securityApi.listSecurityActivity(store.api, context, 50, signal),
    retry: false,
  });

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: sessionsKey }),
      queryClient.invalidateQueries({ queryKey: activityKey }),
    ]);
  };

  const handleRevokeSession = async () => {
    if (!revokeTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await securityApi.revokeSession(store.api, context, revokeTarget.id);
      setRevokeTarget(null);
      await invalidateAll();
    } catch (err) {
      setActionError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeOthers = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await securityApi.revokeOtherSessions(store.api, context);
      setRevokeOthersOpen(false);
      await invalidateAll();
    } catch (err) {
      setActionError(safeMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const sessions = sessionsQuery.data?.sessions ?? [];
  const otherSessionsCount = sessions.filter((s) => !s.is_current).length;
  const ttlMinutes = sessionsQuery.data?.access_token_ttl_minutes ?? 15;

  const sessionColumns: ColumnDef<ActiveSession>[] = [
    {
      id: "device",
      header: "Device & Session",
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">
            {row.original.device_label || "Unrecognized device"}
          </span>
          {row.original.is_current && (
            <Badge tone="success">Current session</Badge>
          )}
        </div>
      ),
    },
    {
      id: "ip",
      header: "Network",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.last_seen_ip_masked ||
            row.original.created_ip_masked ||
            "—"}
        </span>
      ),
    },
    {
      id: "last_activity_at",
      header: "Last Activity",
      cell: ({ row }) =>
        row.original.last_activity_at ? (
          <DateText value={row.original.last_activity_at} />
        ) : (
          <span>—</span>
        ),
    },
    {
      id: "created_at",
      header: "Signed In",
      cell: ({ row }) =>
        row.original.created_at ? (
          <DateText value={row.original.created_at} />
        ) : (
          <span>—</span>
        ),
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setRevokeTarget(row.original)}
            disabled={busy}
          >
            Revoke
          </Button>
        </div>
      ),
    },
  ];

  const activityColumns: ColumnDef<SecurityActivityItem>[] = [
    {
      id: "event_type",
      header: "Event",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-foreground">
          {row.original.event_type}
        </span>
      ),
    },
    {
      id: "outcome",
      header: "Outcome",
      cell: ({ row }) => (
        <Badge
          tone={
            row.original.outcome === "success"
              ? "success"
              : row.original.outcome === "denied" ||
                  row.original.outcome === "failure"
                ? "danger"
                : "neutral"
          }
        >
          {row.original.outcome}
        </Badge>
      ),
    },
    {
      id: "device",
      header: "Device",
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {row.original.device_label || "—"}
        </span>
      ),
    },
    {
      id: "ip_masked",
      header: "Network",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.ip_masked || "—"}
        </span>
      ),
    },
    {
      id: "created_at",
      header: "Time",
      cell: ({ row }) => <DateText value={row.original.created_at} />,
    },
  ];

  return (
    <div className="settings-section-stack">
      <SettingsSection
        title="Active Sessions"
        description="Logical refresh-token sessions associated with your account. Revoking a session immediately blocks future token refreshes for that device."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void invalidateAll()}
              disabled={sessionsQuery.isFetching}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </Button>
            {otherSessionsCount > 0 && (
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setRevokeOthersOpen(true)}
                disabled={busy}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign out other sessions
              </Button>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <InlineAlert tone="info">
            Already-issued access tokens remain valid for up to {ttlMinutes}{" "}
            minutes after session revocation until their short-lived expiration.
          </InlineAlert>

          {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}

          {sessionsQuery.isLoading ? (
            <LoadingState label="Loading active sessions..." />
          ) : sessionsQuery.isError ? (
            <ErrorState
              title="Could not load active sessions"
              description={safeMessage(sessionsQuery.error)}
              onRetry={() => void sessionsQuery.refetch()}
            />
          ) : sessions.length === 0 ? (
            <EmptyState
              title="No active refresh sessions"
              description="No active session families were found for this account."
            />
          ) : (
            <DataTable<ActiveSession>
              mode="client"
              variant="embedded"
              label="Active sessions"
              columns={sessionColumns}
              data={sessions}
              getRowId={(row) => row.id}
            />
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Recent Security Activity"
        description="Authentication, session revocation, and security events recorded for your user account."
      >
        {activityQuery.isLoading ? (
          <LoadingState label="Loading security activity..." />
        ) : activityQuery.isError ? (
          <ErrorState
            title="Could not load security activity"
            description={safeMessage(activityQuery.error)}
            onRetry={() => void activityQuery.refetch()}
          />
        ) : (activityQuery.data?.events ?? []).length === 0 ? (
          <EmptyState
            title="No recent security events"
            description="Sign-ins, token refreshes, and session revocations will appear here."
          />
        ) : (
          <DataTable<SecurityActivityItem>
            mode="client"
            variant="embedded"
            label="Recent security activity"
            columns={activityColumns}
            data={activityQuery.data?.events ?? []}
            getRowId={(row) => String(row.id)}
          />
        )}
      </SettingsSection>

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Revoke session?"
        description={
          revokeTarget?.is_current
            ? "This will revoke your current refresh session. You will need to sign in again when your short-lived access token expires."
            : "This device will no longer be able to refresh its authentication session."
        }
        confirmLabel="Revoke session"
        destructive
        onConfirm={handleRevokeSession}
      />

      <ConfirmDialog
        open={revokeOthersOpen}
        onOpenChange={setRevokeOthersOpen}
        title="Sign out all other sessions?"
        description={`This will revoke ${otherSessionsCount} other active session(s) while keeping your current session signed in.`}
        confirmLabel="Sign out other sessions"
        destructive
        onConfirm={handleRevokeOthers}
      />
    </div>
  );
}
