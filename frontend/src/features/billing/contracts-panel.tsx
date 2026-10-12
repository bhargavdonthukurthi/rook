import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Button,
  DataTable,
  InlineAlert,
  StatusBadge,
  MoneyText,
  DateText,
  ConfirmDialog,
  LoadingState,
  ErrorState,
} from "../../design-system";
import { FormSection } from "../../layouts";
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
    <FormSection
      title="Contracts"
      description="Schedule of Values, variations, retention and progress billing."
    >
      {editable && (
        <Button onClick={() => setEditing("new")}>Add contract</Button>
      )}
      {query.isPending ? (
        <LoadingState label="Loading contracts" />
      ) : query.isError ? (
        <ErrorState
          description={safeMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          {query.data.length === 0 && (
            <p>
              No contracts. Create a contract to manage SOV and progress claims.
            </p>
          )}
          {contractTotals(query.data).map((g) => (
            <p key={g.currency}>
              Original ({g.currency}):{" "}
              <MoneyText currency={g.currency} minor={g.original} /> · Approved
              variations: <MoneyText currency={g.currency} minor={g.changes} />{" "}
              · Revised: <MoneyText currency={g.currency} minor={g.revised} />
            </p>
          ))}
          {query.data.map((c) => (
            <ContractSection
              key={c.id}
              contract={c}
              edit={() => setEditing(c)}
            />
          ))}
        </>
      )}
      {editing && (
        <ContractDialog
          projectId={projectId}
          current={editing === "new" ? undefined : editing}
          close={() => setEditing(null)}
        />
      )}
    </FormSection>
  );
}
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
  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    perform: () => Promise<unknown>;
  } | null>(null);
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
      cell: ({ row }) => (
        <div className="page-actions">
          {editable && (
            <Button
              variant="ghost"
              disabled={action.pending}
              onClick={() => setItem(row.original)}
            >
              Edit SOV item
            </Button>
          )}
          {canManage(role) && (
            <Button
              variant="ghost"
              disabled={action.pending}
              onClick={() =>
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
                })
              }
            >
              Delete SOV item
            </Button>
          )}
        </div>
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
      cell: ({ row }) => (
        <div className="page-actions">
          {editable &&
            !["APPROVED", "CANCELLED"].includes(row.original.status) && (
              <Button variant="ghost" onClick={() => setChange(row.original)}>
                Edit change order
              </Button>
            )}
          {canManage(role) &&
            changeOrderTransitions(row.original.status).map((status) => (
              <Button
                variant="ghost"
                key={status}
                disabled={action.pending}
                onClick={() =>
                  setConfirm({
                    title: `Set change order ${status}`,
                    description: `Set ${row.original.change_order_number} to ${status}? Approved variations affect revised contract totals.`,
                    perform: () =>
                      billingApi.changeStatus(
                        store.api,
                        context,
                        c.id,
                        row.original.id,
                        status as ChangeOrderStatusPayload["status"],
                      ),
                  })
                }
              >
                {status === "SUBMITTED"
                  ? "Submit"
                  : status === "APPROVED"
                    ? "Approve"
                    : status === "REJECTED"
                      ? "Reject"
                      : status === "CANCELLED"
                        ? "Cancel"
                        : "Reopen"}{" "}
                change order
              </Button>
            ))}
          {canManage(role) && row.original.status !== "APPROVED" && (
            <Button
              variant="ghost"
              disabled={action.pending}
              onClick={() =>
                setConfirm({
                  title: "Delete change order",
                  description: `Delete ${row.original.change_order_number}?`,
                  perform: () =>
                    billingApi.deleteChange(
                      store.api,
                      context,
                      c.id,
                      row.original.id,
                    ),
                })
              }
            >
              Delete change order
            </Button>
          )}
        </div>
      ),
    },
  ];
  return (
    <FormSection title={`${c.contract_number} · ${c.title}`}>
      <div className="page-actions">
        <StatusBadge domain="contract" value={c.status} />
        <span>
          {c.billing_model.replaceAll("_", " ")} · {c.contract_type} ·{" "}
          {c.retention_percent}% retention
        </span>
        {editable && (
          <Button variant="secondary" onClick={edit}>
            Edit contract
          </Button>
        )}
        {canManage(role) && (
          <Button
            variant="ghost"
            disabled={action.pending}
            onClick={() =>
              setConfirm({
                title: "Delete contract",
                description: `Delete ${c.title}? All SOV and change orders will be deleted. Active billed invoices prevent deletion.`,
                perform: () =>
                  billingApi.deleteContract(store.api, context, c.id),
              })
            }
          >
            Delete contract
          </Button>
        )}
        {editable && modules.includes("invoices") && (
          <Button onClick={() => setClaim(true)}>Bill unbilled work</Button>
        )}
      </div>
      <p>
        Original:{" "}
        <MoneyText currency={c.currency} minor={c.original_value_minor} /> ·
        Approved changes:{" "}
        <MoneyText
          currency={c.currency}
          minor={c.approved_change_orders_minor}
        />{" "}
        · Revised:{" "}
        <MoneyText currency={c.currency} minor={c.revised_value_minor} />
      </p>
      <p>
        Start: <DateText value={c.start_date} /> · End:{" "}
        <DateText value={c.end_date} /> · Terms: {c.payment_terms} · Billing:{" "}
        {c.billing_frequency}
      </p>
      {c.notes && <p>{c.notes}</p>}
      {c.currency !== organization.currency && (
        <InlineAlert tone="warning">
          This contract is stored in {c.currency}; project source work is in{" "}
          {organization.currency}. Contract amounts keep their stored currency.
          No conversion is performed.
        </InlineAlert>
      )}
      <FormSection title="Schedule of Values">
        {editable && (
          <Button onClick={() => setItem("new")}>Add SOV item</Button>
        )}
        <DataTable
          mode="client"
          label={`SOV ${c.contract_number}`}
          data={items.data ?? []}
          columns={itemColumns}
          getRowId={(r) => String(r.id)}
          loading={items.isPending}
          error={items.isError ? safeMessage(items.error) : undefined}
          onRetry={() => void items.refetch()}
        />
        {items.data && (
          <p>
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
      </FormSection>
      <FormSection title="Change orders">
        {editable && (
          <Button onClick={() => setChange("new")}>Add change order</Button>
        )}
        <DataTable
          mode="client"
          label={`Change orders ${c.contract_number}`}
          data={changes.data ?? []}
          columns={changeColumns}
          getRowId={(r) => String(r.id)}
          loading={changes.isPending}
          error={changes.isError ? safeMessage(changes.error) : undefined}
          onRetry={() => void changes.refetch()}
        />
      </FormSection>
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
            if (!(await action.run(confirm.perform, billingResources)))
              throw Error("Change did not complete.");
            setConfirm(null);
          }}
        />
      )}
    </FormSection>
  );
}
