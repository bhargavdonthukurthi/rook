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
  expect(selector).toHaveValue("general");
  await user.selectOptions(selector, "taxes");
  expect(
    await screen.findByRole("heading", { name: "Taxes & VAT", level: 1 }),
  ).toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/org/21/settings/taxes");
  expect(screen.getByRole("link", { name: "Taxes & VAT" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});
