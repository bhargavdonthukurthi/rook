import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse, type JsonBodyType } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
import {
  accountModules,
  listResponse,
  statementResponse,
} from "../../test/account-fixtures";
import {
  captureDownloads,
  csvBody,
  exportRoute,
  fileFor,
} from "../../test/export-fixtures";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  server.resetHandlers();
});
afterAll(() => server.close());

const accounts = `${base}/organizations/21/customer-accounts`;

async function open(path: string, role: Role) {
  cleanup();
  server.use(
    http.get(accounts, () => HttpResponse.json(listResponse)),
    http.get(`${accounts}/4/statement`, () =>
      HttpResponse.json(statementResponse as unknown as JsonBodyType),
    ),
    http.get(`${base}/organizations/21/items`, () =>
      HttpResponse.json({ data: [], total: 0, limit: 20, offset: 0 }),
    ),
  );
  return coreSetup(path, role, accountModules);
}

test("the customer list offers Export to owner, admin, member and viewer, never to a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["admin", true],
    ["member", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    await open("/org/21/customer_accounts", role);
    await screen.findByRole("link", { name: "Short Client" });
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("Export downloads the customers CSV with the current filters and saves customers-<date>.csv", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open(
    "/org/21/customer_accounts?show=overdue&table.q=short",
    "owner",
  );
  server.use(exportRoute("customer-accounts/export", requests));
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests).toHaveLength(1);
  expect(requests[0]!.pathname).toBe(
    "/api/v1/organizations/21/customer-accounts/export",
  );
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    q: "short",
    overdue: "true",
  });
  expect(saved).toHaveLength(1);
  expect(saved[0]!.name).toBe(fileFor("customers"));
  // The bytes are saved untouched, byte-order mark included (Excel needs it to read UTF-8).
  const bytes = new Uint8Array(await saved[0]!.blob.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe(
    csvBody,
  );
});

test("the owing filter is sent as only_owing and no filter sends no parameters", async () => {
  const requests: URL[] = [];
  captureDownloads();
  const { user } = await open("/org/21/customer_accounts?show=owing", "member");
  server.use(exportRoute("customer-accounts/export", requests));
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    only_owing: "true",
  });
  requests.length = 0;
  const second = await open("/org/21/customer_accounts", "member");
  server.use(exportRoute("customer-accounts/export", requests));
  await screen.findByRole("link", { name: "Short Client" });
  await second.user.click(screen.getByRole("button", { name: "Export" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect([...requests[0]!.searchParams.keys()]).toEqual([]);
});

test("the button is busy while the file is fetched, and a failure is shown as the server's plain message", async () => {
  captureDownloads();
  let release: (() => void) | undefined;
  const { user } = await open("/org/21/customer_accounts", "owner");
  server.use(
    http.get(`${accounts}/export`, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json(
        {
          detail:
            "This export has more than 100,000 rows; narrow the filters and try again",
        },
        { status: 422 },
      );
    }),
  );
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "Export" }));
  const busy = await screen.findByRole("button", { name: "Export" });
  await waitFor(() => expect(busy).toHaveAttribute("aria-busy", "true"));
  expect(busy).toBeDisabled();
  release?.();
  await screen.findByText(
    "This export has more than 100,000 rows; narrow the filters and try again",
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Export" })).toBeEnabled(),
  );
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

test("a refusal (403) is reported and nothing is saved", async () => {
  const saved = captureDownloads();
  const { user } = await open("/org/21/customer_accounts", "viewer");
  server.use(
    http.get(`${accounts}/export`, () =>
      HttpResponse.json(
        { detail: "Your organization role cannot perform this action" },
        { status: 403 },
      ),
    ),
  );
  await screen.findByRole("link", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Your organization role cannot perform this action");
  expect(saved).toEqual([]);
});

test("the Export button explains itself in a tooltip", async () => {
  const { user } = await open("/org/21/customer_accounts", "owner");
  await screen.findByRole("link", { name: "Short Client" });
  await user.hover(screen.getByRole("button", { name: "Export" }));
  expect(await screen.findByRole("tooltip")).toHaveTextContent(
    "Download as CSV for Excel",
  );
});

test("the statement exports the customer's statement for the range on screen", async () => {
  const requests: URL[] = [];
  const saved = captureDownloads();
  const { user } = await open(
    "/org/21/customer_accounts/4?from=2026-10-01&to=2026-10-31",
    "member",
  );
  server.use(exportRoute("customer-accounts/4/statement/export", requests));
  await screen.findByRole("heading", { name: "Short Client" });
  await user.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByText("Export ready.");
  expect(requests[0]!.pathname).toBe(
    "/api/v1/organizations/21/customer-accounts/4/statement/export",
  );
  expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
    from: "2026-10-01",
    to: "2026-10-31",
  });
  expect(saved[0]!.name).toBe(fileFor("statement-short-client"));
});

test("the statement shows Export to every read role and hides it from a cashier", async () => {
  for (const [role, shown] of [
    ["owner", true],
    ["viewer", true],
    ["cashier", false],
  ] as const) {
    await open("/org/21/customer_accounts/4", role);
    await screen.findByRole("heading", {
      name: role === "cashier" ? "Legal Client" : "Short Client",
    });
    expect(!!screen.queryByRole("button", { name: "Export" }), role).toBe(
      shown,
    );
  }
});

test("with the Over credit limit filter on, Export is off and says why: the export has no such filter", async () => {
  const requests: URL[] = [];
  captureDownloads();
  await open("/org/21/customer_accounts?show=over_limit", "owner");
  server.use(exportRoute("customer-accounts/export", requests));
  await screen.findByRole("link", { name: "Short Client" });
  const button = screen.getByRole("button", { name: "Export" });
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(
    "Clear the over credit limit filter to export",
  );
  expect(requests).toEqual([]);
});
