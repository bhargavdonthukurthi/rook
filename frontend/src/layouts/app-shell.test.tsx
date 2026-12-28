import { afterEach, expect, test, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { LayoutDashboard, Settings, Users } from "lucide-react";
import { AppShell, type NavigationItem } from "./app-shell";
import { FormField, Select, ThemeProvider } from "../design-system";
import { chooseOption, shownOption } from "../test/select";
afterEach(() => vi.restoreAllMocks());
const items = [
  {
    label: "Command Center",
    href: "/dashboard",
    icon: LayoutDashboard,
    current: true,
  },
  { label: "Clients", href: "/clients", icon: Users },
];
function Location() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname}</output>;
}

test("branded shell retains named desktop navigation, footer controls and skip target", async () => {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AppShell
        workspace="Alpha"
        navigation={items}
        sidebarFooter={<a href="/organizations">All organizations</a>}
      >
        <Location />
      </AppShell>
    </MemoryRouter>,
  );
  expect(screen.getByText("SoloHQ")).toBeVisible();
  const navigation = screen.getByRole("navigation", { name: "Workspace" });
  expect(
    within(navigation).getByRole("link", { name: "Command Center" }),
  ).toHaveAttribute("aria-current", "page");
  expect(
    screen.getByRole("link", { name: "All organizations" }),
  ).toHaveAttribute("href", "/organizations");
  expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute(
    "href",
    "#main-content",
  );
  expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  await user.click(within(navigation).getByRole("link", { name: "Clients" }));
  expect(screen.getByLabelText("Current location")).toHaveTextContent(
    "/clients",
  );
});

test("mobile navigation retains current-page semantics, follows destinations and restores menu focus", async () => {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AppShell workspace="Alpha" navigation={items}>
        <Location />
      </AppShell>
    </MemoryRouter>,
  );
  const trigger = screen.getByRole("button", { name: "Open navigation" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Workspace navigation" });
  expect(
    within(dialog).getByRole("link", { name: "Command Center" }),
  ).toHaveAttribute("aria-current", "page");
  await user.click(within(dialog).getByRole("link", { name: "Clients" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Current location")).toHaveTextContent(
    "/clients",
  );
  expect(trigger).toHaveFocus();
});

test("compact header preserves labelled searchable organization and theme controls", async () => {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <AppShell
        navigation={items}
        workspace={
          <FormField label="Organization">
            <Select defaultValue="alpha">
              <option value="alpha">Alpha</option>
              <option value="beta">Beta</option>
            </Select>
          </FormField>
        }
      >
        <p>Workspace content</p>
      </AppShell>
    </MemoryRouter>,
  );
  const organization = screen.getByRole("combobox", { name: "Organization" });
  expect(shownOption(organization)).toBe("Alpha");
  await chooseOption(user, organization, "Beta");
  expect(shownOption(organization)).toBe("Beta");
  expect(screen.getByRole("combobox", { name: "Theme" })).toBeVisible();
});

test("one organization control moves between desktop sidebar and header, with media listener cleanup", () => {
  let wide = true;
  const listeners = new Set<() => void>();
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    media: query,
    get matches() {
      return query === "(min-width: 1100px)" && wide;
    },
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
    addEventListener: (_event: string, listener: unknown) => {
      if (query === "(min-width: 1100px)")
        listeners.add(listener as () => void);
    },
    removeEventListener: (_event: string, listener: unknown) => {
      listeners.delete(listener as () => void);
    },
  }));
  const view = render(
    <MemoryRouter>
      <AppShell
        navigation={items}
        workspace={
          <FormField label="Organization">
            <Select defaultValue="alpha">
              <option value="alpha">Alpha</option>
            </Select>
          </FormField>
        }
      >
        <p>Content</p>
      </AppShell>
    </MemoryRouter>,
  );
  expect(
    screen.getAllByRole("combobox", { name: "Organization" }),
  ).toHaveLength(1);
  expect(
    within(screen.getByRole("complementary")).getByRole("combobox", {
      name: "Organization",
    }),
  ).toBeVisible();
  expect(
    within(screen.getByRole("banner")).getByText("Command Center"),
  ).toBeVisible();
  act(() => {
    wide = false;
    listeners.forEach((listener) => listener());
  });
  expect(
    screen.getAllByRole("combobox", { name: "Organization" }),
  ).toHaveLength(1);
  expect(
    within(screen.getByRole("banner")).getByRole("combobox", {
      name: "Organization",
    }),
  ).toBeVisible();
  expect(
    within(screen.getByRole("complementary")).queryByRole("combobox", {
      name: "Organization",
    }),
  ).toBeNull();
  view.unmount();
  expect(listeners.size).toBe(0);
});

