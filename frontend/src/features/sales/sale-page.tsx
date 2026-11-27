import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Banknote,
  Ban,
  ChevronDown,
  Printer,
  ShoppingCart,
  UserRound,
} from "lucide-react";
import {
  Badge,
  Breadcrumbs,
  Button,
  buttonVariants,
  DataTable,
  DateText,
  DetailGrid,
  DetailPanel,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ErrorState,
  HighlightsPanel,
  InlineAlert,
  LoadingState,
  MoneyText,
  RelatedList,
  StatusBadge,
  type HighlightField,
} from "../../design-system";
import { DetailPage, RecordPage } from "../../layouts";
import type { AccountLine } from "../../api/accounts";
import { ApiError, safeMessage } from "../../api/errors";
import {
  useSale,
  type SaleDetail,
  type SettledBy,
} from "../../api/sales";
import { canManage, canUseCounter } from "../../auth/permissions";
import { useWorkspace } from "../../app/workspace-context";
import { formatTaxRate } from "../../domain/sales-tax";
import {
  entryTaxView,
  methodLabel,
  pdfTaxOf,
  PaymentDialog,
  quantityLabel,
  VoidDialog,
  type EntryTaxView,
} from "../customer-accounts/public";
import {
  extractNoteTag,
  hasReceipt,
  isOverdue,
  isVoidSale,
  lineCoverageLabel,
  saleEntry,
} from "./model";
import { useSaleReceipt } from "./use-sale-receipt";
import "./sales.css";

type Dialog = "payment" | "void";

export default function SalePage() {
  const { entryId } = useParams();
  const { context } = useWorkspace();
  return (
    <SaleRecord
      key={JSON.stringify([
        context.sessionKey,
        context.userId,
        context.generation,
        context.orgId,
        entryId,
      ])}
      id={Number(entryId)}
    />
  );
}

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
  );
}

/** `taxed`: the sale was recorded with tax, so each line says what rate it carried and how much tax that was. */
function lineColumns(
  currency: string,
  voided: boolean,
  taxed: boolean,
): ColumnDef<AccountLine>[] {
  return [
    {
      id: "item",
      header: "Item",
      enableSorting: false,
      cell: ({ row }) => {
        const line = row.original;
        const meta: string[] = [];
        if (line.sku && !line.description.includes(line.sku))
          meta.push(`SKU ${line.sku}`);
        if (line.hsn_code && !line.description.includes(`[HSN ${line.hsn_code}]`))
          meta.push(`HSN ${line.hsn_code}`);
        return meta.length > 0 ? (
          <span>
            {line.description}{" "}
            <span className="text-secondary">({meta.join(" · ")})</span>
          </span>
        ) : (
          line.description
        );
      },
    },
    {
      id: "quantity",
      header: "Quantity",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const qty = quantityLabel(row.original.quantity);
        return row.original.unit ? `${qty} ${row.original.unit}` : qty;
      },
    },
    {
      id: "price",
      header: "Unit price",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.unit_price_minor} currency={currency} />
      ),
    },
    {
      id: "amount",
      header: "Amount",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <MoneyText minor={row.original.amount_minor} currency={currency} />
      ),
    },
    ...(taxed
      ? [
          {
            id: "tax",
            header: "Tax",
            enableSorting: false,
            meta: { align: "right" },
            cell: ({ row }) =>
              typeof row.original.tax_rate === "number" ? (
                <span>
                  <span className="text-secondary">
                    {formatTaxRate(row.original.tax_rate)}
                    {" · "}
                  </span>
                  <MoneyText
                    minor={row.original.tax_minor ?? 0}
                    currency={currency}
                  />
                </span>
              ) : (
                <Unset />
              ),
          } satisfies ColumnDef<AccountLine>,
        ]
      : []),
    {
      id: "payment",
      header: "Payment",
      enableSorting: false,
      cell: ({ row }) =>
        voided ? (
          <Unset />
        ) : row.original.coverage === "partial" ? (
          <span>
            {lineCoverageLabel(row.original)} (
            <MoneyText
              minor={row.original.covered_minor}
              currency={currency}
            />{" "}
            of{" "}
            {/* Coverage walks what is owed for the line: the tax is part of it when prices exclude it. */}
            <MoneyText
              minor={row.original.total_minor ?? row.original.amount_minor}
              currency={currency}
            />
            )
          </span>
        ) : (
          lineCoverageLabel(row.original)
        ),
    },
  ];
}

