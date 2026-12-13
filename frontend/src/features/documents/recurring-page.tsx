import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Play, Plus, Repeat, Trash2 } from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  ConfirmDialog,
  CurrencyAmount,
  DataTable,
  DateText,
  Dialog,
  ErrorState,
  FormField,
  InlineAlert,
  Input,
  ListHeader,
  MoneyInput,
  Select,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  useOptionalToast,
} from "../../design-system";
import { useAuth } from "../../auth/provider";
import { canEditNonRetail, canManage } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { today } from "../../domain/dates";
import { safeMessage } from "../../api/errors";
import { useClients, useResourceAction } from "../../api/resource-hooks";
import {
  recurringApi,
  useRecurringSchedules,
  type RecurringSchedule,
} from "../../api/recurring";
import { ListPage } from "../../layouts";

export default function RecurringInvoicesPage() {
  const navigate = useNavigate();
  const { store } = useAuth();
  const { context, organization, role } = useWorkspace();
  const toast = useOptionalToast();
  const currency = organization.currency;
  const canEdit = canEditNonRetail(role);
  const canDelete = canManage(role);

  const query = useRecurringSchedules();
  const clientsQuery = useClients();
  const action = useResourceAction();
  const [removing, setRemoving] = useState<RecurringSchedule | null>(null);

  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [title, setTitle] = useState("");
  const [frequency, setFrequency] = useState<"weekly" | "monthly" | "quarterly">(
    "monthly",
  );
  const [nextRunDate, setNextRunDate] = useState(String(today(organization)));
  const [desc, setDesc] = useState("Monthly Retainer");
  const [amount, setAmount] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const clients = clientsQuery.data ?? [];
  const rows = (query.data?.data ?? []).filter((row) => !row.archived_at);

  const columns = useMemo<ColumnDef<RecurringSchedule>[]>(
    () => [
      tableTextColumn({
        id: "title",
        header: "Schedule",
        accessorKey: "title",
      }),
      tableTextColumn({
        id: "client_name",
        header: "Client",
        accessorKey: "client_name",
      }),
      tableTokenColumn({
        id: "frequency",
        header: "Frequency",
        accessorKey: "frequency",
        cell: ({ row }) => (
          <Badge tone="neutral">{row.original.frequency}</Badge>
        ),
      }),
      tableTokenColumn({
        id: "next_run_date",
        header: "Next invoice",
        accessorKey: "next_run_date",
        cell: ({ row }) => <DateText value={row.original.next_run_date} />,
      }),
      tableAmountColumn({
        id: "amount",
        header: "Amount",
        cell: ({ row }) => {
          const total = row.original.lines_json.reduce(
            (sum, l) => sum + Math.round(l.quantity * l.unit_price_minor),
            0,
          );
          return <CurrencyAmount minor={total} currency={currency} />;
        },
      }),
      tableTokenColumn(
        {
          id: "actions",
          header: "",
          cell: ({ row }) => {
            const item = row.original;
            return (
              <div className="flex items-center justify-end gap-1">
                {canEdit && (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    pending={action.pending}
                    onClick={() => {
                      void (async () => {
                        let generatedId: number | null = null;
                        let refNo = "";
                        const ok = await action.run(
                          async () => {
                            const res = await recurringApi.generateNow(
                              store.api,
                              context,
                              item.id,
                            );
                            generatedId = res.document_id;
                            refNo = res.reference_no;
                          },
                          ["recurring-invoices", "documents"],
                          "",
                        );
                        if (ok && generatedId) {
                          toast?.notify({
                            tone: "success",
                            title: refNo ? `Draft ${refNo} created` : "Draft invoice created",
                          });
                          void navigate(`/org/${context.orgId}/invoices/${generatedId}`);
                        }
                      })();
                    }}
                  >
                    <Play size={12} aria-hidden="true" />
                    Create draft
                  </Button>
                )}
                {canDelete && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-label={`Archive ${item.title}`}
                    onClick={() => setRemoving(item)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </Button>
                )}
              </div>
            );
          },
        },
        "actions",
      ),
    ],
    [action, canDelete, canEdit, context, currency, navigate, store.api, toast],
  );

  async function handleCreate() {
    if (!clientId || !title.trim() || !desc.trim() || !amount || amount <= 0) {
      setFormError("Client, title, description, and amount > 0 are required.");
      return;
    }
    setFormError(null);
    const ok = await action.run(
      async () => {
        await recurringApi.create(store.api, context, {
          client_id: Number(clientId),
          title: title.trim(),
          frequency,
          next_run_date: nextRunDate,
          lines: [
            {
              description: desc.trim(),
              quantity: 1,
              unit_price_minor: amount,
            },
          ],
        });
      },
      ["recurring-invoices"],
      "",
    );
    if (!ok) {
      setFormError("Could not create recurring schedule.");
      return;
    }
    toast?.notify({ tone: "success", title: "Recurring schedule saved" });
    setTitle("");
    setAmount(null);
    setOpen(false);
  }

  return (
    <ListPage
      title="Recurring Invoices & Retainers"
      description="Define repeating billing schedules and issue draft invoices in one click."
      breadcrumbs={
        <Breadcrumbs
          bare
          items={[
            { label: "Invoices", href: `/org/${context.orgId}/invoices` },
            { label: "Recurring & Retainers" },
          ]}
        />
      }
      filters={
        <ListHeader
          icon={<Repeat />}
          objectLabel="Recurring & Retainers"
          title="All schedules"
          primaryAction={
            canEdit ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => setOpen(true)}
              >
                <Plus size={16} aria-hidden="true" />
                New schedule
              </Button>
            ) : undefined
          }
        />
      }
    >
      {query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <DataTable<RecurringSchedule>
          mode="client"
          label="Recurring schedules"
          itemLabel={["schedule", "schedules"]}
          columns={columns}
          data={rows}
          loading={query.isLoading}
          getRowId={(r) => String(r.id)}
        />
      )}

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="New recurring invoice schedule"
        description="Create a repeating retainer or maintenance billing schedule."
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              pending={action.pending}
              onClick={() => void handleCreate()}
            >
              <Repeat size={15} aria-hidden="true" />
              Save schedule
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {formError && <InlineAlert tone="error">{formError}</InlineAlert>}
          <FormField label="Client" required>
            <Select
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            >
              <option value="">Select client</option>
              {clients.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Schedule title" required>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Monthly Support Retainer"
            />
          </FormField>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Frequency">
              <Select
                value={frequency}
                onChange={(e) =>
                  setFrequency(
                    e.target.value as "weekly" | "monthly" | "quarterly",
                  )
                }
              >
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
              </Select>
            </FormField>
            <FormField label="Next run date">
              <Input
                type="date"
                value={nextRunDate}
                onChange={(e) => setNextRunDate(e.target.value)}
              />
            </FormField>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Line description" required>
              <Input value={desc} onChange={(e) => setDesc(e.target.value)} />
            </FormField>
            <FormField label="Amount" required>
              <MoneyInput
                currency={currency}
                value={amount}
                onChange={setAmount}
              />
            </FormField>
          </div>
        </div>
      </Dialog>

      {removing && (
        <ConfirmDialog
          open
          title={`Archive ${removing.title}?`}
          description="This stops the schedule from creating drafts. You can restore it in Cleanup. Previously generated invoices remain available."
          confirmLabel="Confirm archive"
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          onConfirm={async () => {
            const ok = await action.run(
              () => recurringApi.archive(store.api, context, removing.id),
              ["recurring-invoices"],
              "Schedule archived.",
            );
            if (ok) setRemoving(null);
          }}
        />
      )}
    </ListPage>
  );
}
