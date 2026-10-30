import { useMemo, useState, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Ban, ChevronDown, ChevronRight, Printer } from "lucide-react";
import {
  Button,
  DataTable,
  DateText,
  MoneyText,
  RowActions,
  StatusBadge,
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
import { entryDetails } from "./statement-pdf";

function Unset() {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">None</span>
    </>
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
        {quantityLabel(line.quantity)}{" "}
        <span className="text-secondary">@</span>{" "}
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
            of <MoneyText minor={line.amount_minor} currency={currency} />)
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
              {open ? "Hide lines" : "Show lines"} of{" "}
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
  filters,
  isFiltered,
  onResetFilters,
  loading,
  error,
  onRetry,
  emptyAction,
}: {
  entries: readonly AccountEntry[];
  currency: string;
  canManage: boolean;
  onVoid: (entry: AccountEntry) => void;
  /** Whether and how to print a receipt for a row is decided by the page. */
  onReceipt: (entry: AccountEntry, size: "a5" | "a4") => void;
  filters?: ReactNode;
  isFiltered?: boolean;
  onResetFilters?: () => void;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  emptyAction?: ReactNode;
}) {
  const data = useMemo(() => [...entries], [entries]);
  const hasReceipt = (entry: AccountEntry) =>
    !isVoid(entry) &&
    (entry.entry_type === "PAYMENT" ||
      (entry.entry_type === "SALE" &&
        entry.related_entry_id !== null &&
        entries.some(
          (other) =>
            other.id === entry.related_entry_id &&
            other.entry_type === "PAYMENT" &&
            !isVoid(other),
        )));
  const columns: ColumnDef<AccountEntry>[] = [
    {
      id: "date",
      header: "Date",
      enableSorting: false,
      accessorFn: (entry) => entry.entry_date,
      cell: ({ row }) => <DateText value={row.original.entry_date} />,
    },
    {
      id: "reference",
      header: "Ref",
      enableSorting: false,
      accessorFn: (entry) => entry.reference_no,
      cell: ({ row }) => row.original.reference_no || <Unset />,
    },
    {
      id: "details",
      header: "Details",
      enableSorting: false,
      accessorFn: (entry) => entryDetails(entry, entries),
      cell: ({ row }) => (
        <EntryDetails entry={row.original} all={entries} currency={currency} />
      ),
    },
    {
      id: "debit",
      header: "Debit",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        row.original.direction === "DEBIT" ? (
          <span
            className={
              isVoid(row.original) ? "line-through text-secondary" : undefined
            }
          >
            <MoneyText minor={row.original.amount_minor} currency={currency} />
          </span>
        ) : (
          <Unset />
        ),
    },
    {
      id: "credit",
      header: "Credit",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        row.original.direction === "CREDIT" ? (
          <span
            className={
              isVoid(row.original) ? "line-through text-secondary" : undefined
            }
          >
            <MoneyText minor={row.original.amount_minor} currency={currency} />
          </span>
        ) : (
          <Unset />
        ),
    },
    {
      id: "balance",
      header: "Balance",
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) =>
        isVoid(row.original) || row.original.running_balance_minor === null ? (
          <Unset />
        ) : (
          <MoneyText
            minor={row.original.running_balance_minor}
            currency={currency}
          />
        ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const entry = row.original;
        const receipt = hasReceipt(entry);
        const items: RowActionItem[] = [];
        if (receipt)
          items.push({
            label: "Receipt (A4)",
            icon: <Printer />,
            onSelect: () => onReceipt(entry, "a4"),
          });
        if (canManage && !isVoid(entry))
          items.push({
            label: "Void",
            icon: <Ban />,
            destructive: true,
            // Open the dialog after the modal kebab menu has fully closed (Radix leaves pointer-events: none).
            onSelect: () => window.setTimeout(() => onVoid(entry), 0),
          });
        if (!receipt && items.length === 0) return null;
        return (
          <RowActions
            subject={entry.reference_no || `entry ${entry.id}`}
            primary={
              receipt
                ? {
                    label: "Receipt",
                    icon: <Printer />,
                    onSelect: () => onReceipt(entry, "a5"),
                  }
                : undefined
            }
            items={items}
          />
        );
      },
    },
  ];
  return (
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
  );
}