function paidByColumns(
  statement: string,
  currency: string,
  onPaymentReceipt?: (settled: SettledBy) => void,
): ColumnDef<SettledBy>[] {
  return [
    {
      id: "payment",
      header: "Payment",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="sales-paid-by-ref">
          <Link
            to={`${statement}?from=${row.original.entry_date}&to=${row.original.entry_date}`}
          >
            {row.original.reference_no || `Payment ${row.original.id}`}
          </Link>
          {row.original.is_linked && <Badge>Paid with the sale</Badge>}
        </span>
      ),
    },
    {
      id: "date",
      header: "Date",
      enableSorting: false,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    },
    {
      id: "method",
      header: "Method",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.method ? methodLabel(row.original.method) : <Unset />,
    },
    {
      id: "applied",
      header: "Paid on this bill",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => (
        <span>
          <MoneyText minor={row.original.amount_minor} currency={currency} />
          {row.original.payment_amount_minor !== row.original.amount_minor && (
            <span className="text-secondary">
              {" of "}
              <MoneyText
                minor={row.original.payment_amount_minor}
                currency={currency}
              />
            </span>
          )}
        </span>
      ),
    },
    ...(onPaymentReceipt
      ? [
          {
            id: "receipt",
            header: () => <span className="sr-only">Receipt</span>,
            enableSorting: false,
            meta: { align: "right" as const },
            cell: ({ row }) => (
              <Button
                variant="ghost"
                size="xs"
                aria-label={`Receipt ${row.original.reference_no || row.original.id}`}
                onClick={() => onPaymentReceipt(row.original)}
              >
                <Printer aria-hidden="true" />
                Receipt
              </Button>
            ),
          } satisfies ColumnDef<SettledBy>,
        ]
      : []),
  ];
}

