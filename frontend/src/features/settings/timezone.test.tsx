import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { orgSchema } from "../../api/contracts";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { searchAndChoose } from "../../test/select";
import { profileDefaults, profilePatch, profileSchema, profileTimezone } from "./schemas";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() =>
  server.use(
    http.get(`${base}/organizations/:id/tax-rates`, () => HttpResponse.json([])),
  ),
);
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const org = (extra: Record<string, unknown> = {}) =>
  orgSchema.parse({
    id: 1,
    slug: "shop",
    plan_id: "trial",
    name: "Shop",
    currency: "INR",
    business_type: "retail",
    meta_json: {},
    ...extra,
  });

test("the organization schema reads the timezone and an older server without it still parses", () => {
  expect(org({ timezone: "Asia/Kolkata" }).timezone).toBe("Asia/Kolkata");
  expect(org().timezone).toBeUndefined();
});

test("the real timezone is the top-level field; a valid legacy meta_json one is only a display fallback while that is UTC", () => {
  expect(profileTimezone(org({ timezone: "Asia/Kolkata" }))).toBe("Asia/Kolkata");
  expect(profileTimezone(org({ timezone: "UTC", meta_json: { timezone: "Asia/Dubai" } }))).toBe("Asia/Dubai");
  expect(profileTimezone(org({ meta_json: { timezone: "Asia/Dubai" } }))).toBe("Asia/Dubai");
  // The top-level value wins once it is set; an invalid legacy name is ignored.
  expect(
    profileTimezone(org({ timezone: "America/New_York", meta_json: { timezone: "Asia/Dubai" } })),
  ).toBe("America/New_York");
  expect(profileTimezone(org({ meta_json: { timezone: "Legacy/Region" } }))).toBe("UTC");
});

test("the patch sends the top-level timezone only when the person changed it, and never deletes legacy data", () => {
  const loaded = org({ timezone: "UTC", meta_json: { timezone: "Asia/Dubai", keep: 1 } });
  const form = profileDefaults(loaded);
  expect(form.timezone).toBe("Asia/Dubai");
  // Untouched: the legacy fallback is not written to the real field.
  const same = profilePatch(form, loaded.meta_json, profileTimezone(loaded));
  expect(same).not.toHaveProperty("timezone");
  expect(same.meta_json).toMatchObject({ keep: 1, timezone: "Asia/Dubai" });
  const changed = profilePatch({ ...form, timezone: "Asia/Kolkata" }, loaded.meta_json, profileTimezone(loaded));
  expect(changed.timezone).toBe("Asia/Kolkata");
  expect(changed.meta_json).toMatchObject({ keep: 1, timezone: "Asia/Kolkata" });
});

test("the profile schema accepts IANA names and rejects abbreviations and offsets", () => {
  const base = profileDefaults(org());
  for (const zone of ["UTC", "Asia/Kolkata", "America/New_York"])
    expect(profileSchema.safeParse({ ...base, timezone: zone }).success).toBe(true);
  for (const zone of ["IST", "UTC+5", "Not/AZone"])
    expect(profileSchema.safeParse({ ...base, timezone: zone }).success).toBe(false);
});

async function openRegional(role: "owner" | "viewer" = "owner", timezone = "UTC") {
  const setup = await coreSetup("/org/21/settings/profile", role, undefined, {
    ...coreOrg,
    timezone,
  });
  await screen.findByLabelText(/^Legal company name/);
  await setup.user.click(screen.getByText("Business details & regional preferences"));
  return setup;
}

test("the Timezone select saves only the changed zone field and says what it is used for", async () => {
  const { user } = await openRegional();
  const zone = screen.getByLabelText("Timezone");
  expect(zone).toHaveDisplayValue(/^UTC/);
  expect(screen.getByText("Used for today's date, overdue days and daily totals.")).toBeInTheDocument();
  let body: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...coreOrg, ...body });
    }),
  );
  await searchAndChoose(user, zone, "Kolk", /^Asia\/Kolkata \(UTC\+05:30\)$/);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(body).toBeDefined());
  expect(body!.timezone).toBe("Asia/Kolkata");
});

test("saving another profile field does not send the timezone", async () => {
  const { user } = await openRegional("owner", "Asia/Kolkata");
  let body: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...coreOrg, ...body });
    }),
  );
  fireEvent.change(screen.getByLabelText(/^Legal company name/), { target: { value: "Renamed LLC" } });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(body).toBeDefined());
  expect(body).not.toHaveProperty("timezone");
  expect(body!.name).toBe("Renamed LLC");
});

test("a viewer sees the timezone but cannot change it", async () => {
  await openRegional("viewer", "Asia/Kolkata");
  expect(screen.getByLabelText("Timezone")).toBeDisabled();
  expect(screen.getByLabelText("Timezone")).toHaveDisplayValue("Asia/Kolkata (UTC+05:30)");
});

