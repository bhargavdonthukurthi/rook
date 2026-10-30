import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  Clock,
  HandCoins,
  PackageCheck,
  UsersRound,
} from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Combobox,
  FormField,
  MoneyText,
  QuantityInput,
  SummaryStrip,
  SummaryTile,
  buttonVariants,
  type ComboboxOption,
} from "../src/design-system";

// Shared inputs and totals the retail screens introduced: quantity entry, the clickable summary tiles and the searchable
// dropdown with many options, with Create and with a server search. Light/dark is switched with the toolbar (global "theme").
const meta = {
  title: "Retail/Inputs and totals",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/* ---- QuantityInput --------------------------------------------------------------------------------------------- */

function QuantityDemo({
  initial = null,
  unit,
  allowNegative,
  disabled,
  invalid,
  hint = "Up to three decimals. Stored in thousandths.",
}: {
  initial?: number | null;
  unit?: string;
  allowNegative?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  hint?: string;
}) {
  const [value, setValue] = useState<number | null>(initial);
  return (
    <div className="field-stack">
      <FormField
        label="Quantity"
        hint={hint}
        error={invalid ? "Enter a quantity greater than zero." : undefined}
      >
        <QuantityInput
          value={value}
          onChange={setValue}
          unit={unit}
          allowNegative={allowNegative}
          disabled={disabled}
          invalid={invalid}
          placeholder="0"
        />
      </FormField>
      <p role="status">
        Stored value: {value === null ? "empty" : `${value} thousandths`}
      </p>
    </div>
  );
}

export const QuantityEmpty: Story = { render: () => <QuantityDemo /> };
export const QuantityWithUnit: Story = {
  name: "Quantity with a unit",
  render: () => <QuantityDemo initial={12500} unit="kg" />,
};
export const QuantityWholePieces: Story = {
  name: "Quantity, whole pieces",
  render: () => <QuantityDemo initial={3000} unit="pcs" />,
};
export const QuantityNegativeAllowed: Story = {
  name: "Quantity, negative allowed (stock removal)",
  render: () => (
    <QuantityDemo
      initial={-2500}
      unit="bag"
      allowNegative
      hint="A minus sign takes stock out."
    />
  ),
};
export const QuantityInvalid: Story = {
  render: () => <QuantityDemo unit="kg" invalid />,
};
export const QuantityDisabled: Story = {
  render: () => <QuantityDemo initial={4000} unit="box" disabled />,
};

/* ---- SummaryStrip and SummaryTile ----------------------------------------------------------------------------- */

const tones = ["info", "success", "neutral", "warning", "danger"] as const;

export const SummaryTones: Story = {
  name: "Summary strip, every tone",
  render: () => (
    <SummaryStrip label="Account totals">
      {tones.map((tone, index) => (
        <SummaryTile
          key={tone}
          label={`Tone ${tone}`}
          icon={[HandCoins, PackageCheck, UsersRound, Clock, AlertTriangle][index]!}
          tone={tone}
          value={<MoneyText minor={(index + 1) * 123450} currency="INR" />}
          scope="Across all customers"
        />
      ))}
    </SummaryStrip>
  ),
};

export const SummaryLoading: Story = {
  name: "Summary strip, loading",
  render: () => (
    <SummaryStrip label="Account totals">
      <SummaryTile label="Total owed" icon={HandCoins} tone="info" pending value={0} scope="" />
      <SummaryTile label="Customers owing" icon={UsersRound} pending value={0} scope="" />
      <SummaryTile label="Overdue" icon={Clock} tone="danger" pending value={0} scope="" />
    </SummaryStrip>
  ),
};

/** Tiles that filter the list below them: the whole tile is one toggle button that reports its state. */
function FilterTilesDemo() {
  const [pressed, setPressed] = useState<"low" | "negative" | null>("low");
  const toggle = (next: "low" | "negative") =>
    setPressed((current) => (current === next ? null : next));
  return (
    <div className="field-stack">
      <SummaryStrip label="Stock summary">
        <SummaryTile
          label="Tracked items"
          icon={Boxes}
          tone="info"
          value={21}
          scope="Items with stock tracking on"
        />
        <SummaryTile
          label="Low stock"
          icon={AlertTriangle}
          tone="warning"
          value={3}
          scope="At or below the reorder level"
          pressed={pressed === "low"}
          onSelect={() => toggle("low")}
          selectLabel="Show only low stock items"
        />
        <SummaryTile
          label="Negative stock"
          icon={AlertTriangle}
          tone="danger"
          value={0}
          scope="Sold or removed more than recorded"
          pressed={pressed === "negative"}
          onSelect={() => toggle("negative")}
        />
      </SummaryStrip>
      <p role="status">
        {pressed === null
          ? "Showing every tracked item."
          : pressed === "low"
            ? "Showing only low stock items."
            : "Showing only items with negative stock."}
      </p>
    </div>
  );
}
export const SummaryClickableFilters: Story = {
  name: "Summary strip, clickable tiles (pressed state)",
  render: () => <FilterTilesDemo />,
};

/* ---- Combobox: many options, Create, server search ------------------------------------------------------------ */

const products: ComboboxOption[] = Array.from({ length: 600 }, (_, index) => {
  const number = String(index + 1).padStart(3, "0");
  return {
    value: String(index + 1),
    label: `Product ${number}`,
    description: `SKU ITM-${number}`,
  };
});

function ManyDemo({ creatable }: { creatable?: boolean }) {
  const [value, setValue] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  return (
    <div className="field-stack">
      <FormField
        label="Product"
        hint="600 products: the list shows the first 200 matches, so keep typing, for example 417."
      >
        <Combobox
          placeholder="Search products by name or SKU"
          options={products}
          value={value}
          onValueChange={setValue}
          onCreate={creatable ? setCreated : undefined}
          clearable
        />
      </FormField>
      <p role="status">Selected id: {value ?? "none"}</p>
      {created && <p role="status">Create requested for: {created}</p>}
    </div>
  );
}
export const ComboboxManyOptions: Story = {
  name: "Dropdown, 600 options",
  render: () => <ManyDemo />,
};
export const ComboboxManyWithCreate: Story = {
  name: "Dropdown, 600 options with Create",
  render: () => <ManyDemo creatable />,
};

/** What a server-searched dropdown looks like (the customer box): options arrive late, are not filtered here, and a hint says there are more. */
const customers = Array.from({ length: 180 }, (_, index) => ({
  value: String(index + 1),
  label: `Customer ${String(index + 1).padStart(3, "0")}`,
  description: `+91 98000 ${String(10000 + index)} · Owes ₹${(index * 37) % 900}.00`,
}));
const SERVER_LIMIT = 20;

function ServerSearchDemo({ none }: { none?: boolean }) {
  const [typed, setTyped] = useState("");
  const [value, setValue] = useState<string | null>(null);
  // The answer to the text it was asked for; "loading" is simply that the answer is not for the text on screen yet.
  const [answer, setAnswer] = useState<{
    for: string | null;
    options: ComboboxOption[];
    total: number;
  }>({ for: null, options: [], total: 0 });
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const needle = typed.trim().toLowerCase();
      const matches = none
        ? []
        : customers.filter((row) => row.label.toLowerCase().includes(needle));
      setAnswer({
        for: typed,
        options: matches.slice(0, SERVER_LIMIT),
        total: matches.length,
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [typed, none]);
  return (
    <FormField
      label="Customer"
      hint="The list is searched on a server: it answers after a short pause."
    >
      <Combobox
        placeholder="Search customers by name or phone"
        options={answer.options}
        value={value}
        onValueChange={setValue}
        filterOptions={false}
        onQueryChange={setTyped}
        loading={answer.for !== typed}
        footerText={
          answer.total > answer.options.length
            ? `Showing the first ${answer.options.length} of ${answer.total} customers. Keep typing to narrow the list.`
            : undefined
        }
        emptyText={none ? "No customers yet" : "No customers match"}
        emptyAction={
          none ? (
            <a
              className={buttonVariants({ variant: "secondary", size: "sm" })}
              href="#clients"
            >
              Add a customer
            </a>
          ) : undefined
        }
      />
    </FormField>
  );
}
export const ComboboxServerSearch: Story = {
  name: "Dropdown, searched on a server",
  render: () => <ServerSearchDemo />,
};
export const ComboboxServerSearchNoRecords: Story = {
  name: "Dropdown, searched on a server, nothing to find yet",
  render: () => <ServerSearchDemo none />,
};
