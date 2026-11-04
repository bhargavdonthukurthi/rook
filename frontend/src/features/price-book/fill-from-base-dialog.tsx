import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  Dialog,
  Button,
  ErrorState,
  FormErrorSummary,
  LoadingState,
  MoneyText,
  RHFField,
  RHFSelect,
} from "../../design-system";
import { safeMessage } from "../../api/errors";
import {
  PRICE_FILL_ROW_LIMIT,
  usePriceListAllItems,
  type PriceListItemParams,
  type PriceListItemRow,
} from "../../api/price-lists";
import { formatNumber } from "../../domain/number-format";
import {
  fillPrice,
  parsePercentBasisPoints,
  roundingChoices,
  type FillDirection,
  type RoundingUnit,
} from "./price-model";

const fillFormSchema = z.object({
  direction: z.enum(["minus", "plus"]),
  percent: z
    .string()
    .refine(
      (value) => parsePercentBasisPoints(value) !== null,
      "Enter a percentage above 0, such as 10 or 2.5",
    ),
  rounding: z.enum(["0", "1", "5", "10"]),
});
type FillForm = z.infer<typeof fillFormSchema>;

const directionOptions = [
  { value: "minus", label: "minus" },
  { value: "plus", label: "plus" },
] as const;
const roundingOptions = roundingChoices.map((choice) => ({
  value: choice.value,
  label: choice.label,
}));
const PREVIEW_ROWS = 5;

export type FilledPrice = { row: PriceListItemRow; price: number };

/**
 * "Set prices to base price minus/plus x %", with optional rounding, applied to every row that matches the grid's current
 * search and filters (not only the visible page). It shows the first rows as a preview and hands the new prices back as
 * unsaved changes; nothing is sent until the person chooses Save changes on the price list.
 */
export function FillFromBaseDialog({
  listId,
  filter,
  currency,
  close,
  onApply,
}: {
  listId: number;
  filter: Omit<PriceListItemParams, "limit" | "offset">;
  currency: string;
  close: () => void;
  onApply: (prices: FilledPrice[]) => void;
}) {
  const all = usePriceListAllItems(listId, filter);
  const form = useForm<FillForm>({
    resolver: zodResolver(fillFormSchema),
    defaultValues: { direction: "minus", percent: "", rounding: "0" },
  });
  const [direction, percent, rounding] = form.watch([
    "direction",
    "percent",
    "rounding",
  ]);
  const basisPoints = parsePercentBasisPoints(percent);
  const rows = useMemo(() => all.data?.rows ?? [], [all.data]);
  const filled = useMemo<FilledPrice[]>(
    () =>
      basisPoints === null
        ? []
        : rows.map((row) => ({
            row,
            price: fillPrice(row.base_price_minor, {
              direction: direction as FillDirection,
              basisPoints,
              roundTo: Number(rounding) as RoundingUnit,
              currency,
            }),
          })),
    [rows, basisPoints, direction, rounding, currency],
  );
  const preview = filled.slice(0, PREVIEW_ROWS);
  const columns = useMemo<ColumnDef<FilledPrice>[]>(
    () => [
      {
        id: "item",
        header: "Item",
        enableSorting: false,
        cell: ({ row }) => row.original.row.name,
      },
      {
        id: "base",
        header: "Base price",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText
            minor={row.original.row.base_price_minor}
            currency={currency}
          />
        ),
      },
      {
        id: "new",
        header: "New price",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => (
          <MoneyText minor={row.original.price} currency={currency} />
        ),
      },
    ],
    [currency],
  );
  const count = all.data?.total ?? 0;
  const blocked = all.data?.truncated === true;

  return (
    <Dialog
      open
      size="md"
      title="Fill from base price"
      description="Set a price for every item that matches your current search and filters. The new prices are not saved until you choose Save changes."
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={
              all.isPending || all.isError || blocked || count === 0
            }
            onClick={() => {
              void form.handleSubmit(() => {
                onApply(filled);
                close();
              })();
            }}
          >
            {`Apply to ${formatNumber(count)} ${count === 1 ? "item" : "items"}`}
          </Button>
        </>
      }
    >
      <div className="field-stack">
        {form.formState.submitCount > 0 && (
          <FormErrorSummary
            errors={form.formState.errors}
            getLabel={(path) => (path === "percent" ? "Percentage" : path)}
          />
        )}
        <p className="price-preview-note">Set prices to the base price</p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <RHFSelect
            control={form.control}
            name="direction"
            label="Change"
            options={directionOptions}
          />
          <RHFField
            control={form.control}
            name="percent"
            label="Percentage (%)"
            required
            inputProps={{ inputMode: "decimal", autoComplete: "off" }}
          />
          <RHFSelect
            control={form.control}
            name="rounding"
            label="Rounding"
            options={roundingOptions}
          />
        </div>
        {all.isPending && <LoadingState label="Reading the matching items" rows={2} />}
        {all.isError && (
          <ErrorState
            title="Could not read the items"
            description={safeMessage(all.error)}
            onRetry={() => void all.refetch()}
          />
        )}
        {blocked && (
          <ErrorState
            title="Too many items"
            description={`${formatNumber(all.data?.total ?? 0)} items match. Narrow the search or choose a category to work on at most ${formatNumber(PRICE_FILL_ROW_LIMIT)} at a time.`}
          />
        )}
        {all.data && !blocked && (
          <p aria-live="polite">
            {count === 0
              ? "No items match your current search and filters."
              : `Applies to ${formatNumber(count)} ${count === 1 ? "item" : "items"} matching your current search and filters.`}
          </p>
        )}
        {preview.length > 0 && (
          <DataTable
            mode="client"
            variant="embedded"
            label="Preview of new prices"
            itemLabel={["item", "items"]}
            data={preview}
            columns={columns}
            getRowId={(row) => String(row.row.item_id)}
            pageSize={PREVIEW_ROWS}
            mobileCards={false}
          />
        )}
      </div>
    </Dialog>
  );
}
