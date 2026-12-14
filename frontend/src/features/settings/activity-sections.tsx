import { SettingsSection } from "../../layouts";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Link2, RefreshCw } from "lucide-react";
import { localCalendarDate } from "../../domain/dates";
import {
  Badge,
  Button,
  DataTable,
  DateText,
  Dialog,
  EmptyState,
  FormField,
  InlineAlert,
  Input,
  Select,
  tableTextColumn,
  tableTokenColumn,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canManage } from "../../auth/permissions";
import { settingsApi } from "../../api/settings";
import { communicationsApi, type ShareLinkRow } from "../../api/communications";
import { safeMessage } from "../../api/errors";
import { ExportButton } from "../exports/public";

export function SecuritySection() {
  const { store } = useAuth();
  const { context, role } = useWorkspace();
  const queryClient = useQueryClient();
  const [linksOpen, setLinksOpen] = useState(false);
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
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

  const shareLinksQuery = useQuery({
    queryKey: queryKey(context, "share-links", "all"),
    queryFn: ({ signal }) =>
      communicationsApi.listAllShareLinks(store.api, context, signal),
    enabled: linksOpen && canManage(role),
    retry: false,
  });

  async function handleRevokeShareLink(linkId: number) {
    setRevokeError(null);
    setRevokingId(linkId);
    try {
      await communicationsApi.revokeShareLink(store.api, context, linkId);
      await queryClient.invalidateQueries({
        queryKey: queryKey(context, "share-links"),
      });
    } catch (err) {
      setRevokeError(safeMessage(err));
    } finally {
      setRevokingId(null);
    }
  }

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
          <div className="flex flex-wrap items-center gap-2">
            <ExportButton
              label="Export audit CSV"
              spec={{
                route: "events/export",
                query: {
                  event_type: eventType || undefined,
                  since,
                  until,
                },
                name: "audit-events",
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void query.refetch()}
            >
              <RefreshCw aria-hidden="true" />
              Refresh Audit Trail
            </Button>
          </div>
        </div>
      </SettingsSection>

      {canManage(role) && (
        <SettingsSection
          title="Portal Share Links"
          description="Audit active customer portal links for quotes, invoices, and statements, and revoke access anytime."
        >
          <div className="settings-toolbar">
            <span className="settings-muted">
              Manage external customer links across the organization.
            </span>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setLinksOpen(true)}
            >
              <Link2 aria-hidden="true" />
              Manage portal share links
            </Button>
          </div>
        </SettingsSection>
      )}

      <Dialog
        open={linksOpen}
        size="lg"
        onOpenChange={setLinksOpen}
        title="Customer Portal Share Links"
        description="View issued share links and immediately revoke external access if a link was shared mistakenly."
        footer={
          <Button type="button" onClick={() => setLinksOpen(false)}>
            Close
          </Button>
        }
      >
        <div className="space-y-3">
          {revokeError && <InlineAlert tone="error">{revokeError}</InlineAlert>}
          <DataTable<ShareLinkRow>
            mode="client"
            variant="embedded"
            label="Portal share links"
            itemLabel={["link", "links"]}
            data={shareLinksQuery.data ?? []}
            loading={shareLinksQuery.isPending}
            error={
              shareLinksQuery.isError
                ? safeMessage(shareLinksQuery.error)
                : undefined
            }
            onRetry={() => void shareLinksQuery.refetch()}
            emptyTitle="No portal share links"
            emptyDescription="Links created when sharing invoices, quotes, or statements appear here."
            getRowId={(r) => String(r.id)}
            columns={[
              tableTextColumn({
                id: "target",
                header: "Shared record",
                cell: ({ row }) =>
                  `${row.original.entity_type} · ${row.original.entity_label || `#${row.original.entity_id}`}`,
              }),
              tableTokenColumn({
                id: "status",
                header: "Status",
                cell: ({ row }) => {
                  if (row.original.revoked_at) {
                    return <Badge tone="danger">Revoked</Badge>;
                  }
                  return <Badge tone="success">Active</Badge>;
                },
              }),
              tableTokenColumn({
                id: "expires_at",
                header: "Expires",
                cell: ({ row }) =>
                  row.original.expires_at ? (
                    <DateText value={row.original.expires_at} />
                  ) : (
                    "Never"
                  ),
              }),
              tableTokenColumn({
                id: "last_viewed_at",
                header: "Last viewed",
                cell: ({ row }) =>
                  row.original.last_viewed_at ? (
                    <DateText
                      value={row.original.last_viewed_at}
                      kind="timestamp"
                    />
                  ) : (
                    "Never"
                  ),
              }),
              {
                id: "actions",
                header: "",
                cell: ({ row }) =>
                  !row.original.revoked_at ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      pending={revokingId === row.original.id}
                      onClick={() =>
                        void handleRevokeShareLink(row.original.id)
                      }
                    >
                      Revoke
                    </Button>
                  ) : null,
              },
            ]}
          />
        </div>
      </Dialog>
    </div>
  );
}
