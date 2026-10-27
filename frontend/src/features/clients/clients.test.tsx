import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import {
  coreSetup,
  coreClient,
  coreProject,
  coreInvoice,
} from "../../test/core-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("client edit/delete/new invoice retains legal and display metadata and real list updates", async () => {
  let clients = [coreClient],
    body: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/clients");
  server.use(
    http.get(`${base}/organizations/21/clients`, () =>
      HttpResponse.json(clients),
    ),
    http.put(`${base}/organizations/21/clients/4`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      clients = [{ ...coreClient, ...body }];
      return HttpResponse.json(clients[0]);
    }),
    http.delete(`${base}/organizations/21/clients/4`, () => {
      clients = [];
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Edit client" }));
  const dialog = screen.getByRole("dialog");
  await user.clear(within(dialog).getByLabelText(/^Display name/));
  await user.type(
    within(dialog).getByLabelText(/^Display name/),
    "Changed Short",
  );
  await user.click(within(dialog).getByRole("button", { name: "Save client" }));
  await screen.findByRole("link", { name: "Changed Short" });
  expect(body?.meta_json).toMatchObject({
    keep: 1,
    display_name: "Changed Short",
    salutation: "The Manager",
  });
  expect(screen.getByRole("link", { name: "New invoice" })).toHaveAttribute(
    "href",
    "/org/21/invoices/new?clientId=4",
  );
  await user.click(screen.getByRole("button", { name: "Delete client" }));
  await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await waitFor(() => expect(screen.queryByText("Changed Short")).toBeNull());
  await waitFor(() => expect(document.body.style.pointerEvents).not.toBe("none"));
});
test("client detail groups transaction currencies and shows original statement inclusion; disabled modules do not load", async () => {
  const { router } = await coreSetup("/org/21/clients/4", "owner", [
    "clients",
    "projects",
    "invoices",
  ]);
  let quotes = 0;
  server.use(
    http.get(`${base}/organizations/21/documents`, ({ request }) => {
      if (new URL(request.url).searchParams.get("kind") === "quote") quotes++;
      return HttpResponse.json([
        coreInvoice,
        {
          ...coreInvoice,
          id: 9,
          currency: "JPY",
          status: "void",
          total_minor: 7,
          balance_due_minor: 0,
          meta_json: { currency: "KWD" },
        },
      ]);
    }),
  );
  await screen.findByRole("heading", { name: "Short Client" });
  expect(
    await screen.findByText("Stored document currency is used.", {
      exact: false,
    }),
  ).toBeVisible();
  expect(screen.getByRole("region", { name: "USD summary" })).toHaveTextContent(
    "$20.00",
  );
  expect(screen.getByRole("region", { name: "KWD summary" })).toHaveTextContent(
    "100.000",
  );
  expect(screen.getByRole("region", { name: "JPY summary" })).toHaveTextContent(
    "7",
  );
  expect(quotes).toBe(0);
  expect(screen.getByText("Quotes module is disabled.")).toBeVisible();
  await act(() => router.navigate("/org/22/clients"));
  expect(screen.queryByText(coreProject.name)).toBeNull();
});

test("member creates client through real POST with legal name and display metadata", async () => {
  const { user } = await coreSetup("/org/21/clients", "member");
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.post(`${base}/organizations/21/clients`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: 10, ...saved });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Add client" }));
  await user.type(screen.getByLabelText(/^Legal name/), "New Client");
  await user.type(screen.getByLabelText(/^Display name/), "New");
  await user.click(screen.getByRole("button", { name: "Save client" }));
  await waitFor(() =>
    expect(saved).toMatchObject({
      name: "New Client",
      status: "Active",
      meta_json: { display_name: "New" },
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).not.toHaveProperty("id");
});

test("disabled project module cannot imply zero contract history in statement totals", async () => {
  await coreSetup("/org/21/clients/4", "owner", ["clients", "invoices"]);
  await screen.findByRole("heading", { name: "Short Client" });
  expect(await screen.findByText("Projects module is disabled.")).toBeVisible();
  await screen.findByRole("link", { name: "INV-6" });
  expect(screen.queryByRole("region", { name: "USD summary" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "View Statement of Account PDF" }),
  ).toBeDisabled();
});
