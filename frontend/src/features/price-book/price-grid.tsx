import { createContext, useContext, useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Undo2 } from "lucide-react";
import { MoneyInput, MoneyText, RowActions } from "../../design-system";
import type { PriceListItemRow } from "../../api/price-lists";
import {
  differenceText,
  percentDifference,
  shownPrice,
  type PriceEdits,
} from "./price-model";
import "./price-lists.css";

/**
 * Everything the grid cells need that changes while a person types. The columns are built once and read this context, so
 * typing in a price never remounts its input (a new column definition per render would).
 */
export type PriceGridState = {
  edits: PriceEdits;
  /** False for viewers and for an archived list: prices are shown as text. */
  editable: boolean;
  currency: string;
  setPrice: (row: PriceListItemRow, minor: number | null) => void;
};
const PriceGridContext = createContext<PriceGridState | null>(null);
export const PriceGridProvider = PriceGridContext.Provider;
function usePriceGrid(): PriceGridState {
  const value = useContext(PriceGridContext);
  if (!value) throw new Error("PriceGridProvider is required");
  return value;
}

function Unset({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden="true">{"—"}</span>
      <span className="sr-only">{label}</span>
    </>
  );
}

/**
 * The "This list's price" cell: a money field (empty = "Uses base price") that records an unsaved change, or plain
 * text when the list cannot be edited. A changed row says so in words as well as by its highlight.
 */
export function PriceCell({ row }: { row: PriceListItemRow }) {
  const { edits, editable, currency, setPrice } = usePriceGrid();
  const value = shownPrice(row, edits);
  const changed = edits.has(row.item_id);
  if (!editable)
    return value === null ? (
      <span className="text-muted">Uses base price</span>
    ) : (
      <MoneyText minor={value} currency={currency} />
    );
  return (
    <div className="price-cell" data-changed={changed || undefined}>
      <MoneyInput
        aria-label={`Price in this list for ${row.name}`}
        currency={currency}
        value={value}
        placeholder="Uses base price"
        onChange={(minor) => setPrice(row, minor)}
      />
      {changed && <span className="price-cell-flag">Changed</span>}
    </div>
  );
}

function DifferenceCell({ row }: { row: PriceListItemRow }) {
  const { edits } = usePriceGrid();
  const percent = percentDifference(
    row.base_price_minor,
    shownPrice(row, edits),
  );
  return percent === null ? (
    <Unset label="No difference: uses the base price" />
  ) : (
    differenceText(percent)
  );
}

function RowMenu({ row }: { row: PriceListItemRow }) {
  const { edits, editable, setPrice } = usePriceGrid();
  if (!editable || shownPrice(row, edits) === null) return null;
  return (
    <RowActions
      subject={row.name}
      items={[
        {
          label: "Reset to base price",
          icon: <Undo2 />,
          onSelect: () => setPrice(row, null),
        },
      ]}
    />
  );
}

/** The grid's columns. Stable across renders on purpose; see `PriceGridState`. */
export function usePriceGridColumns(): ColumnDef<PriceListItemRow>[] {
  return useMemo(
    () => [
      {
        id: "name",
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div>
              <span className="font-medium">{item.name}</span>
              {item.sku && (
                <span className="text-secondary block">{item.sku}</span>
              )}
            </div>
          );
        },
      },
      {
        id: "category",
        header: "Category",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.category || <Unset label="No category" />,
      },
      {
        id: "base",
        header: "Base price",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => <BaseCell row={row.original} />,
      },
      {
        id: "price",
        header: "This list's price",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => <PriceCell row={row.original} />,
      },
      {
        id: "difference",
        header: "Difference vs base",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => <DifferenceCell row={row.original} />,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { align: "right" },
        cell: ({ row }) => <RowMenu row={row.original} />,
      },
    ],
    [],
  );
}

function BaseCell({ row }: { row: PriceListItemRow }) {
  const { currency } = usePriceGrid();
  return <MoneyText minor={row.base_price_minor} currency={currency} />;
}
