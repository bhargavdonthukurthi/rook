import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Bell, Check, Copy, Mail, RefreshCw, Send, X } from "lucide-react";
import {
  Badge,
  Button,
  buttonVariants,
  DataTable,
  EmptyState,
  InlineAlert,
  ListHeader,
  RowActions,
  StatusBadge,
  tableTextColumn,
  tableTokenColumn,
  type FilterChip,
  type ListView,
  type RowActionItem,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { settingsApi } from "../../api/settings";
import { safeMessage } from "../../api/errors";
import type { NotificationDraft } from "../../api/resource-schemas";
import { ForbiddenPage, ListPage, UnavailablePage } from "../../layouts";

const NOTIFICATION_MODULES = [
  "invoices",
  "quotes",
  "sales",
  "customer_accounts",
  "clients",
] as const;

const NOTIFICATION_VIEWS: readonly ListView[] = [
  { id: "pending", label: "Pending Drafts" },
  { id: "approved", label: "Approved" },
  { id: "dismissed", label: "Dismissed" },
];

export default function NotificationsPage() {
  const { store } = useAuth();
  const { context, modules, role } = useWorkspace();
  const action = useResourceAction();
  const [status, setStatus] = useState("pending");

  const returnTo = {
    to: `/org/${context.orgId}`,
    label: "Return to workspace",
  };

  const canAccess = canEditNonRetail(role);
  const anyEnabled = NOTIFICATION_MODULES.some((m) => modules.includes(m));

  const query = useQuery({
    queryKey: queryKey(context, "notifications", status),
    queryFn: ({ signal }) =>
      settingsApi.notifications(store.api, context, status, signal),
    enabled: canAccess && anyEnabled,
    retry: false,
  });

  if (!canAccess) {
    return (
      <ForbiddenPage
        description="Draft review notifications are unavailable for viewer or cashier accounts."
        returnTo={returnTo}
      />
    );
  }

  if (!anyEnabled) {
    return (
      <UnavailablePage
        description="Enable Clients, Quotes, Invoices, Sales, or Customer Accounts to use notifications."
        returnTo={returnTo}
      />
    );
  }

  const columns: ColumnDef<NotificationDraft>[] = [
    tableTextColumn({
      accessorKey: "title",
      enableHiding: false,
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
      cell: ({ row }) => {
        const email = row.original.recipient.trim();
        return (
          <div className="flex flex-wrap items-center gap-2">
            {email ? (
              <>
                <code>{email}</code>
                <a
                  href={`mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(row.original.title)}`}
                  aria-label="Open email"
                >
                  Open email
                </a>
              </>
            ) : (
              <Badge tone="warning">
                {row.original.channel === "internal"
                  ? "Internal owner alert"
                  : "No email on file"}
              </Badge>
            )}
          </div>
        );
      },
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
          const decide = (
            decision: "approve" | "dismiss",
            message: string,
            sendEmail?: boolean,
          ) =>
            void action.run(
              () =>
                settingsApi.decideNotification(
                  store.api,
                  context,
                  draft.id,
                  decision,
                  sendEmail ? { send_email: true } : undefined,
                ),
              ["notifications"],
              message,
            );
          const reviewable = draft.status === "pending" && canManage(role);
          const canSendEmail = reviewable && Boolean(draft.recipient?.trim());
          const items: RowActionItem[] = [
            ...(canSendEmail
              ? [
                  {
                    label: "Approve & Send",
                    icon: <Send />,
                    disabled: action.pending,
                    disabledReason: "Another action is in progress.",
                    onSelect: () =>
                      decide("approve", "Reminder approved and sent by email.", true),
                  },
                ]
              : []),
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
            ...(draft.recipient.trim()
              ? [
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
                ]
              : []),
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

  const chips: FilterChip[] =
    status !== "pending"
      ? [
          {
            id: "status",
            label: `Status: ${status}`,
            onRemove: () => setStatus("pending"),
          },
        ]
      : [];

  return (
    <ListPage
      operational
      title="Notifications"
      description="Client email & SMS drafts, customer receipts & automated outbox."
      filters={
        <ListHeader
          icon={<Bell />}
          objectLabel="Notifications"
          title="Notification drafts"
          views={NOTIFICATION_VIEWS}
          activeView={status}
          onViewChange={setStatus}
          primaryAction={
            <Button
              type="button"
              variant="secondary"
              pending={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw aria-hidden="true" />
              Refresh
            </Button>
          }
          chips={chips}
          onClearChips={() => setStatus("pending")}
        />
      }
    >
      {action.error && (
        <InlineAlert
          tone="error"
          action={
            canManage(role) ? (
              <Link
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                to={`/org/${context.orgId}/settings/email`}
              >
                Check email settings
              </Link>
            ) : undefined
          }
        >
          {action.error}
        </InlineAlert>
      )}

      {query.isSuccess && query.data.length === 0 ? (
        <EmptyState
          title={`No ${status} notification drafts.`}
          description="New drafts appear here for review before they are sent."
        />
      ) : (
        <DataTable
          operational={{ userId: context.userId, orgId: context.orgId, tableId: "notifications.drafts" }}
          mode="client"
          label="Notification Drafts"
          itemLabel={["draft", "drafts"]}
          data={query.data ?? []}
          columns={columns}
          getRowId={(r) => String(r.id)}
          loading={query.isPending}
          error={query.isError ? safeMessage(query.error) : undefined}
          onRetry={() => void query.refetch()}
        />
      )}

      <p className="text-secondary">
        Showing up to 100 recent notifications for status: <strong>{status}</strong>.
      </p>
    </ListPage>
  );
}
