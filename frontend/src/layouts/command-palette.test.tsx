import { expect, test, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { LayoutDashboard, Users } from "lucide-react";
import { AppShell } from "./app-shell";
import {
  filterEntries,
  type SearchEntry,
  type WorkspaceSearch,
} from "./command-palette";

const items = [
  {
    label: "Command Center",
    href: "/dashboard",
    icon: LayoutDashboard,
    current: true,
  },
  { label: "Clients", href: "/clients", icon: Users },
];
const records: SearchEntry[] = [
  {
    id: "client:4",
    group: "Client",
    label: "Acme Builders",
    detail: "Ada Contact",
    href: "/org/21/clients/4",
  },
  {
    id: "invoice:6",
    group: "Invoice",
    label: "INV-0006",
    detail: "Acme Builders",
    href: "/org/21/invoices/6",
  },
  {
    id: "employee:9",
    group: "Employee",
    label: "Grace Hopper",
    detail: "Foreman",
    href: "/org/21/employees/9",
  },
];
function Location() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname}</output>;
}
function setup(search?: WorkspaceSearch) {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AppShell navigation={items} workspace="Alpha" search={search}>
        <Location />
        <button>Page action</button>
      </AppShell>
    </MemoryRouter>,
  );
}
const source = (entries: SearchEntry[] = records): WorkspaceSearch => ({
  getEntries: vi.fn(() => entries),
  subscribe: () => () => {},
});

test("Ctrl+K opens the palette on pages, Escape closes it and focus returns to the page", async () => {
  const user = userEvent.setup();
  setup(source());
  const page = screen.getByRole("button", { name: "Page action" });
  page.focus();
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", {
    name: "Search workspace",
  });
  const input = within(dialog).getByRole("combobox", {
    name: "Search workspace",
  });
  await waitFor(() => expect(input).toHaveFocus());
  // With no query only module navigation is listed, never the whole record cache.
  expect(
    within(dialog)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Command Center", "Clients"]);
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Search workspace" }),
    ).toBeNull(),
  );
  expect(page).toHaveFocus();
});

test("Meta+K and the header search button open it, and the shortcut toggles it closed", async () => {
  const user = userEvent.setup();
  setup(source());
  const button = screen.getByRole("button", { name: "Search workspace" });
  expect(button).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
  await user.keyboard("{Meta>}k{/Meta}");
  await screen.findByRole("dialog", { name: "Search workspace" });
  await user.keyboard("{Control>}k{/Control}");
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Search workspace" }),
    ).toBeNull(),
  );
  await user.click(button);
  expect(
    await screen.findByRole("dialog", { name: "Search workspace" }),
  ).toBeVisible();
});

test("typing ranks matching records across groups and Enter navigates and closes", async () => {
  const user = userEvent.setup();
  const search = source();
  setup(search);
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", {
    name: "Search workspace",
  });
  await user.type(
    within(dialog).getByRole("combobox", { name: "Search workspace" }),
    "acme",
  );
  const options = within(dialog).getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "Acme BuildersClient · Ada Contact",
    "INV-0006Invoice · Acme Builders",
  ]);
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Search workspace" }),
    ).toBeNull(),
  );
  expect(screen.getByLabelText("Current location")).toHaveTextContent(
    "/org/21/invoices/6",
  );
  expect(search.getEntries).toHaveBeenCalled();
});

test("a page entry navigates with the router and no records leak without a source", async () => {
  const user = userEvent.setup();
  setup();
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", {
    name: "Search workspace",
  });
  await user.type(
    within(dialog).getByRole("combobox", { name: "Search workspace" }),
    "grace",
  );
  expect(within(dialog).queryByRole("option")).toBeNull();
  expect(
    within(dialog).getByText("No matching pages or records", { selector: "p" }),
  ).toBeVisible();
  await user.clear(
    within(dialog).getByRole("combobox", { name: "Search workspace" }),
  );
  await user.click(
    await within(dialog).findByRole("option", { name: "Clients" }),
  );
  expect(screen.getByLabelText("Current location")).toHaveTextContent(
    "/clients",
  );
});

test("the palette reads its source only while open and refreshes when it signals a change", async () => {
  const user = userEvent.setup();
  let listener = () => {};
  let entries = [records[0]!];
  const search: WorkspaceSearch = {
    getEntries: vi.fn(() => entries),
    subscribe: (next) => {
      listener = next;
      return () => {
        listener = () => {};
      };
    },
  };
  setup(search);
  expect(search.getEntries).not.toHaveBeenCalled();
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", {
    name: "Search workspace",
  });
  await user.type(
    within(dialog).getByRole("combobox", { name: "Search workspace" }),
    "gra",
  );
  expect(within(dialog).queryByRole("option")).toBeNull();
  entries = [...entries, records[2]!];
  act(() => listener());
  expect(
    await within(dialog).findByRole("option", { name: /Grace Hopper/ }),
  ).toBeVisible();
});

test("the shortcut does not open over another modal dialog", async () => {
  const user = userEvent.setup();
  setup(source());
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  await screen.findByRole("dialog", { name: "Workspace navigation" });
  await user.keyboard("{Control>}k{/Control}");
  expect(screen.queryByRole("dialog", { name: "Search workspace" })).toBeNull();
});

test("filterEntries caps and ranks results: exact, prefix, then substring", () => {
  const many: SearchEntry[] = Array.from({ length: 40 }, (_, index) => ({
    id: `client:${index}`,
    group: "Client",
    label: `Zed ${index}`,
    href: `/c/${index}`,
  }));
  const ranked = filterEntries(
    [
      { id: "a", group: "Client", label: "The Bob Co", href: "/a" },
      { id: "b", group: "Client", label: "Bobby", href: "/b" },
      { id: "c", group: "Client", label: "Bob", href: "/c" },
      ...many,
    ],
    " bob ",
  );
  expect(ranked.map((entry) => entry.id)).toEqual(["c", "b", "a"]);
  expect(filterEntries(many, "zed")).toHaveLength(20);
  expect(filterEntries(many, "")).toEqual([]);
});
