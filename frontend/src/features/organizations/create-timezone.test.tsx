import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function browserZone(zone: string) {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(
    function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), timeZone: zone };
    },
  );
}

test("the create form preselects the browser timezone and sends it", async () => {
  browserZone("Asia/Kolkata");
  const { user } = await coreSetup("/organizations/new");
  const zone = await screen.findByLabelText("Timezone");
  expect(zone).toHaveDisplayValue("Asia/Kolkata (UTC+05:30)");
  let body: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...coreOrg, id: 33, name: "Shop" });
    }),
  );
  fireEvent.change(screen.getByLabelText(/^Company name/), {
    target: { value: "Shop" },
  });
  await user.click(screen.getByRole("button", { name: "Create organization" }));
  await waitFor(() => expect(body).toBeDefined());
  expect(body!.timezone).toBe("Asia/Kolkata");
});

test("a browser that cannot say its timezone starts on UTC", async () => {
  browserZone("IST");
  await coreSetup("/organizations/new");
  expect(await screen.findByLabelText("Timezone")).toHaveDisplayValue("UTC (UTC+00:00)");
});
