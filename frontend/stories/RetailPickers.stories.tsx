import { useEffect, useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FormField } from "../src/design-system";
import { ToastProvider } from "../src/design-system/toast";
import { WorkspaceContext, type Workspace } from "../src/app/workspace-context";
import { AuthProvider } from "../src/auth/provider";
import { SessionStore } from "../src/auth/session";
import { ItemPicker } from "../src/features/price-book/item-picker";
import { PriceListSelect } from "../src/features/price-book/price-list-select";
import { CustomerCombobox } from "../src/features/customer-accounts/customer-search";

// The three pickers that read the server: item, customer and price list. They are the real components. A story has no
// backend, so this file signs in against an in-memory fixture API: `fetch` answers only the fixture host below while a
// story is mounted, and every other request goes to the real network. Nothing here is imported by the app.

const API = "http://retail.story.test";
const identity = {
  user: { id: 7, username: "owner", display_name: "Counter Owner", email: null, is_super_admin: 0 },
  organizations: [{ id: 21, name: "Corner Mart", slug: "corner-mart", role: "owner" }],
};
const tokens = {
  access_token: "story",
  refresh_token: "story-refresh",
  session_id: "story-session",
  token_type: "bearer",
  expires_in: 900,
};
const organization = {
  id: 21,
  name: "Corner Mart",
  slug: "corner-mart",
  currency: "INR",
  business_type: "retail",
  plan_id: "trial",
  default_due_days: 15,
  fiscal_year_start_month: 4,
  brand_color: "12467F",
  meta_json: {},
};

const stamp = "2026-03-01T00:00:00Z";
const itemSource: [string, string, string, number, number][] = [
  ["Basmati rice 5 kg", "RICE-5", "bag", 130000, 65000],
  ["Sona masoori rice 25 kg", "RICE-25", "bag", 118000, 12000],
  ["Rice flour 1 kg", "RICE-F1", "pack", 6500, 0],
  ["Toor dal 1 kg", "DAL-T1", "kg", 16500, 48000],
  ["Moong dal 500 g", "DAL-M5", "pack", 8900, 30000],
  ["Sunflower oil 1 L pouch", "OIL-S1", "pouch", 14500, 4000],
  ["Sugar, loose", "SUG-L", "kg", 4400, 120500],
  ["Tea powder 250 g", "TEA-250", "pack", 12500, 24000],
];
const itemRows = itemSource.map(([name, sku, unit, price, stock], index) => ({
  id: index + 1,
  name,
  sku,
  barcode: `89012341000${index}`,
  unit,
  category: "Groceries",
  price_minor: price,
  cost_price_minor: Math.round(price * 0.78),
  tax_rate: 5,
  track_stock: true,
  reorder_level_milli: 5000,
  archived_at: null,
  stock_on_hand_milli: stock,
  meta_json: {},
  created_at: stamp,
  updated_at: stamp,
}));
const priceLists = [
  { id: 1, name: "Wholesale", description: "Trade customers", archived_at: null, item_count: 13, assigned_customer_count: 3 },
  { id: 2, name: "Staff", description: "", archived_at: null, item_count: 8, assigned_customer_count: 0 },
].map((list) => ({ ...list, meta_json: {}, created_at: stamp, updated_at: stamp }));
const customerRows = [
  ["Ravi Kumar", "+919800000001", 41297, 22400, 29],
  ["Lakshmi Narayanan Textiles and General Merchants Private Limited", "+919800000002", 1824500, 912000, 61],
  ["Anita Sharma", "+919800000003", 0, 0, null],
  ["Mohammed Imran Khan", "+919800000004", 15000, 0, null],
  ["Priya", "+919800000006", -2500, 0, null],
].map(([name, phone, balance, overdue, days], index) => ({
  client_id: index + 1,
  name,
  phone,
  balance_minor: balance,
  overdue_minor: overdue,
  oldest_overdue_days: days,
  last_payment_date: balance === 0 ? null : "2026-10-12",
  last_entry_date: "2026-10-28",
}));

/** Answers what the three pickers ask for; undefined for anything else. */
function fixtureAnswer(
  method: string,
  url: URL,
  body: { price_list_id?: number | null },
  options: { noCustomers: boolean; wholesaleForAll: boolean },
): { status: number; body: unknown } | undefined {
  const path = url.pathname.replace("/api/v1", "");
  const q = (url.searchParams.get("q") ?? "").toLowerCase();
  const page = (rows: unknown[]) => ({ data: rows, total: rows.length, limit: 50, offset: 0 });
  if (path === "/auth/login") return { status: 200, body: { ...identity, tokens } };
  if (path === "/auth/me") return { status: 200, body: identity };
  if (path === "/organizations/21/items" && method === "GET") {
    const listed = url.searchParams.get("price_list_id") || options.wholesaleForAll;
    const rows = itemRows
      .filter((item) => !q || `${item.name} ${item.sku}`.toLowerCase().includes(q))
      .slice(0, Number(url.searchParams.get("limit") ?? 8))
      .map((item) =>
        listed
          ? {
              ...item,
              effective_price_minor: item.id % 2 ? Math.round(item.price_minor * 0.9) : item.price_minor,
              price_source: item.id % 2 ? "list" : "base",
              price_list_id: item.id % 2 ? 1 : null,
            }
          : item,
      );
    return { status: 200, body: { data: rows, total: rows.length, limit: 8, offset: 0 } };
  }
  if (path === "/organizations/21/price-lists" && method === "GET") return { status: 200, body: page(priceLists) };
  const assigned = /^\/organizations\/21\/customer-accounts\/(\d+)\/price-list$/.exec(path);
  if (assigned && method === "PUT") {
    const chosen = priceLists.find((list) => list.id === body.price_list_id);
    return { status: 200, body: { client_id: Number(assigned[1]), client_name: "Ravi Kumar", price_list_id: chosen?.id ?? null, price_list_name: chosen?.name ?? null, price_list_archived: false } };
  }
  if (path === "/organizations/21/customer-accounts" && method === "GET") {
    const rows = options.noCustomers
      ? []
      : customerRows.filter((row) => !q || `${row.name} ${row.phone}`.toLowerCase().includes(q));
    return {
      status: 200,
      body: {
        data: rows,
        total: rows.length,
        limit: 50,
        offset: 0,
        summary: { total_owed_minor: 0, customers_owing: 0, overdue_minor: 0 },
      },
    };
  }
  return undefined;
}

