import { useState } from "react";
import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { Trash2 } from "lucide-react";
import {
  Button,
  buttonVariants,
  CurrencyAmount,
  DataTable,
  DetailGrid,
  InlineAlert,
  StatusBadge,
  MoneyText,
  DateText,
  ConfirmDialog,
  RelatedList,
  RowActions,
  tableAmountColumn,
  tableTextColumn,
  tableTokenColumn,
  type RowActionItem,
} from "../../design-system";
import { useWorkspace } from "../../app/workspace-context";
import { useAuth } from "../../auth/provider";
import { canManage, canSeeCost } from "../../auth/permissions";
import { useResourceAction } from "../../api/resource-hooks";
import { billingApi } from "../../api/billing";
import { safeMessage } from "../../api/errors";
import { sumMinor } from "../../domain/money";
import type { ChangeOrderStatusPayload } from "../../api/generated";
import {
  useContracts,
  useContractItems,
  useChangeOrders,
  useTradeRates,
  billingResources,
} from "./hooks";
import {
  contractBillingTotals,
  changeOrderTransitions,
  type Contract,
  type ContractItem,
  type ChangeOrder,
  type TradeRate,
} from "./model";
import {
  ContractDialog,
  ItemDialog,
  ChangeDialog,
  TradeRateDialog,
} from "./contract-dialogs";
import { ClaimDialog } from "./claim-dialog";
import "../projects/public";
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
              Client-issued contracts, Schedule of Values (SOV), variations, retention, and progress billing.
            </p>
            {query.data.length === 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  No contracts yet. Contracts are issued externally by your client (signed agreement, LPO, or LOA) — record the contract terms and Schedule of Values here, upload the signed PDF in Documents, and track progress via Payment Applications.
                </p>
                {editable && (
                  <Button size="sm" onClick={() => setEditing("new")}>
                    Add first contract
                  </Button>
                )}
              </div>
            )}
            {contractBillingTotals(query.data).map((g) => (
              <p key={g.currency}>
                Original ({g.currency}):{" "}
                <MoneyText currency={g.currency} minor={g.original} /> ·
                Approved variations:{" "}
                <MoneyText currency={g.currency} minor={g.changes} /> · Revised:{" "}
                <MoneyText currency={g.currency} minor={g.revised} /> · Billed:{" "}
                <MoneyText currency={g.currency} minor={g.billed} /> · Remaining
                to bill: <MoneyText currency={g.currency} minor={g.remaining} />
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
    changes = useChangeOrders(c.id),
    tradeRates = useTradeRates(c.id);
  const action = useResourceAction();
  const [item, setItem] = useState<ContractItem | "new" | null>(null),
    [change, setChange] = useState<ChangeOrder | "new" | null>(null),
    [tradeRate, setTradeRate] = useState<TradeRate | "new" | null>(null),
    [claim, setClaim] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const editable = role !== "viewer";
  const showCost = canSeeCost(role);
  const itemColumns: ColumnDef<ContractItem>[] = [
    tableTokenColumn({ accessorKey: "item_number", header: "Item" }, "reference"),
    tableTextColumn({ accessorKey: "description", header: "Description" }),
    tableAmountColumn({ accessorKey: "quantity", header: "Quantity" }),
    tableTokenColumn({ accessorKey: "unit_of_measure", header: "Unit" }),
    tableAmountColumn({
      accessorKey: "unit_rate_minor",
      header: "Unit rate",
      cell: ({ row }) => (
        <CurrencyAmount currency={c.currency} minor={row.original.unit_rate_minor} />
      ),
    }),
    tableAmountColumn({
      accessorKey: "total_amount_minor",
      header: "SOV total",
      cell: ({ row }) => (
        <CurrencyAmount
          currency={c.currency}
          minor={row.original.total_amount_minor}
        />
      ),
    }),
    tableAmountColumn({
      accessorKey: "progress_percent",
      header: "Progress %",
    }),
    tableAmountColumn({
      accessorKey: "billed_amount_minor",
      header: "Billed",
      cell: ({ row }) => (
        <CurrencyAmount
          currency={c.currency}
          minor={row.original.billed_amount_minor}
        />
      ),
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="contract_item" value={row.original.status} />
      ),
    }),
    tableTokenColumn(
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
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
                      label: "Archive",
                      icon: <Trash2 />,
                      destructive: true,
                      disabled: action.pending,
                      onSelect: () =>
                        setConfirm({
                          title: "Archive SOV item",
                          description: `Archive ${row.original.description}? Its billing history remains available.`,
                          perform: () =>
                            billingApi.archiveRecord(store.api, context, "items", row.original.id),
                        }),
                    },
                  ]
                : []
            }
          />
        ),
      },
      "actions",
    ),
  ];
  const changeColumns: ColumnDef<ChangeOrder>[] = [
    tableTokenColumn(
      { accessorKey: "change_order_number", header: "Number" },
      "reference",
    ),
    tableTextColumn({ accessorKey: "title", header: "Title" }),
    tableTextColumn({ accessorKey: "description", header: "Description" }),
    tableAmountColumn({
      accessorKey: "amount_minor",
      header: "Amount",
      cell: ({ row }) => (
        <CurrencyAmount currency={c.currency} minor={row.original.amount_minor} />
      ),
    }),
    ...(showCost
      ? [
          tableAmountColumn<ChangeOrder>({
            accessorKey: "budget_delta_minor",
            header: "Budget impact",
            cell: ({ row }) =>
              row.original.budget_delta_minor != null ? (
                <CurrencyAmount
                  currency={c.currency}
                  minor={row.original.budget_delta_minor}
                />
              ) : (
                "—"
              ),
          }),
        ]
      : []),
    tableAmountColumn({
      accessorKey: "time_extension_days",
      header: "Extension days",
    }),
    tableTokenColumn({
      accessorKey: "requested_date",
      header: "Requested",
      cell: ({ row }) => <DateText value={row.original.requested_date} />,
    }),
    tableTokenColumn({
      accessorKey: "approved_date",
      header: "Approved",
      cell: ({ row }) => <DateText value={row.original.approved_date} />,
    }),
    tableTokenColumn({
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge domain="change_order" value={row.original.status} />
      ),
    }),
    tableTokenColumn(
      {
        id: "actions",
        header: "Actions",
        enableSorting: false,
        cell: ({ row }) => {
        const order = row.original;
        const transitions: RowActionItem[] = canManage(role)
          ? changeOrderTransitions(order.status).map((status) => ({
              label:
                order.status === "APPROVED" && status === "CANCELLED"
                  ? "Cancel & reverse"
                  : (changeOrderVerb[status] ?? "Reopen"),
              disabled: action.pending,
              onSelect: () =>
                setConfirm({
                  title: `Set change order ${status}`,
                  description:
                    order.status === "APPROVED" && status === "CANCELLED"
                      ? `Cancel and reverse ${order.change_order_number}? This will subtract its contract and budget impact.`
                      : `Set ${order.change_order_number} to ${status}? Only APPROVED variations change contract and budget totals.`,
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
          canManage(role)
            ? [
                {
                  label: "Archive",
                  icon: <Trash2 />,
                  destructive: true,
                  disabled: action.pending,
                  onSelect: () =>
                    setConfirm({
                      title: "Archive change order",
                      description: `Archive ${order.change_order_number}? Its history remains available.`,
                      perform: () =>
                        billingApi.archiveRecord(store.api, context, "changes", order.id),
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
      "actions",
    ),
  ];
  return (
    <>
      <RelatedList title={`${c.contract_number} · ${c.title}`}>
        <div className="contract-summary">
          <StatusBadge domain="contract" value={c.status} />
          <span>
            {c.billing_model.replaceAll("_", " ")} · {c.contract_type} ·{" "}
            {c.retention_percent}% pre-VAT retention
            {c.billing_category === "LUMP_SUM"
              ? ` · Bills from ${c.lump_sum_billing_source}`
              : ""}
          </span>
          <div className="contract-summary-actions">
            {editable && (
              <Button variant="secondary" onClick={edit}>
                Edit contract
              </Button>
            )}
            {editable && modules.includes("payment_applications") && c.status !== "DRAFT" && (
              <Link
                to={`/org/${context.orgId}/payment-applications/new?contractId=${c.id}`}
                className={buttonVariants({ variant: "secondary" })}
              >
                New Payment Application
              </Link>
            )}
            {editable && modules.includes("invoices") && (
              <Button
                disabled={c.status === "DRAFT"}
                onClick={() => setClaim(true)}
              >
                Bill unbilled work
              </Button>
            )}
            {canManage(role) && (
              <RowActions
                subject={`contract ${c.contract_number}`}
                items={[
                  {
                    label: "Archive contract",
                    icon: <Trash2 />,
                    destructive: true,
                    disabled: action.pending,
                    onSelect: () =>
                      setConfirm({
                        title: "Archive contract",
                        description: `Archive ${c.title}? Its related records and billing history remain available.`,
                        perform: () =>
                          billingApi.archiveRecord(store.api, context, "contracts", c.id),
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
            {
              label: "Billed to date",
              value: (
                <MoneyText currency={c.currency} minor={c.billed_minor ?? 0} />
              ),
            },
            {
              label: "Remaining to bill",
              value: (
                <MoneyText
                  currency={c.currency}
                  minor={
                    c.remaining_minor ??
                    Math.max(0, c.revised_value_minor - (c.billed_minor ?? 0))
                  }
                />
              ),
            },
            { label: "Start date", value: <DateText value={c.start_date} /> },
            { label: "End date", value: <DateText value={c.end_date} /> },
            { label: "VAT %", value: `${c.tax_percent ?? 0}%` },
            ...(c.billing_category !== "LUMP_SUM"
              ? [
                  {
                    label: "Public holiday billing",
                    value: `${c.bill_unworked_public_holidays ? "Paid holidays included in monthly base" : "Worked days only"} · ${c.bill_worked_holiday_premium ? "Holiday premium rate enabled" : "Standard rate on holidays"}`,
                  },
                ]
              : []),
            ...(c.lpo_cap_minor != null
              ? [
                  {
                    label: "LPO cap",
                    value: <MoneyText currency={c.currency} minor={c.lpo_cap_minor} />,
                  },
                ]
              : []),
            ...(c.authorization_method
              ? [
                  {
                    label: "Authorization",
                    value: `${c.authorization_method}${c.authorization_ref ? ` · ${c.authorization_ref}` : ""}`,
                  },
                ]
              : []),
            { label: "Payment terms", value: c.payment_terms },
            { label: "Billing frequency", value: c.billing_frequency },
            { label: "Notes", value: c.notes },
          ]}
        />
        {c.status === "DRAFT" && (
          <InlineAlert tone="warning">
            Contract is DRAFT until signed or an LPO/LOA authorization is recorded on this project.
          </InlineAlert>
        )}
        {(c.billing_category === "DAILY" || c.billing_category === "MONTHLY") && (
          <InlineAlert tone="info">
            {c.billing_category} invoicing is disabled until Phase 3 rate calculations are released. You can still configure your trade rate card below.
          </InlineAlert>
        )}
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
        {c.approved_change_orders_minor !== 0 && c.billing_category === "LUMP_SUM" && (
          <InlineAlert tone="info">
            {c.lump_sum_billing_source === "SOV"
              ? "To bill approved variations under SOV, add or adjust a Schedule of Values line above up to the revised contract value."
              : "To bill approved variations under Milestones, add or adjust a milestone under the Milestones tab up to the revised contract value."}
          </InlineAlert>
        )}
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
      <RelatedList
        title={`${c.contract_number} · Trade rate card`}
        count={tradeRates.data?.length}
        flush
        onNew={editable ? () => setTradeRate("new") : undefined}
        newLabel="Add trade rate"
      >
        {(tradeRates.data?.length ?? 0) > 0 || c.billing_category !== "LUMP_SUM" ? (
          <DataTable<TradeRate>
            mode="client"
            variant="embedded"
            pageSize={10}
            label={`Trade rates ${c.contract_number}`}
            itemLabel={["trade rate", "trade rates"]}
            data={tradeRates.data ?? []}
            columns={[
              tableTextColumn({ accessorKey: "trade", header: "Trade" }),
              tableTokenColumn({ accessorKey: "billing_unit", header: "Unit" }),
              tableAmountColumn<TradeRate>({
                accessorKey: "normal_rate_minor",
                header: "Normal",
                cell: ({ row }) => (
                  <CurrencyAmount
                    currency={row.original.currency}
                    minor={row.original.normal_rate_minor}
                  />
                ),
              }),
              tableAmountColumn<TradeRate>({
                accessorKey: "overtime_rate_minor",
                header: "Overtime / hr",
                cell: ({ row }) => (
                  <CurrencyAmount
                    currency={row.original.currency}
                    minor={row.original.overtime_rate_minor}
                  />
                ),
              }),
              tableAmountColumn<TradeRate>({
                accessorKey: "holiday_rate_minor",
                header: "Holiday",
                cell: ({ row }) => (
                  <CurrencyAmount
                    currency={row.original.currency}
                    minor={row.original.holiday_rate_minor}
                  />
                ),
              }),
              tableTokenColumn<TradeRate>(
                {
                  id: "actions",
                  header: "Actions",
                  enableSorting: false,
                  cell: ({ row }) => (
                    <RowActions
                      subject={row.original.trade}
                      primary={
                        editable
                          ? { label: "Edit", onSelect: () => setTradeRate(row.original) }
                          : undefined
                      }
                      items={
                        canManage(role)
                          ? [
                              {
                                label: "Archive rate",
                                icon: <Trash2 />,
                                destructive: true,
                                onSelect: () =>
                                  setConfirm({
                                    title: "Archive trade rate",
                                    description: `Archive rate card for ${row.original.trade}?`,
                                    perform: () =>
                                      billingApi.deleteTradeRate(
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
                "actions",
              ),
            ]}
            getRowId={(r) => String(r.id)}
            loading={tradeRates.isPending}
            error={tradeRates.isError ? safeMessage(tradeRates.error) : undefined}
            onRetry={() => void tradeRates.refetch()}
            emptyTitle="No trade rates configured"
            emptyDescription="Add normal, overtime, and holiday selling rates per trade."
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Optional for lump-sum contracts; add trade rates only if variation work uses rate cards.
          </p>
        )}
      </RelatedList>
      {tradeRate && (
        <TradeRateDialog
          contract={c}
          current={tradeRate === "new" ? undefined : tradeRate}
          close={() => setTradeRate(null)}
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
