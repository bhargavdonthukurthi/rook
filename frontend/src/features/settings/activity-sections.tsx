import { SettingsSection } from "../../layouts";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw, Mail, Copy, Check, X } from "lucide-react";
import { localCalendarDate } from "../../domain/dates";
import {
  Badge,
  Button,
  DataTable,
  DateText,
  EmptyState,
  FilterField,
  InlineAlert,
  FormField,
  Input,
  RowActions,
  Select,
  StatusBadge,
  tableTextColumn,
  tableTokenColumn,
  type RowActionItem,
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
    tableTextColumn({
      accessorKey: "title",
      header: "Title",
      cell: ({ row }) => (
        <span className="font-medium">{row.original.title}</span>
      ),
    }),
    tableTextColumn({
      accessorKey: "body",
      header: "Message",
      cell: ({ row }) => <span>{row.original.body}</span>,
    }),
    tableTextColumn({
      accessorKey: "recipient",
      header: "Recipient",
      cell: ({ row }) => (
        <div className="settings-icon-text">
          <code>{row.original.recipient}</code>
          {row.original.recipient && (
            <a
              href={`mailto:${encodeURIComponent(row.original.recipient)}?subject=${encodeURIComponent(row.original.title)}`}
              aria-label="Open email"
            >
              Open email
            </a>
          )}
        </div>
      ),
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="notification" value={row.original.status} />
      ),
    }),
    tableTokenColumn(
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => {
        const draft = row.original;
        const decide = (decision: "approve" | "dismiss", message: string) =>
          void action.run(
            () =>
              settingsApi.decideNotification(
                store.api,
                context,
                draft.id,
                decision,
              ),
            ["notifications"],
            message,
          );
        const reviewable = draft.status === "pending" && canManage(role);
        const items: RowActionItem[] = [
          ...(reviewable
            ? [
                {
                  label: "Dismiss",
                  icon: <X />,
                  disabled: action.pending,
                  disabledReason: "Another action is in progress.",
                  onSelect: () => decide("dismiss", "Dismissal recorded."),
                },
              ]
            : []),
          {
            label: "Copy draft message",
            icon: <Copy />,
            onSelect: () =>
              void action.run(
                () =>
                  navigator.clipboard.writeText(
                    draft.title + "\n\n" + draft.body,
                  ),
                [],
                "Copied to clipboard.",
              ),
          },
          {
            label: "Open in email app",
            icon: <Mail />,
            href:
              "mailto:" +
              encodeURIComponent(draft.recipient) +
              "?subject=" +
              encodeURIComponent(draft.title) +
              "&body=" +
              encodeURIComponent(draft.body),
          },
        ];
        return (
          <RowActions
            subject={draft.title}
            primary={
              reviewable
                ? {
                    label: "Approve",
                    icon: <Check />,
                    disabled: action.pending,
                    disabledReason: "Another action is in progress.",
                    onSelect: () => decide("approve", "Approval recorded."),
                  }
                : undefined
            }
            items={items}
          />
        );
      },
      },
      "actions",
    ),
  ];

  return (
    <div className="settings-section-stack">
      <SettingsSection
        title="Notification drafts"
        description="Review and authorize transactional notification drafts before dispatching."
        actions={
          <div className="settings-inline-actions">
            <FilterField label="Status">
              <Select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="pending">Pending Drafts</option>
                <option value="approved">Approved</option>
                <option value="dismissed">Dismissed</option>
              </Select>
            </FilterField>
            <Button variant="secondary" onClick={() => void query.refetch()}>
              <RefreshCw aria-hidden="true" /> Refresh
            </Button>
          </div>
        }
      >
        {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}

        {query.isSuccess && query.data.length === 0 ? (
          <div className="settings-empty" role="status">
            <EmptyState
              title={`No ${status} notification drafts.`}
              description="New drafts appear here for review before they are sent."
            />
          </div>
        ) : (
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
        )}
        <p className="settings-muted">
          Showing up to 100 recent notifications for status:{" "}
          <strong>{status}</strong>.
        </p>
      </SettingsSection>
    </div>
  );
}

export function SecuritySection() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  // Local calendar dates (YYYY-MM-DD) for the default range: the last 30 days up to today.
  const [since, setSince] = useState<string>(() =>
    localCalendarDate(new Date(Date.now() - 30 * 86400000)),
  );
  const [until, setUntil] = useState<string>(() =>
    localCalendarDate(new Date()),
  );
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
    tableTokenColumn({
      accessorKey: "event_type",
      header: "Event",
      cell: ({ row }) => (
        <Badge>
          <code>{row.original.event_type}</code>
        </Badge>
      ),
    }),
    tableTextColumn({
      accessorKey: "actor_name",
      header: "Actor",
      cell: ({ row }) => (
        <span className="font-medium">
          {row.original.actor_name || "System"}
        </span>
      ),
    }),
    tableTextColumn({
      accessorKey: "entity_type",
      header: "Target Entity",
      cell: ({ row }) => (
        <div className="text-secondary">
          <span className="settings-capitalize">
            {row.original.entity_type}
          </span>
          {row.original.entity_id && (
            <code className="text-muted"> #{row.original.entity_id}</code>
          )}
        </div>
      ),
    }),
    tableTokenColumn({
      accessorKey: "ip_address",
      header: "IP Address",
      cell: ({ row }) => (
        <code className="text-muted">{row.original.ip_address || "—"}</code>
      ),
    }),
    tableTokenColumn({
      accessorKey: "created_at",
      header: "Timestamp",
      cell: ({ row }) => (
        <DateText value={row.original.created_at} kind="timestamp" />
      ),
    }),
  ];

  return (
    <div className="settings-section-stack">
      <SettingsSection
        title="Security audit trail"
        description="Review logins, settings modifications, member role updates, and financial actions."
      >
        {/* Filter Toolbar */}
        <div className="settings-field-grid">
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

        {query.isSuccess && query.data.length === 0 ? (
          <div className="settings-empty" role="status">
            <EmptyState
              title={`No audit events in the selected date range${eventType ? " for this event type" : ""}.`}
              description="Adjust the date range or event filters to review more activity."
            />
          </div>
        ) : (
          <DataTable
            mode="client"
            label="Audit events"
            data={(query.data ?? []).filter((row) =>
              (row.actor_name ?? "")
                .toLowerCase()
                .includes(actor.toLowerCase()),
            )}
            columns={columns}
            getRowId={(r) => String(r.id)}
            loading={query.isPending}
            error={query.isError ? safeMessage(query.error) : undefined}
            onRetry={() => void query.refetch()}
          />
        )}

        <div className="settings-toolbar settings-muted">
          <span>Showing up to 200 events within the selected range.</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void query.refetch()}
          >
            <RefreshCw aria-hidden="true" />
            Refresh Audit Trail
          </Button>
        </div>
      </SettingsSection>
    </div>
  );
}