type Setup = { noCustomers?: boolean; wholesaleForAll?: boolean; modules?: string[] };

/** Signs in against the fixture API once, then renders its children inside the same providers the app has. */
function FixtureWorkspace({ children, setup = {} }: { children: ReactNode; setup?: Setup }) {
  const [ready, setReady] = useState<{ queryClient: QueryClient; store: SessionStore; workspace: Workspace } | null>(null);
  useEffect(() => {
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, window.location.href);
      if (url.origin !== API) return original(input, init);
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { price_list_id?: number | null }) : {};
      const answer = fixtureAnswer(init?.method ?? "GET", url, body, {
        noCustomers: setup.noCustomers ?? false,
        wholesaleForAll: setup.wholesaleForAll ?? false,
      });
      return new Response(JSON.stringify(answer?.body ?? { detail: "Missing fixture" }), {
        status: answer?.status ?? 404,
        headers: { "Content-Type": "application/json" },
      });
    };
    let cancelled = false;
    const entries = new Map<string, string>();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = new SessionStore({
      baseUrl: API,
      storage: {
        getItem: (key) => entries.get(key) ?? null,
        setItem: (key, value) => void entries.set(key, value),
        removeItem: (key) => void entries.delete(key),
      },
      queryClient,
      google: async () => null,
    });
    void (async () => {
      await store.login("owner", "story");
      await store.refreshOrgs(21);
      if (cancelled) return;
      setReady({
        queryClient,
        store,
        workspace: {
          context: store.capture(21),
          organization: organization as unknown as Workspace["organization"],
          modules: setup.modules ?? ["price_book", "customer_accounts", "clients"],
          role: "owner",
        },
      });
    })();
    return () => {
      cancelled = true;
      globalThis.fetch = original;
    };
  }, [setup.noCustomers, setup.wholesaleForAll, setup.modules]);
  if (!ready) return <p role="status">Loading the fixture shop</p>;
  return (
    <QueryClientProvider client={ready.queryClient}>
      <ToastProvider>
        <AuthProvider store={ready.store} bootstrap={false}>
          <WorkspaceContext.Provider value={ready.workspace}>{children}</WorkspaceContext.Provider>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

const meta = {
  title: "Retail/Pickers",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function ItemPickerDemo({ setup, label = "Item 1 description" }: { setup?: Setup; label?: string }) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState("nothing yet");
  return (
    <FixtureWorkspace setup={setup}>
      <div className="field-stack">
        <FormField label="Item" hint="Type rice or dal. Arrow keys move, Enter picks, Escape closes the list.">
          <ItemPicker
            label={label}
            value={text}
            onTextChange={setText}
            onPick={(item) => {
              setText(item.name);
              setPicked(`${item.name} (${item.unit}), ${item.price_minor / 100} each, ${item.price_source ?? "no list"}`);
            }}
            inputProps={{ placeholder: "Search or type an item" }}
          />
        </FormField>
        <p role="status">Picked: {picked}</p>
      </div>
    </FixtureWorkspace>
  );
}
export const ItemPickerSearch: Story = {
  name: "Item picker",
  render: () => <ItemPickerDemo />,
};
export const ItemPickerWithListPrices: Story = {
  name: "Item picker, customer on the Wholesale list",
  render: () => <ItemPickerDemo setup={{ wholesaleForAll: true }} />,
};
export const ItemPickerWithoutPriceBook: Story = {
  name: "Item picker, price book off (plain text field)",
  render: () => <ItemPickerDemo setup={{ modules: ["customer_accounts", "clients"] }} />,
};

function CustomerDemo({ setup }: { setup?: Setup }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <FixtureWorkspace setup={setup}>
      <div className="field-stack">
        <FormField label="Customer" hint="Search by name or phone. Each option shows what the customer owes.">
          <CustomerCombobox
            value={value}
            onChoose={(choice) => setValue(choice?.value ?? null)}
            currency="INR"
            clientsHref="#clients"
            placeholder="Search customers by name or phone"
            extra={
              setup?.noCustomers
                ? null
                : { value: "99", label: "Walk-in customer", description: "No account" }
            }
          />
        </FormField>
        <p role="status">Chosen customer id: {value ?? "none"}</p>
      </div>
    </FixtureWorkspace>
  );
}
export const CustomerSearch: Story = {
  name: "Customer box",
  render: () => <CustomerDemo />,
};
export const CustomerSearchNoCustomers: Story = {
  name: "Customer box, no customers yet (offers Add a customer)",
  render: () => <CustomerDemo setup={{ noCustomers: true }} />,
};

function PriceListDemo({ value }: { value: number | null }) {
  return (
    <FixtureWorkspace>
      <FormField label="Price list" hint="Choosing a list saves it at once.">
        <PriceListSelect clientId={1} value={value} />
      </FormField>
    </FixtureWorkspace>
  );
}
export const PriceListStandard: Story = {
  name: "Price list select, standard prices",
  render: () => <PriceListDemo value={null} />,
};
export const PriceListAssigned: Story = {
  name: "Price list select, on Wholesale",
  render: () => <PriceListDemo value={1} />,
};
