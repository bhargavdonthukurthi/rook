import { DateText } from "../../design-system";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Bell,
  ShieldCheck,
  RefreshCw,
  Mail,
  Copy,
  Check,
  X,
} from "lucide-react";
import {
  Button,
  DataTable,
  InlineAlert,
  FormField,
  Input,
  Select,
  StatusBadge,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { safeMessage } from "../../api/errors";
import type { NotificationDraft } from "../../api/resource-schemas";

export function NotificationsSection() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const action = useResourceAction();
  const [status, setStatus] = useState("pending");

  const query = useQuery({
    queryKey: queryKey(context, "notifications", status),
    queryFn: ({ signal }) =>
      settingsApi.notifications(store.api, context, status, signal),
    retry: false,
  });

  const columns: ColumnDef<NotificationDraft>[] = [
    {
      accessorKey: "title",
      header: "Title",
      cell: ({ row }) => (
        <span className="font-medium text-text-primary">
          {row.original.title}
        </span>
      ),
    },
    {
      accessorKey: "body",
      header: "Message",
      cell: ({ row }) => (
        <span className="text-xs text-text-secondary line-clamp-2 max-w-sm">
          {row.original.body}
        </span>
      ),
    },
    {
      accessorKey: "recipient",
      header: "Recipient",
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <span className="text-xs font-mono text-text-secondary">
            {row.original.recipient}
          </span>
          {row.original.recipient && (
            <a
              href={`mailto:${encodeURIComponent(row.original.recipient)}?subject=${encodeURIComponent(row.original.title)}`}
              aria-label="Open email"
              className="text-xs text-primary hover:underline inline-flex items-center gap-1 font-medium"
            >
              Open email
            </a>
          )}
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="notification" value={row.original.status} />
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          {row.original.status === "pending" && canManage(role) && (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={action.pending}
                className="h-8 px-2 text-success hover:bg-success/10 hover:text-success gap-1"
                aria-label="Approve"
                title="Approve"
                onClick={() =>
                  void action.run(
                    () =>
                      settingsApi.decideNotification(
                        store.api,
                        context,
                        row.original.id,
                        "approve",
                      ),
                    ["notifications"],
                    "Approval recorded.",
                  )
                }
              >
                <Check className="h-4 w-4" />
                <span>Approve</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={action.pending}
                className="h-8 w-8 p-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                title="Dismiss notification"
                onClick={() =>
                  void action.run(
                    () =>
                      settingsApi.decideNotification(
                        store.api,
                        context,
                        row.original.id,
                        "dismiss",
                      ),
                    ["notifications"],
                    "Dismissal recorded.",
                  )
                }
              >
                <X className="h-4 w-4" />
              </Button>
            </>
          )}

          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0 text-text-secondary hover:text-text-primary"
            title="Copy draft message"
            onClick={() =>
              void action.run(
                () =>
                  navigator.clipboard.writeText(
                    `${row.original.title}\n\n${row.original.body}`,
                  ),
                [],
                "Copied to clipboard.",
              )
            }
          >
            <Copy className="h-3.5 w-3.5" />
          </Button>

          <a
            href={`mailto:${encodeURIComponent(row.original.recipient)}?subject=${encodeURIComponent(row.original.title)}&body=${encodeURIComponent(row.original.body)}`}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-text-secondary hover:text-text-primary hover:bg-surface-subtle transition-colors"
            title="Open email in default client"
          >
            <Mail className="h-3.5 w-3.5" />
          </a>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 w-full">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-5 rounded-2xl bg-surface border border-border shadow-xs">
        <div className="flex items-center gap-3.5">
          <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
            <Bell className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-text-primary">
              Outbound Notification Queue
            </h3>
            <p className="text-xs text-text-secondary mt-0.5">
              Review and authorize pending transactional notification drafts before dispatching.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto">
          <div className="w-40">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="pending">Pending Drafts</option>
              <option value="approved">Approved</option>
              <option value="dismissed">Dismissed</option>
            </Select>
          </div>
          <Button
            variant="secondary"
            onClick={() => void query.refetch()}
            className="gap-2 shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && <InlineAlert tone="success">{action.notice}</InlineAlert>}

      {/* Notifications Table */}
      <div className="rounded-2xl border border-border bg-surface overflow-hidden shadow-xs">
        <DataTable
          mode="client"
          label="Notification Drafts"
          data={query.data ?? []}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />
      </div>
      <p className="text-[11px] text-text-tertiary">
        Showing up to 100 recent notifications for status:{" "}
        <span className="font-semibold">{status}</span>.
      </p>
    </div>
  );
}

export function SecuritySection() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const now = new Date();
  const [since, setSince] = useState(
    new Date(now.getTime() - 30 * 86400000).toLocaleDateString("en-CA"),
  );
  const [until, setUntil] = useState(now.toLocaleDateString("en-CA"));
  const [eventType, setEventType] = useState("");
  const [actor, setActor] = useState("");

  const filters = {
    event_type: eventType || undefined,
    since: `${since}T00:00:00`,
    until: `${until}T23:59:59`,
    limit: 200,
  };

  const query = useQuery({
    queryKey: queryKey(context, "events", filters),
    queryFn: ({ signal }) =>
      settingsApi.events(store.api, context, filters, signal),
    retry: false,
  });

  const columns: ColumnDef<NonNullable<typeof query.data>[number]>[] = [
    {
      accessorKey: "event_type",
      header: "Event",
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium text-text-primary bg-surface-subtle px-2 py-0.5 rounded border border-border/60">
          {row.original.event_type}
        </span>
      ),
    },
    {
      accessorKey: "actor_name",
      header: "Actor",
      cell: ({ row }) => (
        <span className="text-xs font-medium text-text-primary">
          {row.original.actor_name || "System"}
        </span>
      ),
    },
    {
      accessorKey: "entity_type",
      header: "Target Entity",
      cell: ({ row }) => (
        <div className="text-xs text-text-secondary">
          <span className="capitalize">{row.original.entity_type}</span>
          {row.original.entity_id && (
            <span className="text-text-tertiary font-mono ml-1">
              #{row.original.entity_id}
            </span>
          )}
        </div>
      ),
    },
    {
      accessorKey: "ip_address",
      header: "IP Address",
      cell: ({ row }) => (
        <code className="text-[11px] font-mono text-text-tertiary">
          {row.original.ip_address || "—"}
        </code>
      ),
    },
    {
      accessorKey: "created_at",
      header: "Timestamp",
      cell: ({ row }) => (
        <div className="text-xs text-text-secondary">
          <DateText value={row.original.created_at} kind="timestamp" />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 w-full">
      {/* Top Banner */}
      <div className="p-5 rounded-2xl bg-surface border border-border shadow-xs">
        <div className="flex items-center gap-3.5 mb-4">
          <div className="h-10 w-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-text-primary">
              Security Audit Trail & Compliance Log
            </h3>
            <p className="text-xs text-text-secondary mt-0.5">
              Tamper-evident record of all user logins, settings modifications, member role updates, and financial actions.
            </p>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-border">
          <FormField label="Event type">
            <Select
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
            >
              <option value="">All Events</option>
              {[
                "auth.login_success",
                "auth.login_failed",
                "org.settings_changed",
                "org.member_added",
                "org.role_changed",
                "org.member_removed",
                "payment.recorded",
              ].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField label="Date Since">
            <Input
              type="date"
              value={since}
              onChange={(e) => setSince(e.target.value)}
            />
          </FormField>

          <FormField label="Date Until">
            <Input
              type="date"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </FormField>

          <FormField label="Actor search">
            <Input
              type="search"
              aria-label="Actor search"
              placeholder="Search actor..."
              value={actor}
              onChange={(e) => setActor(e.target.value)}
            />
          </FormField>
        </div>
      </div>

      {/* Events Table */}
      <div className="rounded-2xl border border-border bg-surface overflow-hidden shadow-xs">
        <DataTable
          mode="client"
          label="Audit events"
          data={(query.data ?? []).filter((row) =>
            (row.actor_name ?? "").toLowerCase().includes(actor.toLowerCase()),
          )}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />
      </div>

      <div className="flex items-center justify-between text-[11px] text-text-tertiary">
        <span>Showing up to 200 events within the selected range.</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void query.refetch()}
          className="gap-1.5 text-xs text-text-secondary"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh Audit Trail
        </Button>
      </div>
    </div>
  );
}
