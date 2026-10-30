import { Link } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowDownToLine, History, Pencil, Trash2 } from "lucide-react";
import {
  DateText,
  RowActions,
  StatusBadge,
  type RowActionItem,
} from "../../design-system";
import type { GoodsHolding } from "../../api/goods";
import type { GoodsActions } from "./use-goods-dialogs";
import { daysHeld, daysHeldText, isStillHeld, quantityWithUnit } from "./model";

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">Not set</span>
    </>
  );
}

/** Columns shared by the Goods held list and the client record's Goods tab. */
export function goodsColumns({
  customerHref,
  today,
  showCustomer,
  canEdit,
  canCounter = canEdit,
  canManage,
  actions,
}: {
  /** Where a customer's name leads: their statement when customer accounts is on, else the client record. */
  customerHref: (clientId: number) => string;
  /** YYYY-MM-DD used for "days held". */
  today: string;
  showCustomer: boolean;
  /** Edit a holding (owner, admin, member). */
  canEdit: boolean;
  /** Release goods: the till does it too, so a cashier may. */
  canCounter?: boolean;
  canManage: boolean;
  actions: GoodsActions;
}): ColumnDef<GoodsHolding>[] {
  const columns: ColumnDef<GoodsHolding>[] = [
    {
      id: "ticket_ref",
      header: "Ticket",
      enableSorting: false,
      cell: ({ row }) => row.original.ticket_ref || <Unset />,
    },
  ];
  if (showCustomer)
    columns.push({
      id: "customer",
      header: "Customer",
      enableSorting: false,
      cell: ({ row }) => (
        <Link to={customerHref(row.original.client_id)}>
          {row.original.client_name}
        </Link>
      ),
    });
  columns.push(
    {
      id: "description",
      header: "Description",
      enableSorting: false,
      cell: ({ row }) => row.original.description,
    },
    {
      id: "entry_date",
      header: "Received",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    },
    {
      id: "quantity",
      header: "Qty received",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        quantityWithUnit(row.original.quantity_milli, row.original.unit),
    },
    {
      id: "released",
      header: "Released",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        quantityWithUnit(row.original.released_milli, row.original.unit),
    },
    {
      id: "held",
      header: "Still held",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <strong>
          {quantityWithUnit(row.original.held_milli, row.original.unit)}
        </strong>
      ),
    },
    {
      id: "status",
      header: "Status",
      enableSorting: false,
      cell: ({ row }) => (
        <StatusBadge domain="goods" value={row.original.status} />
      ),
    },
    {
      id: "days_held",
      header: "Days held",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const days = isStillHeld(row.original)
          ? daysHeld(row.original.entry_date, today)
          : undefined;
        return days === undefined ? <Unset /> : daysHeldText(days);
      },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const holding = row.original;
        const items: RowActionItem[] = [
          {
            label: "View releases",
            icon: <History />,
            onSelect: () => actions.view(holding),
          },
        ];
        if (canEdit)
          items.push({
            label: "Edit",
            icon: <Pencil />,
            onSelect: () => actions.edit(holding),
          });
        if (canManage)
          items.push({
            label: "Delete",
            icon: <Trash2 />,
            destructive: true,
            onSelect: () => actions.remove(holding),
          });
        return (
          <RowActions
            subject={holding.description}
            primary={
              canCounter && isStillHeld(holding)
                ? {
                    label: "Release",
                    icon: <ArrowDownToLine />,
                    onSelect: () => actions.release(holding),
                  }
                : undefined
            }
            items={items}
          />
        );
      },
    },
  );
  return columns;
}
