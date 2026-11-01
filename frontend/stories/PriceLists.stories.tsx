import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../src/design-system";
import { ToastProvider, useToast } from "../src/design-system/toast";
import {
  PriceCell,
  PriceGridProvider,
} from "../src/features/price-book/price-grid";
import { withEdit, type PriceEdit } from "../src/features/price-book/price-model";
import type { PriceListItemRow } from "../src/api/price-lists";

const row: PriceListItemRow = {
  item_id: 1,
  name: "Basmati rice 5 kg",
  sku: "RICE-5",
  barcode: null,
  unit: "bag",
  category: "Groceries",
  archived_at: null,
  base_price_minor: 12500,
  price_minor: 11000,
  effective_price_minor: 11000,
  source: "list",
};

const meta = {
  title: "Price book/Price grid cell",
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <ToastProvider>
        <Story />
      </ToastProvider>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** The cell as the grid renders it. `edits` is what the person has typed and not saved yet. */
function Cell({
  stored,
  editable = true,
  start,
}: {
  stored: number | null;
  editable?: boolean;
  start?: number | null;
}) {
  const item = { ...row, price_minor: stored };
  const [edits, setEdits] = useState<ReadonlyMap<number, PriceEdit>>(
    start === undefined ? new Map() : withEdit(new Map(), item, start),
  );
  return (
    <PriceGridProvider
      value={{
        edits,
        editable,
        currency: "KWD",
        setPrice: (target, minor) =>
          setEdits((previous) => withEdit(previous, target, minor)),
      }}
    >
      <PriceCell row={item} />
    </PriceGridProvider>
  );
}

export const WithPrice: Story = { render: () => <Cell stored={11000} /> };
export const UsesBasePrice: Story = {
  name: "Empty (uses base price)",
  render: () => <Cell stored={null} />,
};
export const Changed: Story = {
  name: "Changed, not saved",
  render: () => <Cell stored={11000} start={10000} />,
};
export const ReadOnly: Story = {
  name: "Read-only (viewer or archived list)",
  render: () => <Cell stored={11000} editable={false} />,
};
export const ReadOnlyBasePrice: Story = {
  render: () => <Cell stored={null} editable={false} />,
};

function UndoToast() {
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      onClick={() =>
        toast.notify({
          tone: "success",
          title: "Basmati rice 5 kg archived.",
          duration: 8000,
          action: { label: "Undo", onSelect: () => undefined },
        })
      }
    >
      Archive an item
    </Button>
  );
}
export const ToastWithUndo: Story = {
  name: "Toast with an Undo action",
  render: () => <UndoToast />,
};
