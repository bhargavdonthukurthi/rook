import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { base, server } from "../../test/identity-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test.each(["", "12345", null, {}])(
  "UAE positive tax with invalid registration %s is blocked before POST with a profile repair link",
  async (taxId) => {
    let writes = 0;
    server.use(
      http.get(`${base}/organizations/21/tax-rates`, () =>
        HttpResponse.json([]),
      ),
      http.post(`${base}/organizations/21/tax-rates`, async ({ request }) => {
        writes++;
        return HttpResponse.json({
          id: 1,
          ...((await request.json()) as object),
        });
      }),
    );
    const { user } = await coreSetup(
      "/org/21/settings/taxes",
      "owner",
      undefined,
      {
        ...coreOrg,
        tax_id: taxId,
        meta_json: { ...coreOrg.meta_json, country: "U.A.E." },
      },
    );
    await user.click(
      await screen.findByRole("button", { name: "Add tax rate" }),
    );
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name/), "VAT");
    await user.type(within(dialog).getByLabelText(/^Percent/), "5");
    await user.click(
      within(dialog).getByRole("button", { name: "Save tax rate" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /15.digit.*TRN/i,
    );
    expect(
      within(dialog).getByRole("link", { name: /organization profile/i }),
    ).toHaveAttribute("href", "/org/21/settings/profile");
    expect(within(dialog).getByLabelText(/^Percent/)).not.toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(writes).toBe(0);
  },
);
test.each([
  { country: "AE", taxId: "100123456789012", percent: "5" },
  { country: "US", taxId: "", percent: "5" },
  { country: "AE", taxId: "", percent: "0" },
])(
  "tax save remains available for $country with TRN '$taxId' and $percent percent",
  async ({ country, taxId, percent }) => {
    const bodies: unknown[] = [];
    server.use(
      http.get(`${base}/organizations/21/tax-rates`, () =>
        HttpResponse.json([]),
      ),
      http.post(`${base}/organizations/21/tax-rates`, async ({ request }) => {
        const body = await request.json();
        bodies.push(body);
        return HttpResponse.json({ id: 1, ...(body as object) });
      }),
    );
    const { user } = await coreSetup(
      "/org/21/settings/taxes",
      "owner",
      undefined,
      { ...coreOrg, tax_id: taxId, meta_json: { country } },
    );
    await user.click(
      await screen.findByRole("button", { name: "Add tax rate" }),
    );
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name/), "Tax");
    await user.type(within(dialog).getByLabelText(/^Percent/), percent);
    await user.click(
      within(dialog).getByRole("button", { name: "Save tax rate" }),
    );
    await waitFor(() =>
      expect(bodies).toEqual([
        { name: "Tax", percent: Number(percent), is_default: false },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
);
test("an existing UAE tax can be changed to zero while its organization is missing registration", async () => {
  const bodies: unknown[] = [];
  server.use(
    http.get(`${base}/organizations/21/tax-rates`, () =>
      HttpResponse.json([
        { id: 4, name: "VAT", percent: 5, is_default: false },
      ]),
    ),
    http.put(`${base}/organizations/21/tax-rates/4`, async ({ request }) => {
      const body = await request.json();
      bodies.push(body);
      return HttpResponse.json({ id: 4, ...(body as object) });
    }),
  );
  const { user } = await coreSetup(
    "/org/21/settings/taxes",
    "owner",
    undefined,
    { ...coreOrg, tax_id: "", meta_json: { country: "AE" } },
  );
  await user.click(await screen.findByRole("button", { name: "Edit VAT" }));
  const dialog = screen.getByRole("dialog");
  await user.clear(within(dialog).getByLabelText(/^Percent/));
  await user.type(within(dialog).getByLabelText(/^Percent/), "0");
  await user.click(
    within(dialog).getByRole("button", { name: "Save tax rate" }),
  );
  await waitFor(() =>
    expect(bodies).toEqual([{ name: "VAT", percent: 0, is_default: false }]),
  );
});
