/* eslint-disable local/feature-policy -- the tests type and compare a user-chosen brand colour (user data, not a theme colour) */
import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { chooseOption, optionLabels, shownOption } from "../../test/select";
import { pdfLayoutLabels } from "../documents/templates/pdf-layouts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

/** Opens Settings > Branding and records what the organization update sends. */
async function branding(org: Record<string, unknown> = coreOrg) {
  const view = await coreSetup("/org/21/settings/branding", "owner", undefined, org);
  const sent: Record<string, unknown>[] = [];
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      return HttpResponse.json({ ...org, ...body });
    }),
  );
  const hex = (await screen.findByLabelText(
    "Brand accent color hex code",
  )) as HTMLInputElement;
  return { ...view, sent, hex };
}

test("a brand colour stored without # shows as #RRGGBB and is saved back without #", async () => {
  const { user, sent, hex } = await branding();
  // Legacy storage ("12467F") displays normalised, uppercase, with the #.
  expect(hex).toHaveValue("#12467F");
  // Saving without touching the colour leaves the stored value exactly as it was.
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Changes saved.");
  expect(sent.at(-1)?.brand_color).toBe("12467F");
});

test("picking one of the six swatches stores its colour without #", async () => {
  const { user, sent } = await branding();
  const swatches = screen
    .getAllByRole("button")
    .filter((button) => button.classList.contains("color-field-swatch"));
  expect(swatches.map((button) => button.getAttribute("aria-label"))).toEqual([
    "#0F3284",
    "#1E293B",
    "#4F46E5",
    "#059669",
    "#D97706",
    "#DC2626",
  ]);
  await user.click(screen.getByRole("button", { name: "#059669" }));
  expect(screen.getByRole("button", { name: "#059669" })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Changes saved.");
  expect(sent.at(-1)?.brand_color).toBe("059669");
});

test("typing a hex code with or without # stores uppercase RRGGBB without #", async () => {
  const { user, sent, hex } = await branding();
  await user.clear(hex);
  await user.type(hex, "#1a73e8");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Changes saved.");
  expect(sent.at(-1)?.brand_color).toBe("1A73E8");

  await user.clear(hex);
  await user.type(hex, "bada55");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent.at(-1)?.brand_color).toBe("BADA55");
});

test("a half-typed colour is an error on screen and never reaches the form", async () => {
  const { user, sent, hex } = await branding();
  await user.clear(hex);
  await user.type(hex, "#12");
  expect(await screen.findByText("Enter a colour like #1A73E8")).toBeVisible();
  expect(sent).toHaveLength(0);
});

test("the default PDF template offers the honest layout names and explains the chosen one", async () => {
  const { user, sent } = await branding({ ...coreOrg, default_pdf_template: "classic_corporate" });
  const select = await screen.findByLabelText("Default PDF template");
  expect(await optionLabels(user, select)).toEqual(
    pdfLayoutLabels
      .filter((layout) => layout.id !== "construction_subcontractor")
      .map((layout) => layout.label),
  );
  expect(shownOption(select)).toBe("Classic corporate");
  expect(screen.getByText("Wide page margins and boxed totals.")).toBeVisible();

  await chooseOption(user, select, "Compact");
  expect(screen.getByText("The narrowest margins, so more fits on a page.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Changes saved.");
  // The stored id is the layout id, whatever the label says.
  expect(sent.at(-1)?.default_pdf_template).toBe("compact_clean");
});

test("progressive billing unlocks the Subcontractor & Contracting PDF layout", async () => {
  const { user } = await coreSetup(
    "/org/21/settings/branding",
    "owner",
    ["clients", "projects", "invoices", "quotes"],
    { ...coreOrg, meta_json: { ...coreOrg.meta_json, features: { milestone_billing: true } } },
  );
  const select = await screen.findByLabelText("Default PDF template");
  expect(await optionLabels(user, select)).toEqual(
    pdfLayoutLabels.map((layout) => layout.label),
  );
});

test("Branding section renders Brand Appearance and Official Document Assets cards", async () => {
  await coreSetup("/org/21/settings/branding");
  await screen.findByLabelText("Brand accent color hex code");

  expect(screen.getByRole("heading", { level: 2, name: /Brand Appearance/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Official Document Assets/i })).toBeInTheDocument();
});
