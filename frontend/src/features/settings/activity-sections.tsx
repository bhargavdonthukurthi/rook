import { DateText } from "../../design-system";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  InlineAlert,
  FormField,
  Input,
  Select,
  StatusBadge,
} from "../../design-system";
import { FormSection } from "../../layouts";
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
    { accessorKey: "title", header: "Title" },
    { accessorKey: "body", header: "Message" },
    { accessorKey: "recipient", header: "Recipient" },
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
        <div className="page-actions">
          {row.original.status === "pending" &&
            canManage(role) &&
            (["approve", "dismiss"] as const).map((decision) => (
              <Button
                key={decision}
                variant="ghost"
                disabled={action.pending}
                onClick={() =>
                  void action.run(
                    () =>
                      settingsApi.decideNotification(
                        store.api,
                        context,
                        row.original.id,
                        decision,
                      ),
                    ["notifications"],
                    decision === "approve"
                      ? "Approval recorded."
                      : "Dismissal recorded.",
                  )
                }
              >
                {decision === "approve" ? "Approve" : "Dismiss"}
              </Button>
            ))}
          <Button
            variant="ghost"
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
            Copy draft
          </Button>
          <a
            href={`mailto:${encodeURIComponent(row.original.recipient)}?subject=${encodeURIComponent(row.original.title)}&body=${encodeURIComponent(row.original.body)}`}
          >
            Open email
          </a>
        </div>
      ),
    },
  ];
  return (
    <FormSection title="Notifications">
      <p>
        Nothing is sent automatically. Approval records a decision; Open email
        hands the draft to your email app.
      </p>
      <FormField label="Status">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          {["pending", "approved", "dismissed"].map((v) => (
            <option key={v}>{v}</option>
          ))}
        </Select>
      </FormField>
      <Button variant="secondary" onClick={() => void query.refetch()}>
        Refresh notifications
      </Button>
      <DataTable
        mode="client"
        label="Notification drafts"
        data={query.data ?? []}
        columns={columns}
        getRowId={(r) => String(r.id)}
        loading={query.isPending}
        error={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
      />
      <p>Showing up to 100 drafts for this status.</p>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {action.notice && (
        <InlineAlert tone="success">{action.notice}</InlineAlert>
      )}
    </FormSection>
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
    { accessorKey: "event_type", header: "Event" },
    { accessorKey: "actor_name", header: "Actor" },
    { accessorKey: "entity_type", header: "Entity" },
    { accessorKey: "entity_id", header: "Entity ID" },
    { accessorKey: "ip_address", header: "IP address" },
    {
      accessorKey: "created_at",
      header: "Date",
      cell: ({ row }) => (
        <DateText value={row.original.created_at} kind="timestamp" />
      ),
    },
  ];
  return (
    <FormSection title="Security & Access">
      <div className="filter-bar">
        <FormField label="Event type">
          <Select
            value={eventType}
            onChange={(e) => setEventType(e.target.value)}
          >
            <option value="">All events</option>
            {[
              "auth.login_success",
              "auth.login_failed",
              "org.settings_changed",
              "org.member_added",
              "org.role_changed",
              "org.member_removed",
              "payment.recorded",
            ].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </Select>
        </FormField>
        <FormField label="Since">
          <Input
            type="date"
            value={since}
            onChange={(e) => setSince(e.target.value)}
          />
        </FormField>
        <FormField label="Until">
          <Input
            type="date"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </FormField>
        <FormField label="Actor search">
          <Input
            type="search"
            value={actor}
            onChange={(e) => setActor(e.target.value)}
          />
        </FormField>
        <Button onClick={() => void query.refetch()}>Refresh events</Button>
      </div>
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
      <p>Showing up to 200 events within the selected range.</p>
    </FormSection>
  );
}
