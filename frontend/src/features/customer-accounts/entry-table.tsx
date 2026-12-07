import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Link } from "react-router-dom";
import {
  Ban,
  ChevronDown,
  ChevronRight,
  MessageCircle,
  Printer,
  Truck,
} from "lucide-react";
import {
  Button,
  CurrencyAmount,
  DataTable,
  DateText,
  MoneyText,
  RowActions,
  StatusBadge,
  tableAmountColumn,
  tableColumnMeta,
  tableTextColumn,
  tableTokenColumn,
  type RowActionItem,
} from "../../design-system";
import type { AccountEntry, AccountLine } from "../../api/accounts";
import {
  coverageText,
  entryTypeKey,
  isSettleable,
  isVoid,
  methodLabel,
  quantityLabel,
  settlesText,
} from "./model";
import { openFromMenu } from "./menu-focus";
import type { ReceiptSize } from "./pdf-common";
import { entryDetails } from "./statement-pdf";
import "./entry-table.css";

/** An empty cell: a dash for the eye and "None" for a screen reader. The phone layout drops the whole cell. */
function Unset() {
  return (
    <span className="entry-unset">
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </span>
  );
}

/** One sale line with its coverage: covered lines marked paid, the partly covered line flagged, open lines plain. */
function LineRow({
  line,
  currency,
  settled,
}: {
  line: AccountLine;
  currency: string;
  settled: boolean;
}) {
  const word = settled ? coverageText(line) : "";
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2">
      <span>
        {line.description} <span className="text-secondary">x</span>{" "}
        {quantityLabel(line.quantity)} <span className="text-secondary">@</span>{" "}
        <MoneyText minor={line.unit_price_minor} currency={currency} />
      </span>
      <span>
        <MoneyText minor={line.amount_minor} currency={currency} />
        {line.coverage === "covered" && word && (
          <span className="text-secondary"> · {word}</span>
        )}
        {line.coverage === "partial" && word && (
          <strong>
            {" · "}
            {word} (<MoneyText minor={line.covered_minor} currency={currency} />{" "}
            of{" "}
            {/* Coverage walks what is owed for the line, tax included. */}
            <MoneyText
              minor={line.total_minor ?? line.amount_minor}
              currency={currency}
            />
            )
          </strong>
        )}
      </span>
    </li>
  );
}

