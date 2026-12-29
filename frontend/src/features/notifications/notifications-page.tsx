import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Bell, Check, Copy, Mail, RefreshCw, Send, X } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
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

function resolveDocumentKind(draft: NotificationDraft): "invoice" | "quote" | "credit_note" | null {
  const kind = draft.document_kind?.trim().toLowerCase();
  if (kind === "invoice" || kind === "quote" || kind === "credit_note") return kind;
  if (draft.entity_type === "invoice") return "invoice";
  if (draft.entity_type === "quote") return "quote";
  if (draft.entity_type === "credit_note" || draft.entity_type === "credit_notes")
    return "credit_note";
  return null;
}

function notificationDocumentRoute(
  orgId: number | null,
  draft: NotificationDraft,
): string | null {
  if (orgId === null || !draft.entity_id) return null;
  const docKind = resolveDocumentKind(draft);
  if (docKind === "invoice") return `/org/${orgId}/invoices/${draft.entity_id}`;
  if (docKind === "quote") return `/org/${orgId}/quotes/${draft.entity_id}`;
  if (docKind === "credit_note") return `/org/${orgId}/credit-notes/${draft.entity_id}`;
  return null;
}

function notificationComposerRoute(
  orgId: number | null,
  draft: NotificationDraft,
): string | null {
  if (draft.channel !== "email") return null;
  const docRoute = notificationDocumentRoute(orgId, draft);
  return docRoute ? `${docRoute}/compose-email` : null;
}

function resolvedRecipient(draft: NotificationDraft): {
  email: string;
  updatedFromSnapshot: boolean;
} {
  if (draft.channel !== "email") {
    return { email: "", updatedFromSnapshot: false };
  }
  const snapshot = draft.recipient.trim();
  const live = draft.current_recipient?.trim() ?? "";
  if (live) {
    return { email: live, updatedFromSnapshot: live !== snapshot };
  }
  return { email: snapshot, updatedFromSnapshot: false };
}

function reminderNeedsReview(draft: NotificationDraft): boolean {
  if (draft.kind !== "invoice_reminder") return false;
  const snapshot = draft.meta_json;
  return typeof snapshot.balance_minor !== "number"
    || snapshot.balance_minor !== draft.current_balance_due_minor
    || snapshot.currency !== (draft.current_currency ?? "")
    || snapshot.reference !== (draft.current_reference ?? "")
    || snapshot.due_date !== (draft.current_due_date ?? "");
}

function groupKeyForDraft(draft: NotificationDraft): string | null {
  if (!draft.entity_type || !draft.entity_id) return null;
  return `${draft.entity_type}:${draft.entity_id}`;
}

