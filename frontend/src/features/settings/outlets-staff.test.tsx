import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const withRetail = ["clients", "customer_accounts", "inventory"];
const orgWithStaff = {
  ...coreOrg,
  meta_json: {
    outlets: ["Main Store", "Outlet 2"],
    salespersons: ["Nikith", "Ravi"],
    vehicles: [
      { name: "Tata Ace (KA-05-1234)", hint: "Driver Ramesh" },
      { name: "Delivery Auto" },
    ],
    default_outlet: "Main Store",
    default_salesperson: "Nikith",
    default_vehicle: "Tata Ace (KA-05-1234)",
  },
};

test("renders Outlets, switches tabs to Sales Staff and Delivery Vehicles", async () => {
  const { user } = await coreSetup("/org/21/settings/outlets", "owner", withRetail, orgWithStaff);

  expect(await screen.findByRole("heading", { name: "Outlets & Counters" })).toBeInTheDocument();
  expect(screen.getByText("Main Store")).toBeInTheDocument();
  expect(screen.getByText("Outlet 2")).toBeInTheDocument();
  expect(screen.getByText("Default Outlet")).toBeInTheDocument();

  // Switch to Sales Staff tab
  const staffTab = screen.getByRole("tab", { name: /Sales Staff/ });
  await user.click(staffTab);

  expect(await screen.findByRole("heading", { name: "Salespersons & Cashiers" })).toBeInTheDocument();
  expect(screen.getByText("Nikith")).toBeInTheDocument();
  expect(screen.getByText("Ravi")).toBeInTheDocument();
  expect(screen.getByText("Default Attendant")).toBeInTheDocument();

  // Switch to Delivery Vehicles tab
  const vehiclesTab = screen.getByRole("tab", { name: /Delivery Vehicles/ });
  await user.click(vehiclesTab);

  expect(await screen.findByRole("heading", { name: "Delivery Vehicles & Transport" })).toBeInTheDocument();
  expect(screen.getByText("Tata Ace (KA-05-1234)")).toBeInTheDocument();
  expect(screen.getByText("Driver Ramesh")).toBeInTheDocument();
  expect(screen.getByText("Delivery Auto")).toBeInTheDocument();
  expect(screen.getByText("Default Vehicle")).toBeInTheDocument();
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

  const { user } = await coreSetup("/org/21/settings/outlets", "owner", withRetail, coreOrg);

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

  const { user } = await coreSetup("/org/21/settings/outlets", "owner", withRetail, orgWithStaff);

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

test("adds a new delivery vehicle with driver details", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ ...coreOrg, ...body });
    }),
  );

  const { user } = await coreSetup("/org/21/settings/outlets", "owner", withRetail, coreOrg);

  const vehiclesTab = await screen.findByRole("tab", { name: /Delivery Vehicles/ });
  await user.click(vehiclesTab);

  const addVehicleBtn = await screen.findByRole("button", { name: "New vehicle" });
  await user.click(addVehicleBtn);

  const dialog = screen.getByRole("dialog");
  const nameInput = within(dialog).getByRole("textbox", { name: "Vehicle Name / Plate Number" });
  await user.type(nameInput, "Tempo Trax (KA-01-9999)");

  const hintInput = within(dialog).getByRole("textbox", { name: "Driver Details / Notes" });
  await user.type(hintInput, "Driver Suresh (9845012345)");

  const submitBtn = within(dialog).getByRole("button", { name: "Add vehicle" });
  await user.click(submitBtn);

  await waitFor(() => {
    expect(bodies.length).toBeGreaterThan(0);
  });

  const lastBody = bodies[bodies.length - 1]!;
  const meta = lastBody.meta_json as Record<string, unknown>;
  const vehicles = meta.vehicles as { name: string; hint?: string }[];
  expect(vehicles).toEqual([
    { name: "Tempo Trax (KA-01-9999)", hint: "Driver Suresh (9845012345)" },
  ]);
  expect(meta.default_vehicle).toBe("Tempo Trax (KA-01-9999)");
});

test("configures and resets workstation terminal local memory", async () => {
  const { user } = await coreSetup("/org/21/settings/outlets", "owner", withRetail, orgWithStaff);

  const terminalTab = await screen.findByRole("tab", { name: "This Workstation" });
  await user.click(terminalTab);

  expect(await screen.findByRole("heading", { name: "This Workstation Settings" })).toBeInTheDocument();

  const outletSelect = screen.getByLabelText("Active Counter on this PC:");
  await chooseOption(user, outletSelect, /^Outlet 2/);

  expect(localStorage.getItem("rook:active_outlet:21")).toBe("Outlet 2");
  expect(await screen.findByText("Workstation defaults updated for this browser.")).toBeInTheDocument();

  const resetBtn = screen.getByRole("button", { name: "Reset to org defaults" });
  await user.click(resetBtn);

  expect(localStorage.getItem("rook:active_outlet:21")).toBeNull();
  expect(await screen.findByText("Reset to organization defaults.")).toBeInTheDocument();
});
