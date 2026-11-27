import {
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  expect,
  test,
  vi,
} from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { searchAndChoose } from "../../test/select";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() =>
  server.use(
    http.get(`${base}/organizations/:id/tax-rates`, () =>
      HttpResponse.json([]),
    ),
  ),
);
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

test("explicit save reports pending and failure, retains edits, and retries without losing metadata", async () => {
  const { user } = await coreSetup("/org/21/settings/profile");
  const name = await screen.findByLabelText(/^Legal company name/);
  const save = screen.getByRole("button", { name: "Save changes" });
  expect(save).toBeDisabled();
  await user.clear(name);
  await user.type(name, "Registered Company LLC");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  server.use(
    http.put(`${base}/organizations/21`, async () => {
      writes++;
      await pending;
      return HttpResponse.json({ detail: "Try again" }, { status: 503 });
    }),
  );
  await user.click(save);
  expect(await screen.findByText("Saving…")).toBeInTheDocument();
  expect(save).toBeDisabled();
  release();
  expect(await screen.findByText("Save failed")).toBeInTheDocument();
  expect(name).toHaveValue("Registered Company LLC");
  let body: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      writes++;
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...coreOrg, ...body });
    }),
  );
  await user.click(save);
  expect(await screen.findByText("Saved ✓")).toBeInTheDocument();
  expect(writes).toBe(2);
  expect(body).toMatchObject({
    name: "Registered Company LLC",
    logo_url: "logo-kept",
    meta_json: { unknown: { keep: 1 } },
  });
  expect(save).toBeDisabled();
});

test("legacy invalid values render and validate without losing the draft", async () => {
  const { user } = await coreSetup(
    "/org/21/settings/profile",
    "owner",
    undefined,
    { ...coreOrg, email: "broken", website: "javascript:alert(1)" },
  );
  expect(await screen.findByLabelText("Work email")).toHaveValue("broken");
  expect(screen.getByLabelText("Website URL")).toHaveValue(
    "javascript:alert(1)",
  );
  fireEvent.change(screen.getByLabelText(/^Legal company name/), {
    target: { value: "Repair" },
  });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Enter a valid email address")).toBeVisible();
  expect(
    screen.getByText("Enter a website starting with http:// or https://"),
  ).toBeVisible();
});

test("viewer profile is entirely read only including previously editable country controls", async () => {
  await coreSetup("/org/21/settings/profile", "viewer");
  expect(await screen.findByLabelText(/^Legal company name/)).toBeDisabled();
  expect(screen.getByLabelText("Country")).toBeDisabled();
  expect(screen.getByLabelText("VAT-registered business")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
});

test("successful write with failed membership refresh stays Saved and offers refresh-only recovery", async () => {
  const { user, store } = await coreSetup("/org/21/settings/profile");
  const name = await screen.findByLabelText(/^Legal company name/);
  let writes = 0;
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      writes++;
      return HttpResponse.json({
        ...coreOrg,
        ...((await request.json()) as Record<string, unknown>),
      });
    }),
  );
  const refresh = vi
    .spyOn(store, "refreshOrgs")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(undefined);
  fireEvent.change(name, { target: { value: "Saved Legal LLC" } });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Saved ✓")).toBeInTheDocument();
  await user.click(
    await screen.findByRole("button", { name: "Refresh workspace list" }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(writes).toBe(1);
});

test("validation exposes a closed business-details field instead of silently blocking save", async () => {
  const { user } = await coreSetup(
    "/org/21/settings/profile",
    "owner",
    undefined,
    { ...coreOrg, founded_year: "bad-year" },
  );
  const name = await screen.findByLabelText(/^Legal company name/);
  fireEvent.change(name, { target: { value: "Repairing LLC" } });
  expect(screen.getByLabelText("Founded year")).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(
    await screen.findByText("Enter a whole year from 1800 to the current year"),
  ).toBeVisible();
  expect(screen.getByLabelText("Founded year")).toBeVisible();
});

test("Profile renders modular cards for Identity, Tax, Address, and Regional preferences", async () => {
  await coreSetup("/org/21/settings/profile");
  await screen.findByLabelText(/^Legal company name/);

  expect(screen.getByRole("heading", { level: 2, name: /Legal & Tax Registration/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Headquarters & Contact Details/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Registered Address/i })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: /Business Details & Regional Preferences/i })).toBeInTheDocument();
});

test("switching Country between India and UAE updates tax registration, composition dealer, and removes GST for UAE", async () => {
  const { user } = await coreSetup("/org/21/settings/profile", "owner", undefined, {
    ...coreOrg,
    currency: "INR",
    tax_id: "29ABCDE1234F1Z5",
    meta_json: { country: "IN" },
  });
  expect(await screen.findByLabelText("GSTIN")).toBeInTheDocument();
  expect(screen.getByLabelText("GST-registered business")).toBeInTheDocument();
  expect(screen.getByLabelText("Composition scheme dealer")).toBeInTheDocument();

  const countrySelect = screen.getByLabelText("Country");
  await searchAndChoose(
    user,
    countrySelect,
    "United Arab Emirates",
    "United Arab Emirates",
  );

  expect(
    await screen.findByLabelText(/Tax registration number \(TRN\)/),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("VAT-registered business")).toBeInTheDocument();
  expect(screen.queryByLabelText("GSTIN")).toBeNull();
  expect(screen.queryByLabelText("Composition scheme dealer")).toBeNull();
  const profileForm = screen
    .getByRole("button", { name: "Save changes" })
    .closest("form");
  expect(profileForm?.textContent ?? "").not.toMatch(/\b(GST|GSTIN)\b/i);
});
