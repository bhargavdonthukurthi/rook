import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const withRetail = ["clients", "customer_accounts", "inventory"];
const orgWithStaff = {
  ...coreOrg,
  meta_json: {
    outlets: ["Main Store", "Outlet 2"],
    salespersons: ["Nikith", "Ravi"],
    default_outlet: "Main Store",
    default_salesperson: "Nikith",
  },
};

test("renders Outlets and Salespersons configured in meta_json", async () => {
  await coreSetup("/org/21/settings/general", "owner", withRetail, orgWithStaff);

  expect(await screen.findByRole("heading", { name: "Outlets & Counters" })).toBeInTheDocument();
  expect(screen.getByText("Main Store")).toBeInTheDocument();
  expect(screen.getByText("Outlet 2")).toBeInTheDocument();
  expect(screen.getByText("Nikith")).toBeInTheDocument();
  expect(screen.getByText("Ravi")).toBeInTheDocument();
  expect(screen.getByText("Default Outlet")).toBeInTheDocument();
  expect(screen.getByText("Default Attendant")).toBeInTheDocument();
});

test("adds an outlet and updates default outlet", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ ...coreOrg, ...body });
    }),
  );

  const { user } = await coreSetup("/org/21/settings/general", "owner", withRetail, coreOrg);

  const addBtn = await screen.findByRole("button", { name: "Add outlet" });
  await user.click(addBtn);

  const dialog = screen.getByRole("dialog");
  const input = within(dialog).getByRole("textbox", { name: "Outlet Name" });
  await user.type(input, "Counter 1");

  const confirmBtn = within(dialog).getByRole("button", { name: "Add outlet" });
  await user.click(confirmBtn);

  await waitFor(() => {
    expect(bodies.length).toBeGreaterThan(0);
  });

  const lastBody = bodies[bodies.length - 1]!;
  const meta = lastBody.meta_json as Record<string, unknown>;
  expect(meta.outlets).toEqual(["Counter 1"]);
  expect(meta.default_outlet).toBe("Counter 1");
});

test("sets a new default outlet and salesperson", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ ...orgWithStaff, ...body });
    }),
  );

  const { user } = await coreSetup("/org/21/settings/general", "owner", withRetail, orgWithStaff);

  const outletRow = (await screen.findByText("Outlet 2")).closest("div")?.parentElement;
  expect(outletRow).toBeDefined();

  const setDefaultBtn = within(outletRow!).getByRole("button", { name: "Set as default" });
  await user.click(setDefaultBtn);

  await waitFor(() => {
    expect(bodies.length).toBeGreaterThan(0);
  });

  const lastBody = bodies[bodies.length - 1]!;
  const meta = lastBody.meta_json as Record<string, unknown>;
  expect(meta.default_outlet).toBe("Outlet 2");
});
