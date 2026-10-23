import { useState } from "react";
import {
  Settings,
  ReceiptText,
  ArrowDownLeft,
  LockKeyhole,
} from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  InlineAlert,
  Button,
  buttonVariants,
  IconButton,
  Input,
  Textarea,
  Select,
  FormField,
  DateField,
  Dialog,
  ConfirmDialog,
  StatusBadge,
  statusRegistry,
  MoneyText,
  EmptyState,
  ErrorState,
  LoadingState,
  DataTable,
  selectionColumn,
  DetailPanel,
  StatCard,
  type DataTableState,
} from "../src/design-system";
import {
  AppShell,
  ListPage,
  FormPage,
  DetailPage,
  FormSection,
} from "../src/layouts";
const meta = {
  title: "Foundation/States",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Buttons: Story = {
  render: () => (
    <div className="page">
      <h1>Action states</h1>
      {(["primary", "secondary", "ghost", "destructive"] as const).map(
        (variant) => (
          <div className="filter-bar" key={variant}>
            <Button variant={variant}>{variant}</Button>
            <Button variant={variant} disabled>
              Disabled
            </Button>
            <Button variant={variant} pending>
              Saving changes
            </Button>
          </div>
        ),
      )}
      <IconButton label="Settings" variant="secondary">
        <Settings />
      </IconButton>
      <p>
        Tab through actions to inspect focus. Use pointer to inspect hover and
        pressed states.
      </p>
    </div>
  ),
};
export const Fields: Story = {
  render: function FieldsExample() {
    const [date, setDate] = useState("");
    return (
      <div className="page">
        <h1>Field states</h1>
        <FormField label="Legal name" hint="Persistent hint" required>
          <Input placeholder="Name" />
        </FormField>
        <FormField label="Invalid field" error="Required field">
          <Input />
        </FormField>
        <FormField label="Disabled field">
          <Input disabled value="Unavailable" />
        </FormField>
        <FormField label="Choice">
          <Select defaultValue="">
            <option value="">Choose</option>
            <option>Option</option>
          </Select>
        </FormField>
        <FormField label="Notes">
          <Textarea />
        </FormField>
        <FormField label="Date">
          <DateField value={date} onValueChange={setDate} />
        </FormField>
      </div>
    );
  },
};
export const Dialogs: Story = {
  render: () => (
    <div className="page">
      <h1>Dialog states</h1>
      <Dialog
        title="Edit details"
        description="A labelled, scroll-safe dialog."
        trigger={<Button>Edit details</Button>}
      >
        <FormField label="Name">
          <Input />
        </FormField>
      </Dialog>
      <ConfirmDialog
        title="Remove example?"
        description="This is an isolated Storybook example."
        trigger={<Button variant="destructive">Remove example</Button>}
        confirmLabel="Remove example"
        onConfirm={() => {}}
      />
      <ConfirmDialog
        title="Failure state"
        description="Confirmation remains open on failure."
        trigger={<Button>Show failure</Button>}
        confirmLabel="Try action"
        onConfirm={() => Promise.reject(new Error("Story fixture"))}
      />
    </div>
  ),
};
export const FeedbackAndMoney: Story = {
  render: () => (
    <div className="page">
      <h1>Feedback and currency</h1>
      {Object.entries(statusRegistry).map(([domain, values]) => (
        <DetailPanel title={domain} key={domain}>
          <div className="filter-bar">
            {Object.keys(values).map((value) => (
              <StatusBadge key={value} domain={domain} value={value} />
            ))}
            <StatusBadge domain={domain} value="UNRECOGNIZED" />
          </div>
        </DetailPanel>
      ))}
      <div className="metric-grid">
        {["JPY", "USD", "KWD"].map((currency) => (
          <StatCard
            key={currency}
            label={currency}
            scope="Story fixture, single currency"
            value={
              <MoneyText minor={1250} currency={currency} locale="en-US" />
            }
          />
        ))}
      </div>
      <EmptyState
        title="No records yet"
        description="Records appear here after they are created."
        action={<Button>Create record</Button>}
      />
      <EmptyState
        filtered
        title="No matching results"
        description="Clear filters to see all records."
      />
      <ErrorState onRetry={() => {}} />
      <LoadingState rows={4} />
    </div>
  ),
};
// Optional icons are consumed by the financial dashboard; values and scopes stay textual.
export const FinancialMetrics: Story = {
  render: () => (
    <div className="dashboard-view">
      <div className="page">
        <h1>Financial metric states</h1>
        <div className="metric-grid">
          <StatCard
            label="Invoiced KWD"
            scope="Invoice totals"
            icon={ReceiptText}
            tone="info"
            value={<MoneyText minor={12345} currency="KWD" />}
          />
          <StatCard
            label="Outstanding USD"
            scope="Balance due"
            icon={ArrowDownLeft}
            tone="warning"
            value={<MoneyText minor={0} currency="USD" />}
          />
          <StatCard
            label="Retention locked KWD"
            scope="Settled invoices · held retention"
            icon={LockKeyhole}
            pending
          />
          <StatCard
            label="Retention locked USD"
            scope="Full invoice read unavailable"
            icon={LockKeyhole}
            value="Unavailable"
          />
          <StatCard
            label="Default metric"
            scope="Existing consumers need no icon or tone"
            value="12"
          />
        </div>
        <p className="text-secondary">
          Static metrics have no hover, pressed or disabled interaction. Inspect
          light, dark and narrow viewport states.
        </p>
      </div>
    </div>
  ),
};
const rows = [
  {
    id: "1",
    name: "Long demonstration name used only in Storybook",
    currency: "USD",
    minor: 12050,
  },
  { id: "2", name: "Alpha example", currency: "JPY", minor: 1250 },
  { id: "3", name: "Beta example", currency: "KWD", minor: 1250 },
];
const columns = [
  { accessorKey: "name", header: "Name" },
  {
    accessorKey: "minor",
    header: "Amount",
    meta: { align: "right" as const },
    cell: ({ row }: { row: { original: (typeof rows)[number] } }) => (
      <MoneyText
        minor={row.original.minor}
        currency={row.original.currency}
        locale="en-US"
      />
    ),
  },
];
export const List: Story = {
  render: () => (
    <AppShell
      workspace="Storybook workspace"
      navigation={[
        { label: "Examples", href: "#", icon: Settings, current: true },
      ]}
    >
      <ListPage
        title="Records"
        description="Fixture-only table with client sorting and filtering"
      >
        <DataTable
          mode="client"
          data={rows}
          columns={columns}
          label="Records"
          getRowId={(row) => row.id}
          pageSize={2}
          showColumnVisibility
        />
      </ListPage>
    </AppShell>
  ),
};
// Functional shell composition; all data and destinations here are Storybook-only.
export const WorkspaceHeader: Story = {
  render: function HeaderExample() {
    const [workspace, setWorkspace] = useState("alpha");
    const [signedOut, setSignedOut] = useState(false);
    return (
      <AppShell
        workspace={
          <FormField label="Organization">
            <Select
              value={workspace}
              onChange={(event) => setWorkspace(event.target.value)}
            >
              <option value="alpha">Alpha workspace</option>
              <option value="beta">Beta workspace</option>
            </Select>
          </FormField>
        }
        navigation={[
          {
            label: "Dashboard",
            href: "#dashboard",
            icon: Settings,
            current: true,
          },
        ]}
        settingsHref="#settings"
        notificationsHref="#notifications"
        account={{
          name: "Storybook Owner",
          role: "owner",
          organizationsHref: "#organizations",
          onSignOut: () => setSignedOut(true),
        }}
      >
        <div className="page">
          <h1>Workspace header</h1>
          <p>
            Resize to inspect switcher placement. Open Account menu to inspect
            theme controls, keyboard dismissal and sign out.
          </p>
          {signedOut && <p role="status">Story sign-out callback invoked.</p>}
        </div>
      </AppShell>
    );
  },
};
export const ServerTable: Story = {
  render: function ServerExample() {
    const [state, setState] = useState<DataTableState>({
      sorting: [],
      globalFilter: "",
      pagination: { pageIndex: 0, pageSize: 2 },
    });
    return (
      <div className="page">
        <h1>Server pagination contract</h1>
        <p>
          The owner supplies one server page and a total count. This example
          logs state and does not simulate fetching.
        </p>
        <DataTable
          mode="server"
          data={rows.slice(0, 2)}
          columns={columns}
          getRowId={(row) => row.id}
          label="Records"
          rowCount={20}
          state={state}
          onStateChange={setState}
        />
        <pre>{JSON.stringify(state, null, 2)}</pre>
      </div>
    );
  },
};
export const Form: Story = {
  render: () => (
    <AppShell workspace="Storybook workspace" navigation={[]}>
      <FormPage
        title="Form template"
        description="Sticky save actions"
        onSubmit={(event) => event.preventDefault()}
        saveActions={<Button type="submit">Save</Button>}
      >
        <FormSection title="Details">
          <FormField label="Name" required>
            <Input />
          </FormField>
          <FormField label="Notes">
            <Textarea />
          </FormField>
        </FormSection>
      </FormPage>
    </AppShell>
  ),
};
export const Detail: Story = {
  render: () => (
    <AppShell workspace="Storybook workspace" navigation={[]}>
      <DetailPage
        title="Detail template"
        description="Responsive content and aside"
        aside={
          <DetailPanel title="Summary">
            <p>Story content</p>
          </DetailPanel>
        }
      >
        <DetailPanel title="Details">
          <p>Long content and narrow-screen example.</p>
        </DetailPanel>
      </DetailPage>
    </AppShell>
  ),
};

export const MutationFeedback: Story = {
  render: () => (
    <div className="page field-stack">
      <h1>Mutation feedback</h1>
      <InlineAlert tone="success">Team updated.</InlineAlert>
      <InlineAlert
        tone="error"
        title="Unable to reset password"
        action={<Button variant="secondary">Try again</Button>}
      >
        This account belongs to other organizations. Ask the user to reset their
        own password.
      </InlineAlert>
      <InlineAlert tone="warning">
        Browser storage could not save this session.
      </InlineAlert>
      <InlineAlert tone="info">
        A restored organization is available in your workspace list.
      </InlineAlert>
    </div>
  ),
};

// Existing button variants composed with real links: keyboard/focus/hover and coarse sizing remain shared.
export const NavigationActions: Story = {
  render: () => (
    <div className="page field-stack">
      <h1>Navigation actions</h1>
      <div className="page-actions">
        <a className={buttonVariants({ variant: "ghost" })} href="#projects">
          Open projects
        </a>
        <a className={buttonVariants({ variant: "secondary" })} href="#all">
          View all invoices
        </a>
        <a className={buttonVariants({ variant: "ghost" })} href="#short">
          Go
        </a>
      </div>
      <p>
        Links retain navigation semantics. Inspect hover and keyboard focus;
        coarse pointers receive at least48px on both axes.
      </p>
    </div>
  ),
};

// Controlled selection is shared infrastructure; off-page selections survive navigation.
function SelectionTableExample({
  partial = false,
  loading = false,
}: {
  partial?: boolean;
  loading?: boolean;
}) {
  const [selected, setSelected] = useState<Record<string, boolean>>(
    partial ? { "1": true } : { "1": true, "2": true },
  );
  return (
    <DataTable
      mode="client"
      label="selectable employees"
      loading={loading}
      data={[
        { id: "1", name: "Alex" },
        { id: "2", name: "Blair" },
        { id: "3", name: "Casey" },
      ]}
      pageSize={2}
      getRowId={(row) => row.id}
      columns={[
        selectionColumn<{ id: string; name: string }>((row) => row.name),
        { accessorKey: "name", header: "Employee" },
      ]}
      rowSelection={selected}
      onRowSelectionChange={setSelected}
    />
  );
}
export const SelectedTablePage: Story = {
  render: () => <SelectionTableExample />,
};
export const PartiallySelectedTablePage: Story = {
  render: () => <SelectionTableExample partial />,
};
export const LoadingSelectedTable: Story = {
  render: () => <SelectionTableExample loading />,
};