/** One sale: who bought what, what was paid, by which payments, and what is still owed. */
function SaleRecord({ id }: { id: number }) {
  const { context, organization, role } = useWorkspace();
  // Recording a payment is counter work (a cashier too); voiding stays with owners and admins.
  const canEdit = canUseCounter(role);
  const manager = canManage(role);
  const base = `/org/${context.orgId}`;
  const query = useSale(id);
  const receipt = useSaleReceipt();
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const crumbs = (current: string) => (
    <Breadcrumbs
      bare
      items={[{ label: "Sales", href: `${base}/sales` }, { label: current }]}
    />
  );
  if (query.isPending)
    return (
      <DetailPage title="Sale" breadcrumbs={crumbs("Sale")}>
        <LoadingState label="Loading sale" />
      </DetailPage>
    );
  if (query.isError || !query.data) {
    const missing =
      query.error instanceof ApiError && query.error.status === 404;
    return (
      <DetailPage title="Sale unavailable" breadcrumbs={crumbs("Sale")}>
        <ErrorState
          title={missing ? "Sale not found" : "Could not load this sale"}
          description={
            missing
              ? "This sale does not exist or is no longer available in this organization."
              : safeMessage(query.error)
          }
          onRetry={() => void query.refetch()}
          action={
            <Link
              to={`${base}/sales`}
              className={buttonVariants({ variant: "secondary" })}
            >
              Back to Sales
            </Link>
          }
        />
      </DetailPage>
    );
  }

  const sale: SaleDetail = query.data;
  const currency = sale.currency || organization.currency;
  const voided = isVoidSale(sale);
  const title = sale.reference_no || `Sale ${sale.id}`;
  const customer = sale.client_name || `Customer ${sale.client_id}`;
  const statement = `${base}/customer_accounts/${sale.client_id}`;
  // The menu closes before a dialog opens: opening in the same tick leaves pointer-events: none on the body (Radix).
  const later = (next: Dialog) => window.setTimeout(() => setDialog(next), 0);
  const canReceipt = hasReceipt(sale);
  const canPay = canEdit && !voided && sale.remaining_minor > 0;
  const money = (minor: number) => (
    <MoneyText minor={minor} currency={currency} />
  );
  // Only a sale recorded with tax shows it; every other sale is shown exactly as before.
  const taxView: EntryTaxView | null = entryTaxView(sale);
  const taxLabel = sale.tax?.label || pdfTaxOf(organization).label;
  const outlet = sale.outlet?.trim() || extractNoteTag(sale.note, "Outlet");
  const salesperson =
    sale.salesperson?.trim() || extractNoteTag(sale.note, "Salesperson");
  const vehicle = sale.vehicle?.trim() || extractNoteTag(sale.note, "Vehicle");
  const paymentReference =
    sale.payment_reference?.trim() || extractNoteTag(sale.note, "Ref");

  const fields: HighlightField[] = [
    {
      label: "Customer",
      value: <Link to={statement}>{customer}</Link>,
    },
    { label: "Sale date", value: <DateText value={sale.entry_date} /> },
    {
      label: "Due date",
      value: sale.due_date ? <DateText value={sale.due_date} /> : undefined,
    },
    ...(outlet
      ? [{ label: "Outlet / Location", value: outlet }]
      : []),
    ...(salesperson
      ? [{ label: "Salesperson", value: salesperson }]
      : []),
    ...(vehicle
      ? [{ label: "Vehicle", value: vehicle }]
      : []),
    ...(paymentReference
      ? [{ label: "Payment reference", value: paymentReference }]
      : []),
    { label: "Bill amount", value: money(sale.amount_minor) },
    { label: "Paid", value: voided ? undefined : money(sale.settled_minor) },
    {
      label: "Balance",
      value: voided ? undefined : money(sale.remaining_minor),
    },
    {
      label: "Paid with the sale",
      value:
        sale.is_cash_sale && sale.method ? methodLabel(sale.method) : undefined,
    },
  ];

  return (
    <RecordPage
      breadcrumbs={crumbs(title)}
      highlights={
        <HighlightsPanel
          icon={<ShoppingCart />}
          objectLabel="Sale"
          title={title}
          status={
            <>
              <StatusBadge domain="sale" value={sale.status} />
              {isOverdue(sale) && <StatusBadge domain="sale" value="overdue" />}
            </>
          }
          fields={fields}
          actions={
            <>
              {canPay && (
                <Button onClick={() => setDialog("payment")}>
                  <Banknote aria-hidden="true" />
                  Record payment
                </Button>
              )}
              {canReceipt && (
                <Button
                  variant="secondary"
                  pending={receipt.pending}
                  onClick={() => void receipt.showSale(sale, "a5")}
                >
                  <Printer aria-hidden="true" />
                  Receipt
                </Button>
              )}
              <Link
                to={statement}
                className={buttonVariants({ variant: "secondary" })}
              >
                <UserRound aria-hidden="true" />
                Customer statement
              </Link>
            </>
          }
          overflow={
            canReceipt || (manager && !voided) ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary">
                    More actions
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {canReceipt && (
                    <DropdownMenuItem
                      onSelect={() => void receipt.showSale(sale, "a4")}
                    >
                      Receipt (A4)
                    </DropdownMenuItem>
                  )}
                  {manager && !voided && (
                    <DropdownMenuItem onSelect={() => later("void")}>
                      <Ban aria-hidden="true" />
                      Void sale
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : undefined
          }
        />
      }
    >
      {receipt.view}
      {voided && (
        <InlineAlert tone="warning" title="This sale is void">
          It no longer counts towards sales, stock or the customer&apos;s
          balance.
          {sale.void?.reason ? ` Reason: ${sale.void.reason}` : ""}
        </InlineAlert>
      )}
      <DetailPanel title="Items" count={sale.lines.length}>
        {sale.lines.length > 0 ? (
          <DataTable
            mode="client"
            variant="embedded"
            label="Sale items"
            data={sale.lines}
            columns={lineColumns(currency, voided, taxView !== null)}
            getRowId={(line) =>
              `${line.item_id ?? "free"}:${line.description}:${line.unit_price_minor}:${line.quantity}`
            }
          />
        ) : (
          <p className="text-secondary">
            This sale was recorded as a total, without item lines.
            {sale.note ? ` Note: ${sale.note}` : ""}
          </p>
        )}
      </DetailPanel>
      <RelatedList
        title="Paid by"
        count={voided ? undefined : sale.settled_by.length}
        state={voided || sale.settled_by.length === 0 ? "empty" : "ready"}
        emptyText={
          voided
            ? "This sale is void, so no payment counts towards it."
            : "Nothing has been paid on this bill yet."
        }
        flush
      >
        <DataTable
          mode="client"
          variant="embedded"
          label="Payments on this sale"
          data={sale.settled_by}
          columns={paidByColumns(
            statement,
            currency,
            voided ? undefined : (settled) => void receipt.showPayment(sale, settled),
          )}
          getRowId={(payment) => String(payment.id)}
        />
      </RelatedList>
      <DetailPanel title="Totals">
        <DetailGrid
          aria-label="Sale totals"
          items={[
            ...(taxView
              ? [
                  { label: "Subtotal", value: money(taxView.subtotalMinor) },
                  ...(taxView.breakdown.length > 0
                    ? taxView.breakdown.map((row) => ({
                        label: `${taxLabel} ${formatTaxRate(row.rate)}${taxView.inclusive ? " (included)" : ""}`,
                        value: money(row.tax_minor),
                      }))
                    : [{ label: taxLabel, value: money(taxView.taxMinor) }]),
                ]
              : []),
            { label: "Bill amount", value: money(sale.amount_minor) },
            {
              label: "Paid",
              value: voided ? undefined : money(sale.settled_minor),
            },
            {
              label: "Balance",
              value: voided ? undefined : money(sale.remaining_minor),
            },
          ]}
        />
      </DetailPanel>
      {dialog === "payment" && (
        <PaymentDialog
          clientId={sale.client_id}
          clientName={customer}
          close={() => setDialog(null)}
        />
      )}
      {dialog === "void" && (
        <VoidDialog entry={saleEntry(sale)} close={() => setDialog(null)} />
      )}
    </RecordPage>
  );
}
