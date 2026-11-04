import { afterEach, expect, test, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { LayoutDashboard } from "lucide-react";
import { AppShell } from "./app-shell";
import { OrganizationSwitcher, roleLabel } from "./global-header";

afterEach(() => vi.restoreAllMocks());

const organizations = [
  { id: 21, name: "Alpha Builders", role: "owner" },
  { id: 22, name: "Beta Studio", role: "viewer" },
  { id: 23, name: "Gamma Works", role: "admin" },
];

test("roleLabel capitalises and humanises raw role strings", () => {
  expect(roleLabel("owner")).toBe("Owner");
  expect(roleLabel("super_admin")).toBe("Super admin");
  expect(roleLabel("")).toBe("");
});

test("organization switcher is a labelled searchable combobox with role labels and a New organization entry", async () => {
  const user = userEvent.setup();
  const onSwitch = vi.fn();
  const onCreate = vi.fn();
  render(
    <OrganizationSwitcher
      organizations={organizations}
      currentId={21}
      onSwitch={onSwitch}
      onCreate={onCreate}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Organization" });
  expect(input).toHaveValue("Alpha Builders");
  await user.click(input);
  const options = screen.getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "Alpha BuildersOwner",
    "Beta StudioViewer",
    "Gamma WorksAdmin",
    "New organizationCreate another workspace",
  ]);
  expect(
    screen.getByRole("option", { name: /Alpha Builders/ }),
  ).toHaveAttribute("aria-selected", "true");
  // Search filters by name; arrows + Enter choose.
  await user.keyboard("gam");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Enter}");
  expect(onSwitch).toHaveBeenCalledWith(23);
  expect(onCreate).not.toHaveBeenCalled();
});

test("organization switcher stays searchable with hundreds of organizations", async () => {
  const user = userEvent.setup();
  const onSwitch = vi.fn();
  const many = Array.from({ length: 300 }, (_, index) => ({
    id: 100 + index,
    name: `Company ${String(index + 1).padStart(3, "0")} Trading`,
    role: "member",
  }));
  render(
    <OrganizationSwitcher
      organizations={many}
      currentId={100}
      onSwitch={onSwitch}
      onCreate={() => undefined}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Organization" });
  await user.click(input);
  // The long list is capped, so typing is how you find a company.
  expect(screen.getAllByRole("option").length).toBeLessThanOrEqual(201);
  await user.keyboard("Company 257");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Enter}");
  expect(onSwitch).toHaveBeenCalledWith(356);
});

test("choosing the current organization does nothing and New organization calls onCreate", async () => {
  const user = userEvent.setup();
  const onSwitch = vi.fn();
  const onCreate = vi.fn();
  render(
    <OrganizationSwitcher
      organizations={organizations}
      currentId={21}
      onSwitch={onSwitch}
      onCreate={onCreate}
    />,
  );
  const input = screen.getByRole("combobox", { name: "Organization" });
  await user.click(input);
  await user.click(screen.getByRole("option", { name: /Alpha Builders/ }));
  expect(onSwitch).not.toHaveBeenCalled();
  await user.click(input);
  await user.click(screen.getByRole("option", { name: /New organization/ }));
  expect(onCreate).toHaveBeenCalledTimes(1);
  expect(onSwitch).not.toHaveBeenCalled();
  // The displayed organization only changes when the owner of the session changes it.
  expect(input).toHaveValue("Alpha Builders");
});

test("offline is a banner inside the shell, not a page, and clears when the connection returns", async () => {
  const items = [
    {
      label: "Command Center",
      href: "/dashboard",
      icon: LayoutDashboard,
      current: true,
    },
  ];
  let online = true;
  vi.spyOn(window.navigator, "onLine", "get").mockImplementation(() => online);
  render(
    <MemoryRouter>
      <AppShell navigation={items} workspace="Alpha">
        <h1>Dashboard content</h1>
      </AppShell>
    </MemoryRouter>,
  );
  expect(screen.queryByText("You are offline")).toBeNull();
  act(() => {
    online = false;
    window.dispatchEvent(new Event("offline"));
  });
  const banner = screen.getByText("You are offline");
  expect(banner).toBeVisible();
  expect(banner.closest('[role="status"]')).not.toBeNull();
  // The page itself is still rendered, in the one main landmark.
  expect(
    within(screen.getByRole("main")).getByRole("heading", {
      name: "Dashboard content",
    }),
  ).toBeVisible();
  expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  act(() => {
    online = true;
    window.dispatchEvent(new Event("online"));
  });
  expect(screen.queryByText("You are offline")).toBeNull();
});
