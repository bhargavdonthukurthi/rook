import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import {
  Button,
  DataTable,
  DetailGrid,
  InlineAlert,
  StatusBadge,
  MoneyText,
  DateText,
  ConfirmDialog,
  RelatedList,
  RowActions,
  type RowActionItem,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { billingApi } from "../../api/billing";
import { safeMessage } from "../../api/errors";
import { sumMinor } from "../../domain/money";
import type { ChangeOrderStatusPayload } from "../../api/generated";
import {
  useContracts,
  useContractItems,
  useChangeOrders,
  billingResources,
} from "./hooks";
import {
  contractTotals,
  changeOrderTransitions,
  type Contract,
  type ContractItem,
  type ChangeOrder,
} from "./model";
import { ContractDialog, ItemDialog, ChangeDialog } from "./contract-dialogs";
import { ClaimDialog } from "./claim-dialog";
import "../projects/projects.css";
export function ContractsPanel({ projectId }: { projectId: number }) {
  const { role, context } = useWorkspace();
  return (
    <ContractsContent
      key={JSON.stringify([context, projectId])}
      projectId={projectId}
      editable={role !== "viewer"}
    />
  );
}
function ContractsContent({
  projectId,
  editable,
}: {
  projectId: number;
  editable: boolean;
}) {
  const query = useContracts(projectId);
  const [editing, setEditing] = useState<Contract | "new" | null>(null);
  return (
    <div className="project-tab-panel">
      <RelatedList
        title="Contracts"
        state={query.isPending ? "loading" : query.isError ? "error" : "ready"}
        errorText={query.isError ? safeMessage(query.error) : undefined}
        onRetry={() => void query.refetch()}
        onNew={editable ? () => setEditing("new") : undefined}
        newLabel="Add contract"
      >
        {query.data && (
          <>
            <p className="text-secondary">
              Schedule of Values, variations, retention and progress billing.
            </p>
            {query.data.length === 0 && (
              <p>
                No contracts. Create a contract to manage SOV and progress
                claims.
              </p>
            )}
            {contractTotals(query.data).map((g) => (
              <p key={g.currency}>
                Original ({g.currency}):{" "}
                <MoneyText currency={g.currency} minor={g.original} /> ·
                Approved variations:{" "}
                <MoneyText currency={g.currency} minor={g.changes} /> · Revised:{" "}
                <MoneyText currency={g.currency} minor={g.revised} />
              </p>
            ))}
          </>
        )}
      </RelatedList>
      {query.data?.map((c) => (
        <ContractSection key={c.id} contract={c} edit={() => setEditing(c)} />
      ))}
      {editing && (
        <ContractDialog
          projectId={projectId}
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}
    </div>
  );
}
type ConfirmRequest = {
  title: string;
  description: string;
  perform: () => Promise<unknown>;
};
const changeOrderVerb: Record<string, string> = {
  SUBMITTED: "Submit",
  APPROVED: "Approve",
  REJECTED: "Reject",
  CANCELLED: "Cancel change order",
};
function ContractSection({
  contract: c,
  edit,
}: {
  contract: Contract;
  edit: () => void;
}) {
  const { store } = useAuth();
  const { context, role, modules, organization } = useWorkspace();
  const items = useContractItems(c.id),
    changes = useChangeOrders(c.id);
  const action = useResourceAction();
  const [item, setItem] = useState<ContractItem | "new" | null>(null),
    [change, setChange] = useState<ChangeOrder | "new" | null>(null),
    [claim, setClaim] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const editable = role !== "viewer";
  const itemColumns: ColumnDef<ContractItem>[] = [
    { accessorKey: "item_number", header: "Item" },
    { accessorKey: "description", header: "Description" },
    { accessorKey: "quantity", header: "Quantity", meta: { align: "right" } },
    { accessorKey: "unit_of_measure", header: "Unit" },
    {
      accessorKey: "unit_rate_minor",
      header: "Unit rate",
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText currency={c.currency} minor={row.original.unit_rate_minor} />
      ),
    },
    {
      accessorKey: "total_amount_minor",
      header: "SOV total",
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText
          currency={c.currency}
          minor={row.original.total_amount_minor}
        />
      ),
    },
    {
      accessorKey: "progress_percent",
      header: "Progress %",
      meta: { align: "right" },
    },
    {
      accessorKey: "billed_amount_minor",
      header: "Billed",
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText
          currency={c.currency}
          minor={row.original.billed_amount_minor}
        />
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="contract_item" value={row.original.status} />
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <RowActions
          subject={`SOV item ${row.original.item_number || row.original.description}`}
          primary={
            editable
              ? {
                  label: "Edit",
                  disabled: action.pending,
                  onSelect: () => setItem(row.original),
                }
              : undefined
          }
          items={
            canManage(role)
              ? [
                  {
                    label: "Delete",
                    icon: <Trash2 />,
                    destructive: true,
                    disabled: action.pending,
                    onSelect: () =>
                      setConfirm({
                        title: "Delete SOV item",
                        description: `Delete ${row.original.description}? The server rejects deletion of billed items.`,
                        perform: () =>
                          billingApi.deleteItem(
                            store.api,
                            context,
                            c.id,
                            row.original.id,
                          ),
                      }),
                  },
                ]
              : []
          }
        />
      ),
    },
  ];
  const changeColumns: ColumnDef<ChangeOrder>[] = [
    { accessorKey: "change_order_number", header: "Number" },
    { accessorKey: "title", header: "Title" },
    { accessorKey: "description", header: "Description" },
    {
      accessorKey: "amount_minor",
      header: "Amount",
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText currency={c.currency} minor={row.original.amount_minor} />
      ),
    },
    {
      accessorKey: "time_extension_days",
      header: "Extension days",
      meta: { align: "right" },
    },
    {
      accessorKey: "requested_date",
      header: "Requested",
      cell: ({ row }) => <DateText value={row.original.requested_date} />,
    },
    {
      accessorKey: "approved_date",
      header: "Approved",
      cell: ({ row }) => <DateText value={row.original.approved_date} />,
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="change_order" value={row.original.status} />
      ),
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const order = row.original;
        const transitions: RowActionItem[] = canManage(role)
          ? changeOrderTransitions(order.status).map((status) => ({
              label: changeOrderVerb[status] ?? "Reopen",
              disabled: action.pending,
              onSelect: () =>
                setConfirm({
                  title: `Set change order ${status}`,
                  description: `Set ${order.change_order_number} to ${status}? Approved variations affect revised contract totals.`,
                  perform: () =>
                    billingApi.changeStatus(
                      store.api,
                      context,
                      c.id,
                      order.id,
                      status as ChangeOrderStatusPayload["status"],
                    ),
                }),
            }))
          : [];
        const removal: RowActionItem[] =
          canManage(role) && order.status !== "APPROVED"
            ? [
                {
                  label: "Delete",
                  icon: <Trash2 />,
                  destructive: true,
                  disabled: action.pending,
                  onSelect: () =>
                    setConfirm({
                      title: "Delete change order",
                      description: `Delete ${order.change_order_number}?`,
                      perform: () =>
                        billingApi.deleteChange(
                          store.api,
                          context,
                          c.id,
                          order.id,
                        ),
                    }),
                },
              ]
            : [];
        return (
          <RowActions
            subject={`change order ${order.change_order_number}`}
            primary={
              editable && !["APPROVED", "CANCELLED"].includes(order.status)
                ? { label: "Edit", onSelect: () => setChange(order) }
                : undefined
            }
            items={[...transitions, ...removal]}
          />
        );
      },
    },
  ];
  return (
    <>
      <RelatedList title={`${c.contract_number} · ${c.title}`}>
        <div className="contract-summary">
          <StatusBadge domain="contract" value={c.status} />
          <span>
            {c.billing_model.replaceAll("_", " ")} · {c.contract_type} ·{" "}
            {c.retention_percent}% retention
          </span>
          <div className="contract-summary-actions">
            {editable && (
              <Button variant="secondary" onClick={edit}>
                Edit contract
              </Button>
            )}
            {editable && modules.includes("invoices") && (
              <Button onClick={() => setClaim(true)}>Bill unbilled work</Button>
            )}
            {canManage(role) && (
              <RowActions
                subject={`contract ${c.contract_number}`}
                items={[
                  {
                    label: "Delete contract",
                    icon: <Trash2 />,
                    destructive: true,
                    disabled: action.pending,
                    onSelect: () =>
                      setConfirm({
                        title: "Delete contract",
                        description: `Delete ${c.title}? All SOV and change orders will be deleted. Active billed invoices prevent deletion.`,
                        perform: () =>
                          billingApi.deleteContract(store.api, context, c.id),
                      }),
                  },
                ]}
              />
            )}
          </div>
        </div>
        <DetailGrid
          aria-label={`Contract ${c.contract_number} terms`}
          items={[
            {
              label: "Original value",
              value: (
                <MoneyText
                  currency={c.currency}
                  minor={c.original_value_minor}
                />
              ),
            },
            {
              label: "Approved changes",
              value: (
                <MoneyText
                  currency={c.currency}
                  minor={c.approved_change_orders_minor}
                />
              ),
            },
            {
              label: "Revised value",
              value: (
                <MoneyText
                  currency={c.currency}
                  minor={c.revised_value_minor}
                />
              ),
            },
            { label: "Start date", value: <DateText value={c.start_date} /> },
            { label: "End date", value: <DateText value={c.end_date} /> },
            { label: "Payment terms", value: c.payment_terms },
            { label: "Billing frequency", value: c.billing_frequency },
            { label: "Notes", value: c.notes },
          ]}
        />
        {c.currency !== organization.currency && (
          <InlineAlert tone="warning">
            This contract is stored in {c.currency}; project source work is in{" "}
            {organization.currency}. Contract amounts keep their stored
            currency. No conversion is performed.
          </InlineAlert>
        )}
      </RelatedList>
      <RelatedList
        title={`${c.contract_number} · Schedule of Values`}
        count={items.data?.length}
        flush
        onNew={editable ? () => setItem("new") : undefined}
        newLabel="Add SOV item"
      >
        <div className="sticky-first-column">
          <DataTable
            mode="client"
            variant="embedded"
            pageSize={10}
            label={`SOV ${c.contract_number}`}
            itemLabel={["SOV item", "SOV items"]}
            data={items.data ?? []}
            columns={itemColumns}
            getRowId={(r) => String(r.id)}
            loading={items.isPending}
            error={items.isError ? safeMessage(items.error) : undefined}
            onRetry={() => void items.refetch()}
            emptyTitle="No SOV items yet"
            emptyDescription="Add items to build the schedule of values for progress claims."
          />
        </div>
        {items.data && (
          <p className="table-total-line">
            Total SOV allocated:{" "}
            <MoneyText
              currency={c.currency}
              minor={sumMinor(items.data.map((r) => r.total_amount_minor))}
            />{" "}
            · Billed to date:{" "}
            <MoneyText
              currency={c.currency}
              minor={sumMinor(items.data.map((r) => r.billed_amount_minor))}
            />
          </p>
        )}
      </RelatedList>
      <RelatedList
        title={`${c.contract_number} · Change orders`}
        count={changes.data?.length}
        flush
        onNew={editable ? () => setChange("new") : undefined}
        newLabel="Add change order"
      >
        <div className="sticky-first-column">
          <DataTable
            mode="client"
            variant="embedded"
            pageSize={10}
            label={`Change orders ${c.contract_number}`}
            itemLabel={["change order", "change orders"]}
            data={changes.data ?? []}
            columns={changeColumns}
            getRowId={(r) => String(r.id)}
            loading={changes.isPending}
            error={changes.isError ? safeMessage(changes.error) : undefined}
            onRetry={() => void changes.refetch()}
            emptyTitle="No change orders yet"
            emptyDescription="Variations to the contract value and time appear here."
          />
        </div>
      </RelatedList>
      {action.error && <InlineAlert tone="error">{action.error}</InlineAlert>}
      {item && (
        <ItemDialog
          contract={c}
          current={item === "new" ? undefined : item}
          close={() => setItem(null)}
        />
      )}
      {change && (
        <ChangeDialog
          contract={c}
          current={change === "new" ? undefined : change}
          close={() => setChange(null)}
        />
      )}
      {claim && <ClaimDialog contract={c} close={() => setClaim(false)} />}
      {confirm && (
        <ConfirmDialog
          open
          title={confirm.title}
          description={confirm.description}
          confirmLabel="Confirm change"
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          onConfirm={async () => {
            let failure = "";
            const ok = await action.run(async () => {
              try {
                await confirm.perform();
              } catch (error) {
                failure = safeMessage(error);
                throw error;
              }
            }, billingResources);
            if (!ok) throw new Error(failure || "Change did not complete.");
            setConfirm(null);
          }}
        />
      )}
    </>
  );
}
