import { expect, test } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { LayoutDashboard, Users } from "lucide-react";
import { AppShell } from "./app-shell";
import { FormField, Select } from "../design-system";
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

test("compact header preserves labelled native organization and theme controls", async () => {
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
  expect(organization).toHaveValue("alpha");
  await user.selectOptions(organization, "beta");
  expect(organization).toHaveValue("beta");
  expect(screen.getByRole("combobox", { name: "Theme" })).toBeVisible();
});
