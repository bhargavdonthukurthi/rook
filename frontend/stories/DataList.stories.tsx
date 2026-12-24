import { useState } from "react";
import { FileText, Pencil, Trash2, Copy } from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import { Button, FilterField, Input } from "../src/design-system/controls";
import { Select } from "../src/design-system/select";
import { StatusBadge } from "../src/design-system/display";
import {
  DataTable,
  selectionColumn,
  type TableDensity,
} from "../src/design-system/data-table";
import { RowActions } from "../src/design-system/row-actions";
import { BulkActionBar } from "../src/design-system/bulk-action-bar";
import {
  FilterChips,
  ListHeader,
  type FilterChip,
} from "../src/design-system/list-header";
import { ListPage } from "../src/layouts";

type Invoice = {
  id: string;
  reference: string;
  client: string;
  status: "draft" | "approved" | "paid";
  total: string;
};
const invoices: Invoice[] = Array.from({ length: 40 }, (_, index) => ({
  id: String(index + 1),
  reference: `INV-${String(index + 1).padStart(4, "0")}`,
  client:
    ["Acme Ltd", "Birch & Co", "Cedar Works", "Delta Build"][index % 4] ?? "",
  status: (["draft", "approved", "paid"] as const)[index % 3] ?? "draft",
  total: `${(index + 1) * 125}.00`,
}));

function actionsColumn(): ColumnDef<Invoice> {
  return {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    enableSorting: false,
    enableHiding: false,
    meta: { align: "right" },
    cell: ({ row }) => (
      <RowActions
        subject={row.original.reference}
        primary={{ label: "Open", href: `/invoices/${row.original.id}` }}
        items={[
          { label: "Edit", icon: <Pencil />, onSelect: () => undefined },
          { label: "Duplicate", icon: <Copy />, onSelect: () => undefined },
          {
            label: "Delete",
            icon: <Trash2 />,
            destructive: true,
            onSelect: () => undefined,
          },
        ]}
      />
    ),
  };
}
const columns: ColumnDef<Invoice>[] = [
  {
    accessorKey: "reference",
    header: "Reference",
    meta: { mobileLabel: "Invoice" },
  },
  { accessorKey: "client", header: "Client" },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => (
      <StatusBadge domain="invoice" value={row.original.status} />
    ),
  },
  {
    accessorKey: "total",
    header: "Total",
    meta: { align: "right", mobileLabel: "Amount" },
  },
  actionsColumn(),
];

const meta = {
  title: "Data/List",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const frame = (children: React.ReactNode) => (
  <div className="page">{children}</div>
);

export const Default: Story = {
  render: () =>
    frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={invoices}
        columns={columns}
        getRowId={(row) => row.id}
        pageSize={10}
        resultCount
      />,
    ),
};

export const Embedded: Story = {
  render: () =>
    frame(
      <DataTable<Invoice>
        mode="client"
        variant="embedded"
        label="line items"
        data={invoices.slice(0, 4)}
        columns={columns.slice(0, 4)}
        getRowId={(row) => row.id}
      />,
    ),
};

export const Density: Story = {
  render: function DensityExample() {
    const [density, setDensity] = useState<TableDensity>("compact");
    return frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={invoices}
        columns={columns}
        getRowId={(row) => row.id}
        pageSize={8}
        density={density}
        onDensityChange={setDensity}
        showDensityToggle
      />,
    );
  },
};

export const StickyHeaderScroll: Story = {
  render: () =>
    frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={invoices}
        columns={columns}
        getRowId={(row) => row.id}
        pageSize={50}
        maxBodyHeight={320}
      />,
    ),
};

export const MobileCardMode: Story = {
  globals: { viewport: { value: "mobile1", isRotated: false } },
  render: () =>
    frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={invoices}
        columns={[selectionColumn<Invoice>((row) => row.reference), ...columns]}
        getRowId={(row) => row.id}
        pageSize={5}
      />,
    ),
};

export const FilteredEmpty: Story = {
  render: () =>
    frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={[]}
        columns={columns}
        getRowId={(row) => row.id}
        isFiltered
        onResetFilters={() => undefined}
      />,
    ),
};

export const FirstUseEmpty: Story = {
  render: () =>
    frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={[]}
        columns={columns}
        getRowId={(row) => row.id}
        emptyTitle="Create your first invoice"
        emptyDescription="Invoices you send to clients are listed here."
        emptyAction={<Button>New invoice</Button>}
      />,
    ),
};

