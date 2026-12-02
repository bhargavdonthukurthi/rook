import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { coreSetup } from "../test/core-fixtures";
import { server } from "../test/identity-fixtures";

// A page that crashes while rendering, to prove crashes stay inside the workspace shell.
vi.mock("../features/letters/letters-page", () => ({
  default: function CrashingLetters(): never {
    throw new Error("render exploded with secret internals");
  },
}));
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function expectInsideShell(heading: string) {
  const main = screen.getByRole("main");
  expect(main).toHaveAttribute("id", "main-content");
  expect(
    within(main).getByRole("heading", { level: 1, name: heading }),
  ).toBeVisible();
  expect(screen.getAllByRole("main")).toHaveLength(1);
  expect(screen.getByRole("banner")).toBeVisible();
  expect(screen.getByRole("link", { name: "Skip to content" })).toBeVisible();
}

test("unknown address inside an organization is a 404 inside the shell with a way back", async () => {
  await coreSetup("/org/21/nothing-here", "owner", ["clients"]);
  await screen.findByRole("heading", { level: 1, name: "Page not found" });
  expectInsideShell("Page not found");
  expect(screen.queryByText("You do not have access")).toBeNull();
  expect(
    screen.getByRole("link", { name: "Return to workspace" }),
  ).toHaveAttribute("href", "/org/21");
  // The workspace navigation is still available around the error.
  expect(screen.getByRole("navigation", { name: "Workspace" })).toBeVisible();
});

test("a switched-off module is Page unavailable, distinct from 404 and 403", async () => {
  await coreSetup("/org/21/payments", "owner", ["clients"]);
  await screen.findByRole("heading", { level: 1, name: "Page unavailable" });
  expectInsideShell("Page unavailable");
  expect(screen.getByText(/turned off for your organization/)).toBeVisible();
  expect(
    screen.getByText("This page is unavailable in your workspace."),
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Open Module Settings" }),
  ).toHaveAttribute("href", "/org/21/settings/modules");
  expect(
    screen.getByRole("link", { name: "Return to workspace" }),
  ).toHaveAttribute("href", "/org/21");
  expect(screen.queryByText("Page not found")).toBeNull();
  expect(screen.queryByText("You do not have access")).toBeNull();
});

test("non-admin member on a switched-off module sees Settings guidance without the settings shortcut", async () => {
  await coreSetup("/org/21/payments", "member", ["clients"]);
  await screen.findByRole("heading", { level: 1, name: "Page unavailable" });
  expectInsideShell("Page unavailable");
  expect(
    screen.getByText(/An owner or admin can turn it on in Settings/),
  ).toBeVisible();
  expect(
    screen.queryByRole("link", { name: "Open Module Settings" }),
  ).toBeNull();
});

test("an organization outside the account is a 403 inside the shell, with no organization data", async () => {
  await coreSetup("/org/999/team", "owner", ["clients"]);
  await screen.findByRole("heading", {
    level: 1,
    name: "You do not have access",
  });
  expectInsideShell("You do not have access");
  expect(
    screen.getByText("This organization is unavailable to your account."),
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Choose an organization" }),
  ).toHaveAttribute("href", "/organizations");
  expect(screen.queryByRole("navigation", { name: "Workspace" })).toBeVisible();
});

test("an unknown top-level address is a 404 inside the app shell", async () => {
  await coreSetup("/definitely/not/a/page", "owner", ["clients"]);
  await screen.findByRole("heading", { level: 1, name: "Page not found" });
  expectInsideShell("Page not found");
  expect(
    screen.getByRole("link", { name: "Return to workspace" }),
  ).toHaveAttribute("href", "/");
});

test("a crashing route renders the crash page inside the workspace shell and hides internals", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await coreSetup("/org/21/letters", "owner", ["clients", "letters"]);
  await screen.findByRole("heading", { level: 1, name: "Unable to open page" });
  expectInsideShell("Unable to open page");
  expect(screen.queryByText(/secret internals/)).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Return to workspace" }),
  ).toHaveAttribute("href", "/org/21");
  expect(screen.getByRole("navigation", { name: "Workspace" })).toBeVisible();
});