// Changed with the global header (design-standard 4.7): the account control is now a real
// role=menu (Radix DropdownMenu) instead of a disclosure region, and shows a capitalised role label.
test("account menu exposes identity with a role label, theme and sign out, closes on Escape and outside interaction", async () => {
  const user = userEvent.setup();
  const onSignOut = vi.fn();
  render(
    <MemoryRouter>
      <ThemeProvider>
        <AppShell
          navigation={items}
          workspace="Alpha"
          settingsHref="/org/21/settings/profile"
          notificationsHref="/org/21/settings/notifications"
          account={{
            name: "A User",
            role: "owner",
            organizationsHref: "/organizations",
            onSignOut,
          }}
        >
          <button>Outside action</button>
        </AppShell>
      </ThemeProvider>
    </MemoryRouter>,
  );
  const header = screen.getByRole("banner");
  expect(
    within(header).getByRole("link", { name: "Workspace settings" }),
  ).toHaveAttribute("href", "/org/21/settings/profile");
  expect(
    within(header).getByRole("link", { name: "Notifications" }),
  ).toHaveAttribute("href", "/org/21/settings/notifications");
  expect(screen.queryByRole("menuitem", { name: "Sign out" })).toBeNull();
  const trigger = within(header).getByRole("button", { name: /Account menu/ });
  expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  await user.click(trigger);
  const menu = await screen.findByRole("menu", { name: /Account menu/ });
  expect(within(menu).getByText("A User")).toBeVisible();
  expect(within(menu).getByText("Owner")).toBeVisible();
  expect(within(menu).queryByText("owner")).toBeNull();
  expect(
    within(menu).getByRole("menuitem", { name: "All organizations" }),
  ).toHaveAttribute("href", "/organizations");
  await user.click(
    within(menu).getByRole("menuitemradio", { name: "Dark theme" }),
  );
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  expect(
    within(await screen.findByRole("menu")).getByRole("menuitemradio", {
      name: "Dark theme",
    }),
  ).toHaveAttribute("aria-checked", "true");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  await user.click(trigger);
  await screen.findByRole("menu");
  // A modal menu hides and blocks the page behind it; a pointer press outside dismisses it.
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
  expect(onSignOut).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("account menu is operable with the keyboard only: Enter opens, arrows move, Escape returns focus", async () => {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <ThemeProvider>
        <AppShell
          navigation={items}
          workspace="Alpha"
          account={{
            name: "A User",
            role: "viewer",
            organizationsHref: "/organizations",
            onSignOut: vi.fn(),
          }}
        >
          <p>Content</p>
        </AppShell>
      </ThemeProvider>
    </MemoryRouter>,
  );
  const trigger = screen.getByRole("button", { name: /Account menu/ });
  trigger.focus();
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", { name: /Account menu/ });
  expect(within(menu).getByText("Viewer")).toBeVisible();
  const first = within(menu).getByRole("menuitem", {
    name: "All organizations",
  });
  await waitFor(() => expect(first).toHaveFocus());
  await user.keyboard("{ArrowDown}");
  expect(
    within(menu).getByRole("menuitemradio", { name: "System theme" }),
  ).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(first).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

test("restricted notification utility has a role hint and no navigation destination", () => {
  render(
    <MemoryRouter>
      <AppShell
        navigation={items}
        workspace="Alpha"
        notificationsDisabledReason="Draft review notifications are unavailable for viewer accounts."
      >
        <p>Content</p>
      </AppShell>
    </MemoryRouter>,
  );
  const header = screen.getByRole("banner");
  expect(
    within(header).queryByRole("link", { name: "Notifications" }),
  ).toBeNull();
  expect(
    within(header).getByRole("button", { name: "Notifications" }),
  ).toBeDisabled();
  expect(
    within(header).getByRole("button", { name: "Notifications" }),
  ).toHaveAccessibleDescription(
    "Draft review notifications are unavailable for viewer accounts.",
  );
});

test("sidebar can be collapsed and expanded with persistent preference", async () => {
  localStorage.clear();
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <AppShell navigation={items} workspace="Alpha">
        <p>Main content area</p>
      </AppShell>
    </MemoryRouter>,
  );

  const collapseBtns = screen.getAllByRole("button", {
    name: "Collapse sidebar",
  });
  expect(collapseBtns.length).toBeGreaterThanOrEqual(1);

  await user.click(collapseBtns[0]!);

  expect(localStorage.getItem("solohq_sidebar_collapsed")).toBe("true");

  const expandBtn = screen.getAllByRole("button", {
    name: "Expand sidebar",
  })[0]!;
  expect(expandBtn).toBeVisible();

  await user.click(expandBtn);

  expect(localStorage.getItem("solohq_sidebar_collapsed")).toBe("false");
});

test.each([false, true])(
  "settings rail temporarily collapses without overwriting saved preference %s",
  async (preference) => {
    localStorage.setItem("solohq_sidebar_collapsed", String(preference));
    const user = userEvent.setup();
    const shell = (compactSidebar: boolean) => (
      <MemoryRouter>
        <AppShell
          compactSidebar={compactSidebar}
          navigation={items}
          workspace="Alpha"
        >
          <p>Page</p>
        </AppShell>
      </MemoryRouter>
    );
    const view = render(shell(false));
    const rail = () => view.container.querySelector(".app-shell")!;
    expect(rail().classList.contains("sidebar-collapsed")).toBe(preference);
    view.rerender(shell(true));
    expect(rail()).toHaveClass("sidebar-collapsed");
    expect(localStorage.getItem("solohq_sidebar_collapsed")).toBe(
      String(preference),
    );
    await user.click(
      screen.getAllByRole("button", { name: "Expand sidebar" })[0]!,
    );
    expect(rail()).not.toHaveClass("sidebar-collapsed");
    expect(localStorage.getItem("solohq_sidebar_collapsed")).toBe(
      String(preference),
    );
    view.rerender(shell(false));
    expect(rail().classList.contains("sidebar-collapsed")).toBe(preference);
    view.rerender(shell(true));
    expect(rail()).toHaveClass("sidebar-collapsed");
  },
);

test("sidebar defaults to expanded when no saved preference exists", () => {
  localStorage.clear();
  const view = render(
    <MemoryRouter>
      <AppShell navigation={items} workspace="Alpha">
        <p>Main content</p>
      </AppShell>
    </MemoryRouter>,
  );
  expect(view.container.querySelector(".app-shell")).not.toHaveClass(
    "sidebar-collapsed",
  );
  const nav = screen.getByRole("navigation", { name: "Workspace" });
  expect(within(nav).getByRole("link", { name: "Command Center" })).not.toHaveAttribute(
    "title",
  );
});

test("collapsed sidebar shows design-system tooltip on focus without duplicate title attributes and closes on Escape", async () => {
  localStorage.setItem("solohq_sidebar_collapsed", "true");
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AppShell navigation={items} workspace="Alpha">
        <p>Main content</p>
      </AppShell>
    </MemoryRouter>,
  );

  const nav = screen.getByRole("navigation", { name: "Workspace" });
  const link = within(nav).getByRole("link", { name: "Clients" });
  expect(link).not.toHaveAttribute("title");

  await user.tab(); // skip link or expand button
  link.focus();
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent("Clients");
  expect(tooltip.closest("[data-side]")).toHaveAttribute("data-side", "right");

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

  const expandBtn = screen.getAllByRole("button", {
    name: "Expand sidebar",
  })[0]!;
  expect(expandBtn).not.toHaveAttribute("title");
});

test("navigation renders separators only between non-empty groups and pins utility items separately", () => {
  const grouped: NavigationItem[] = [
    {
      label: "Dashboard",
      href: "/dashboard",
      icon: LayoutDashboard,
      group: "overview",
    },
    {
      label: "Clients",
      href: "/clients",
      icon: Users,
      group: "work",
    },
    {
      label: "Settings",
      href: "/settings",
      icon: Settings,
      group: "utility",
    },
  ];
  const { container } = render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <AppShell navigation={grouped} workspace="Alpha">
        <p>Content</p>
      </AppShell>
    </MemoryRouter>,
  );

  const nav = screen.getByRole("navigation", { name: "Workspace" });
  expect(within(nav).getByRole("link", { name: "Settings" })).toBeVisible();
  // Only one separator between overview and work (empty middle groups produce none).
  expect(container.querySelectorAll(".sidebar-nav-separator")).toHaveLength(1);
  // Settings is isolated in the bottom utility container inside the nav landmark.
  const utility = nav.querySelector(".sidebar-utility");
  expect(utility).not.toBeNull();
  expect(
    within(utility as HTMLElement).getByRole("link", { name: "Settings" }),
  ).toBeVisible();
});

test("collapsed sidebar positions tooltips on the left in RTL", async () => {
  localStorage.setItem("solohq_sidebar_collapsed", "true");
  document.documentElement.setAttribute("dir", "rtl");
  try {
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <AppShell navigation={items} workspace="Alpha">
          <p>Content</p>
        </AppShell>
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Workspace" });
    const link = within(nav).getByRole("link", { name: "Clients" });
    link.focus();
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.closest("[data-side]")).toHaveAttribute("data-side", "left");
  } finally {
    document.documentElement.removeAttribute("dir");
  }
});