export default function NotificationsPage() {
  const navigate = useNavigate();
  const { store } = useAuth();
  const { context, modules, role } = useWorkspace();
  const action = useResourceAction(undefined, { waitForRefresh: false });
  const [status, setStatus] = useState("pending");
  const [resolution, setResolution] = useState<{ draft: NotificationDraft; outcome: "sent" | "not_sent" } | null>(null);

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

  const rawRows = query.data ?? [];
  const groupedMeta = new Map<string, { count: number; latestId: number }>();
  for (const draft of rawRows) {
    const key = groupKeyForDraft(draft);
    if (!key) continue;
    const existing = groupedMeta.get(key);
    if (!existing) groupedMeta.set(key, { count: 1, latestId: draft.id });
    else {
      existing.count += 1;
      if (draft.id > existing.latestId) existing.latestId = draft.id;
    }
  }
  const orderedRows =
    status === "pending"
      ? [...rawRows].sort((a, b) => {
          const ka = groupKeyForDraft(a) ?? "";
          const kb = groupKeyForDraft(b) ?? "";
          if (ka && kb && ka !== kb) return ka.localeCompare(kb);
          return b.id - a.id;
        })
      : rawRows;

  const columns: ColumnDef<NotificationDraft>[] = [
    tableTextColumn({
      accessorKey: "title",
      enableHiding: false,
      header: "Title",
      cell: ({ row }) => {
        const key = groupKeyForDraft(row.original);
        const group = key ? groupedMeta.get(key) : undefined;
        const docTo = notificationDocumentRoute(context.orgId, row.original);
        return (
          <div className="flex flex-wrap items-center gap-2">
            {docTo ? (
              <Link to={docTo} className="font-medium underline">
                {row.original.title}
              </Link>
            ) : (
              <span className="font-medium">{row.original.title}</span>
            )}
            {row.original.send_state && row.original.status === "pending" && <Badge tone="warning">{row.original.send_recovery_available ? "Check delivery" : "Sending"}</Badge>}
            {row.original.status === "pending" && reminderNeedsReview(row.original) && <Badge tone="warning">Review invoice changes</Badge>}
            {status === "pending" && group && group.count > 1 && (
              <Badge tone={row.original.id === group.latestId ? "info" : "neutral"}>
                {row.original.id === group.latestId ? "Latest" : "Earlier"}
              </Badge>
            )}
          </div>
        );
      },
    }),
    tableTextColumn({
      accessorKey: "body",
      header: "Message",
      cell: ({ row }) => <div><span>{row.original.body}</span>{row.original.status === "pending" && reminderNeedsReview(row.original) && <p className="text-secondary">Invoice details have changed or this is an older draft. Review the invoice and edit the message in the email composer before sending.</p>}</div>,
    }),
    tableTextColumn({
      accessorKey: "recipient",
      header: "Recipient",
      cell: ({ row }) => {
        const { email, updatedFromSnapshot } = resolvedRecipient(row.original);
        const composeTo = notificationComposerRoute(context.orgId, row.original);
        const composeState = {
          recipientEmail: email,
          subject: row.original.title,
          message: row.original.body,
        };
        const repairTo =
          row.original.channel !== "internal"
            ? notificationDocumentRoute(context.orgId, row.original) ??
              (context.orgId !== null ? `/org/${context.orgId}/clients` : null)
            : null;
        return (
          <div className="flex flex-wrap items-center gap-2">
            {email ? (
              <>
                <code>{email}</code>
                {updatedFromSnapshot && (
                  <Badge tone="info">Current contact</Badge>
                )}
                {composeTo && !row.original.send_state && (
                  <Link
                    to={composeTo}
                    state={composeState}
                    aria-label="Open email composer"
                  >
                    Open email
                  </Link>
                )}
              </>
            ) : (
              <>
                <Badge tone="warning">
                  {row.original.channel === "internal"
                    ? "Internal owner alert"
                    : "No email on file"}
                </Badge>
                {repairTo && (
                  <Link to={repairTo} className="text-xs underline">
                    Review recipient
                  </Link>
                )}
              </>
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
          const reviewable = draft.status === "pending" && canManage(role) && !draft.send_state;
          const canResolve = draft.status === "pending" && canManage(role) && draft.send_recovery_available;
          const canSendEmail =
            reviewable &&
            draft.channel === "email" &&
            !reminderNeedsReview(draft) &&
            Boolean(resolvedRecipient(draft).email);
          const items: RowActionItem[] = [
            ...(canResolve ? [
              { label: "Provider sent it", icon: <Check />, disabled: action.pending, onSelect: () => setResolution({ draft, outcome: "sent" as const }) },
              { label: "Provider did not send it", icon: <RefreshCw />, disabled: action.pending, onSelect: () => setResolution({ draft, outcome: "not_sent" as const }) },
            ] : []),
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
            ...(() => {
              const composeTo = notificationComposerRoute(context.orgId, draft);
              const { email } = resolvedRecipient(draft);
              return email && composeTo && !draft.send_state
                ? [
                    {
                      label: "Open email composer",
                      icon: <Mail />,
                      onSelect: () =>
                        void navigate(composeTo, {
                          state: {
                            recipientEmail: email,
                            subject: draft.title,
                            message: draft.body,
                          },
                        }),
                    },
                  ]
                : [];
            })(),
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

      {status === "pending" && (query.data ?? []).some((draft) => draft.send_state) && <InlineAlert tone="warning">A reminder delivery is in progress or needs review. If the result is uncertain, check your email provider before choosing a recovery action. Refresh after five minutes if an interrupted send is still marked sending.</InlineAlert>}

      {status === "pending" && (() => {
        const rows = query.data ?? [];
        const groups = new Map<string, number>();
        for (const draft of rows) {
          if (!draft.entity_type || !draft.entity_id) continue;
          const key = `${draft.entity_type}:${draft.entity_id}`;
          groups.set(key, (groups.get(key) ?? 0) + 1);
        }
        const duplicates = [...groups.entries()].filter(([, count]) => count > 1);
        if (duplicates.length === 0) return null;
        return (
          <InlineAlert tone="warning" title="Multiple pending reminders for the same record">
            {duplicates
              .map(([key, count]) => `${key.replace(":", " #")} (${count} drafts)`)
              .join(", ")}
            . Review older milestone drafts before sending or approving.
          </InlineAlert>
        );
      })()}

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
          data={orderedRows}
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
      {resolution && <ConfirmDialog
        open
        title={resolution.outcome === "sent" ? "Confirm provider sent this email?" : "Confirm provider did not send this email?"}
        description={resolution.outcome === "sent"
          ? "Check your email provider's activity first. This records the reminder as approved without sending it again."
          : "Check your email provider's activity first. This unlocks the draft for a new attempt; choosing incorrectly may send a duplicate."}
        confirmLabel={resolution.outcome === "sent" ? "Record as sent" : "Allow another attempt"}
        onOpenChange={(open) => { if (!open) setResolution(null); }}
        onConfirm={async () => {
          const ok = await action.run(() => settingsApi.resolveNotificationSend(store.api, context, resolution.draft.id, resolution.outcome), ["notifications"], "Delivery review recorded.");
          if (!ok) throw new Error("Delivery could not be resolved. Refresh and try again.");
          setResolution(null);
        }}
      />}
    </ListPage>
  );
}