function EntryDetails({
  entry,
  all,
  currency,
}: {
  entry: AccountEntry;
  all: readonly AccountEntry[];
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const voided = isVoid(entry);
  const settles = settlesText(entry, all);
  const showSettlement = isSettleable(entry) && !voided && entry.settlement;
  return (
    <div className={voided ? "line-through text-secondary" : undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge domain="account_entry" value={entryTypeKey(entry)} />
        {voided && <StatusBadge domain="account_entry" value="void" />}
        {showSettlement && (
          <>
            <StatusBadge
              domain="account_entry"
              value={entry.settlement ?? "open"}
            />
            {entry.overdue && (
              <StatusBadge domain="account_entry" value="overdue" />
            )}
          </>
        )}
        {entry.method && (
          <span className="text-secondary">{methodLabel(entry.method)}</span>
        )}
      </div>
      {showSettlement && (
        <p className="text-secondary">
          {entry.remaining_minor > 0 ? (
            <>
              <MoneyText minor={entry.remaining_minor} currency={currency} />{" "}
              remaining
            </>
          ) : (
            "Nothing remaining"
          )}
          {entry.due_date && (
            <>
              {" · due "}
              <DateText value={entry.due_date} />
            </>
          )}
        </p>
      )}
      {settles && <p>{settles}</p>}
      {entry.note && <p className="text-secondary">{entry.note}</p>}
      {voided && (
        <p className="text-secondary">
          Voided{entry.void_reason ? `: ${entry.void_reason}` : ""}
        </p>
      )}
      {entry.lines.length > 0 && (
        <div>
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronRight aria-hidden="true" />
            )}
            {entry.lines.length === 1
              ? "1 line"
              : `${entry.lines.length} lines`}
            <span className="sr-only">
              {open ? "Hide" : "Show"} lines of{" "}
              {entry.reference_no || entry.entry_type.toLowerCase()}
            </span>
          </Button>
          {open && (
            <ul className="field-stack" aria-label="Lines">
              {entry.lines.map((line, index) => (
                <LineRow
                  key={index}
                  line={line}
                  currency={currency}
                  settled={!voided && isSettleable(entry)}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The statement: one row per entry with running balance. Sales and opening balances show Paid / Partly paid / Open and
 * what remains, and expand to their lines; payments and returns say what they settled. Voided rows stay visible, struck
 * through, with the reason. Sorting is off on purpose: the order is the account's order, which the running balance follows.
 */
export function EntryTable({
  entries,
  currency,
  canManage,
  onVoid,
  onReceipt,
  onChallan,
  onWhatsApp,
  filters,
  isFiltered,
  onResetFilters,
  loading,
  error,
  onRetry,
  emptyAction,
  saleHref,
}: {
  entries: readonly AccountEntry[];
  currency: string;
  /** What the organization calls its sales tax ("GST", "VAT"); only used for an entry recorded with tax. */
  taxLabel?: string;
  canManage: boolean;
  onVoid: (entry: AccountEntry) => void;
  /** Whether and how to print a receipt for a row is decided by the page. */
  onReceipt: (entry: AccountEntry, size: ReceiptSize) => void;
  onChallan?: (entry: AccountEntry) => void;
  onWhatsApp?: (entry: AccountEntry) => void;
  filters?: ReactNode;
  isFiltered?: boolean;
  onResetFilters?: () => void;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  emptyAction?: ReactNode;
  saleHref?: (entryId: number) => string;
}) {
  const data = useMemo(() => [...entries], [entries]);
  // Stable between renders (the callbacks are read through a ref): a new cell function each render would remount every
  // cell, row menu buttons included, and a dialog opened from one could not give focus back to it.
  const latest = useRef({ onVoid, onReceipt, onChallan, onWhatsApp });
  useEffect(() => {
    latest.current = { onVoid, onReceipt, onChallan, onWhatsApp };
  });
  const columns = useMemo<ColumnDef<AccountEntry>[]>(() => {
    const hasReceipt = (entry: AccountEntry) =>
      !isVoid(entry) &&
      (entry.entry_type === "SALE" || entry.entry_type === "PAYMENT");
    return [
      tableTokenColumn({
        id: "date",
        header: "Date",
        enableSorting: false,
        accessorFn: (entry) => entry.entry_date,
        cell: ({ row }) => <DateText value={row.original.entry_date} />,
      }),
      tableTokenColumn(
        {
          id: "reference",
          header: "Ref",
          enableSorting: false,
          accessorFn: (entry) => entry.reference_no,
          cell: ({ row }) => {
            const ref = row.original.reference_no;
            if (!ref) return <Unset />;
            if (saleHref && row.original.entry_type === "SALE") {
              return <Link to={saleHref(row.original.id)}>{ref}</Link>;
            }
            return ref;
          },
        },
        "reference",
      ),
      tableTextColumn({
        id: "details",
        header: "Details",
        enableSorting: false,
        accessorFn: (entry) => entryDetails(entry, entries),
        cell: ({ row }) => (
          <EntryDetails
            entry={row.original}
            all={entries}
            currency={currency}
          />
        ),
      }),
      tableAmountColumn({
        id: "debit",
        header: "Bill amount",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.direction === "DEBIT" ? (
            <span
              className={
                isVoid(row.original) ? "line-through text-secondary" : undefined
              }
            >
              <CurrencyAmount
                minor={row.original.amount_minor}
                currency={currency}
              />
            </span>
          ) : (
            <Unset />
          ),
      }),
      tableAmountColumn({
        id: "credit",
        header: "Paid or returned",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.direction === "CREDIT" ? (
            <span
              className={
                isVoid(row.original) ? "line-through text-secondary" : undefined
              }
            >
              <CurrencyAmount
                minor={row.original.amount_minor}
                currency={currency}
                sign="−"
              />
            </span>
          ) : (
            <Unset />
          ),
      }),
      tableAmountColumn({
        id: "balance",
        header: "Balance owed",
        enableSorting: false,
        meta: { mobileLabel: "Balance owed" },
        cell: ({ row }) => {
          const balance = row.original.running_balance_minor;
          if (isVoid(row.original)) return <span>Void</span>;
          if (balance === null) return <Unset />;
          // A negative running balance is money the customer has put in ahead of what they owe: credit.
          return balance < 0 ? (
            <span className="inline-flex flex-col items-end">
              <CurrencyAmount minor={-balance} currency={currency} />
              <span className="text-secondary text-xs">credit</span>
            </span>
          ) : (
            <CurrencyAmount minor={balance} currency={currency} />
          );
        },
      }),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: tableColumnMeta("actions"),
        cell: ({ row }) => {
          const entry = row.original;
          const receipt = hasReceipt(entry);
          const isSale = entry.entry_type === "SALE" && !isVoid(entry);
          const items: RowActionItem[] = [];
          if (canManage && !isVoid(entry)) {
            if (isSale && latest.current.onChallan)
              items.push({
                label: "Delivery Challan (PDF)",
                icon: <Truck />,
                onSelect: () => latest.current.onChallan?.(entry),
              });
            if (latest.current.onWhatsApp)
              items.push({
                label: "Share via WhatsApp",
                icon: <MessageCircle />,
                onSelect: () => latest.current.onWhatsApp?.(entry),
              });
            items.push({
              label: "Void",
              icon: <Ban />,
              destructive: true,
              // Opens once the menu has closed, and gives focus back to the menu's button when the dialog closes.
              onSelect: () => openFromMenu(() => latest.current.onVoid(entry)),
            });
          }
          if (!receipt && items.length === 0) return null;
          return (
            <RowActions
              subject={entry.reference_no || `entry ${entry.id}`}
              primary={
                receipt
                  ? {
                      label: "Receipt",
                      icon: <Printer />,
                      onSelect: () => latest.current.onReceipt(entry, "a4"),
                    }
                  : undefined
              }
              items={items}
            />
          );
        },
      },
    ];
  }, [entries, currency, canManage, saleHref]);
  return (
    <div className="entry-table">
      <DataTable
        mode="client"
        pageSize={50}
        label="Statement entries"
        itemLabel={["entry", "entries"]}
        data={data}
        columns={columns}
        getRowId={(entry) => String(entry.id)}
        filters={filters}
        isFiltered={isFiltered}
        onResetFilters={onResetFilters}
        resultCount
        emptyTitle="No entries yet"
        emptyDescription="Sales, payments and returns will appear here."
        emptyAction={emptyAction}
        loading={loading}
        error={error}
        onRetry={onRetry}
      />
    </div>
  );
}
