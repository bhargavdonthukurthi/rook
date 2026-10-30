import { Input } from "../../design-system";

/** What a sale line or invoice line needs from a picked price-book item. */
export type PickedItem = {
  id: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: string;
  price_minor: number;
  track_stock: boolean;
  /** Only present when the inventory module is on and the item is stock-tracked. */
  stock_on_hand_milli: number | null;
};

export type ItemPickerProps = {
  /** Accessible name, for example "Item description". */
  label: string;
  /** The line description text (free text is always allowed). */
  value: string;
  onTextChange: (text: string) => void;
  /** Called when the user picks (or scans) an item; the caller fills description, unit price and item_id. */
  onPick: (item: PickedItem) => void;
  disabled?: boolean;
};

/**
 * Interface owned by the price-book feature. This placeholder is a plain text field so other features can build against
 * the props; the price-book work replaces the body with a server-searched combobox (name, SKU, exact barcode).
 */
export function ItemPicker({
  label,
  value,
  onTextChange,
  disabled,
}: ItemPickerProps) {
  return (
    <Input
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onTextChange(event.target.value)}
    />
  );
}