export const LoadingAndError: Story = {
  render: () =>
    frame(
      <>
        <DataTable<Invoice>
          mode="client"
          label="invoices"
          data={[]}
          columns={columns}
          getRowId={(row) => row.id}
          loading
        />
        <DataTable<Invoice>
          mode="client"
          label="payments"
          data={[]}
          columns={columns}
          getRowId={(row) => row.id}
          error="The server did not respond."
          onRetry={() => undefined}
        />
      </>,
    ),
};

export const BulkSelection: Story = {
  render: function BulkExample() {
    const [selection, setSelection] = useState<RowSelectionState>({
      "1": true,
      "2": true,
    });
    return frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={invoices}
        columns={[selectionColumn<Invoice>((row) => row.reference), ...columns]}
        getRowId={(row) => row.id}
        pageSize={8}
        rowSelection={selection}
        onRowSelectionChange={setSelection}
        bulkActions={(ids) => (
          <>
            <Button variant="secondary">Send {ids.length}</Button>
            <Button variant="destructive">Void {ids.length}</Button>
          </>
        )}
      />,
    );
  },
};

export const BulkBarAlone: Story = {
  render: () =>
    frame(
      <BulkActionBar count={3} onClear={() => undefined}>
        <Button variant="secondary">Download</Button>
      </BulkActionBar>,
    ),
};

export const RowActionsWithDisabledReason: Story = {
  render: () =>
    frame(
      <RowActions
        subject="Alex Owner"
        primary={{ label: "Edit", onSelect: () => undefined }}
        items={[
          { label: "Reset password", onSelect: () => undefined },
          {
            label: "Remove member",
            destructive: true,
            disabled: true,
            disabledReason: "An organization needs at least one owner.",
            onSelect: () => undefined,
          },
        ]}
      />,
    ),
};

export const ListHeaderWithChips: Story = {
  render: function HeaderExample() {
    const [view, setView] = useState("all");
    const [removed, setRemoved] = useState<string[]>([]);
    const chips: FilterChip[] = [
      { id: "status", label: "Status: Approved" },
      { id: "client", label: "Client: Acme Ltd" },
    ]
      .filter((chip) => !removed.includes(chip.id))
      .map((chip) => ({
        ...chip,
        onRemove: () => setRemoved((ids) => [...ids, chip.id]),
      }));
    return (
      <ListPage
        title="Invoices"
        description="List-view header composed into the ListPage filters slot"
        filters={
          <ListHeader
            icon={<FileText />}
            objectLabel="Invoices"
            title={view === "all" ? "All invoices" : "Open invoices"}
            views={[
              { id: "all", label: "All invoices" },
              { id: "open", label: "Open" },
            ]}
            activeView={view}
            onViewChange={setView}
            primaryAction={<Button>New invoice</Button>}
            actions={<Button variant="secondary">Export</Button>}
            resultCount="40 items · Sorted by Reference (ascending)"
            chips={chips}
            onClearChips={() => setRemoved(["status", "client"])}
          />
        }
      >
        <DataTable<Invoice>
          mode="client"
          label="invoices"
          data={invoices}
          columns={columns}
          getRowId={(row) => row.id}
          pageSize={5}
        />
      </ListPage>
    );
  },
};

export const FilterChipsOnly: Story = {
  render: () =>
    frame(
      <FilterChips
        chips={[{ id: "a", label: "Status: Open", onRemove: () => undefined }]}
        onClearAll={() => undefined}
      />,
    ),
};

export const OperationalFiltersAndTableOptions: Story = {
  render: function OperationalExample() {
    const [status, setStatus] = useState("all");
    const [from, setFrom] = useState("");
    const chips: FilterChip[] = [
      ...(status !== "all"
        ? [{ id: "status", label: `Status: ${status}`, onRemove: () => setStatus("all") }]
        : []),
      ...(from
        ? [{ id: "from", label: `From: ${from}`, onRemove: () => setFrom("") }]
        : []),
    ];
    return frame(
      <DataTable<Invoice>
        mode="client"
        label="invoices"
        data={invoices}
        columns={columns}
        getRowId={(row) => row.id}
        pageSize={5}
        operational={{ userId: 1, orgId: 1, tableId: "story.operational" }}
        filterPanel={
          <FilterField label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="draft">Draft</option>
              <option value="approved">Issued</option>
              <option value="paid">Paid</option>
            </Select>
          </FilterField>
        }
        advancedFilters={
          <FilterField label="Issued from">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </FilterField>
        }
        advancedFiltersActive={Boolean(from)}
        filterChips={chips}
        onResetFilters={() => {
          setStatus("all");
          setFrom("");
        }}
      />,
    );
  },
};
