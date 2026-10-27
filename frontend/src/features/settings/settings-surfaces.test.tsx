import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test.each([
  ["notifications", "notification-drafts", "No pending notification drafts."],
  ["security", "events", "No audit events in the selected date range."],
  [
    "api",
    "api-keys",
    "No API keys yet.",
  ],
])(
  "%s shows a compact loaded empty state without pagination",
  async (route, endpoint, message) => {
    server.use(
      http.get(`${base}/organizations/21/${endpoint}`, () =>
        HttpResponse.json([]),
      ),
      http.get(`${base}/organizations/21/api-keys/scopes`, () =>
        HttpResponse.json([]),
      ),
    );
    await coreSetup(`/org/21/settings/${route}`);
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  },
);

test("notification query failures retain the table error and retry instead of an empty state", async () => {
  server.use(
    http.get(`${base}/organizations/21/notification-drafts`, () =>
      HttpResponse.json({ detail: "Queue unavailable" }, { status: 403 }),
    ),
  );
  await coreSetup("/org/21/settings/notifications");
  expect(
    await screen.findByText(
      "You do not have permission to perform this action.",
    ),
  ).toBeVisible();
  expect(screen.queryByText("No pending notification drafts.")).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("actor filtering keeps the shared table when the underlying audit result has rows", async () => {
  server.use(
    http.get(`${base}/organizations/21/events`, () =>
      HttpResponse.json([
        {
          id: 1,
          event_type: "auth.login_success",
          actor_name: "Alex",
          created_at: "2026-10-26T12:00:00Z",
        },
      ]),
    ),
  );
  const { user } = await coreSetup("/org/21/settings/security");
  await screen.findByText("Alex");
  await user.type(
    screen.getByRole("searchbox", { name: "Actor search" }),
    "Nobody",
  );
  expect(screen.queryByText("Alex")).toBeNull();
  expect(screen.getByRole("table", { name: "Audit events" })).toBeVisible();
  expect(
    screen.queryByText("No audit events in the selected date range."),
  ).toBeNull();
});
