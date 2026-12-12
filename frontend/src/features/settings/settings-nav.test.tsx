import {
  beforeAll,
  afterAll,
  afterEach,
  beforeEach,
  expect,
  test,
} from "vitest";
import { screen, within } from "@testing-library/react";
import { coreSetup } from "../../test/core-fixtures";
import { chooseOption, searchAndChoose, shownOption } from "../../test/select";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() =>
  server.use(
    http.get(`${base}/organizations/:id/tax-rates`, () =>
      HttpResponse.json([]),
    ),
  ),
);
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("settings has one section title and no duplicate team destination or false persistence claim", async () => {
  await coreSetup("/org/21/settings/profile");
  expect(
    await screen.findByRole("heading", {
      name: "Organization Profile",
      level: 1,
    }),
  ).toBeInTheDocument();
  const navigation = screen.getByRole("navigation", {
    name: "Settings sections",
  });
  expect(
    within(navigation).queryByRole("link", { name: /Team & Accounts/ }),
  ).toBeNull();
  expect(screen.queryByText("Real-time persistence")).toBeNull();
  expect(screen.queryByText("Presets")).toBeNull();
  expect(screen.getAllByRole("main")).toHaveLength(1);
});
test("section selector preserves deep links and shows the selected section", async () => {
  const { user, router } = await coreSetup("/org/21/settings/preferences");
  const selector = await screen.findByRole("combobox", {
    name: "Settings section",
  });
  expect(shownOption(selector)).toBe("General Preferences");
  await chooseOption(user, selector, "Taxes & VAT");
  expect(
    await screen.findByRole("heading", { name: "Taxes & VAT", level: 1 }),
  ).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/org/21/settings/taxes");
  expect(screen.getByRole("link", { name: "Taxes & VAT" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});
test("section selector is searchable by section name and by its group title", async () => {
  const { user, router } = await coreSetup("/org/21/settings/preferences");
  const selector = await screen.findByRole("combobox", {
    name: "Settings section",
  });
  await searchAndChoose(user, selector, "vat", "Taxes & VAT");
  await screen.findByRole("heading", { name: "Taxes & VAT", level: 1 });
  expect(router.state.location.pathname).toBe("/org/21/settings/taxes");
  // Typing a group title offers the sections inside that group.
  await user.click(selector);
  await user.clear(selector);
  await user.type(selector, "Workspace");
  const listbox = await screen.findByRole("listbox");
  expect(within(listbox).getAllByRole("option").length).toBeGreaterThan(0);
});
