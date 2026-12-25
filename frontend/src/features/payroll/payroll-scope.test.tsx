import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { useState } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { AuthProvider } from "../../auth/provider";
import { queryKey } from "../../auth/session";
import { WorkspaceContext } from "../../app/workspace-context";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";
import { chooseOption } from "../../test/select";
import { PreparePayrollDialog } from "./prepare-payroll";
import { usePayrollCapabilities } from "./hooks";
import { payrollRunSchema, runDefaults, runFormSchema } from "./model";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const run = {
  id: 1,
  org_id: 21,
  run_number: "PAY-1",
  title: "October Payroll",
  period_start: "2026-10-01",
  period_end: "2026-10-31",
  pay_date: "2026-11-05",
  currency: "KWD",
  status: "DRAFT",
  meta_json: { keep: 1 },
};
test("legacy absent and null employee scope decode as all eligible", () => {
  expect(payrollRunSchema.parse(run).employee_ids).toBeNull();
  expect(payrollRunSchema.parse(run).employee_ids_invalid).toBe(false);
  expect(
    payrollRunSchema.parse({ ...run, employee_ids: null }).employee_ids,
  ).toBeNull();
  expect(
    payrollRunSchema.parse({ ...run, employee_ids: [7, 8] }).employee_ids,
  ).toEqual([7, 8]);
  expect(
    payrollRunSchema.parse({
      ...run,
      employee_ids: null,
      employee_ids_invalid: true,
    }),
  ).toMatchObject({
    employee_ids: null,
    employee_ids_invalid: true,
  });
});
test("invalid saved employee selection warns clearly and resets only on explicit save", async () => {
  let updated: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/payroll-runs/1`, () =>
      HttpResponse.json({
        ...run,
        employee_ids: null,
        employee_ids_invalid: true,
      }),
    ),
    http.get(`${base}/organizations/21/payslips`, () => HttpResponse.json([])),
    http.put(`${base}/organizations/21/payroll-runs/1`, async ({ request }) => {
      updated = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...run,
        ...updated,
        employee_ids_invalid: false,
      });
    }),
  );
  const app = await coreSetup("/org/21/payroll/1", "owner", [
    "employees",
    "payroll",
  ]);
  expect(await screen.findByText("Invalid saved selection")).toBeVisible();
  expect(
    screen.getByText(/invalid saved employee selection and cannot be calculated/i),
  ).toBeVisible();
  await app.user.click(screen.getByRole("button", { name: "Edit" }));
  expect(
    await screen.findByText(
      /saved employee selection is invalid.*reset this run to all eligible employees/i,
    ),
  ).toBeVisible();
  await app.user.click(screen.getByRole("button", { name: "Save payroll" }));
  await waitFor(() => expect(updated?.employee_ids).toBeNull());
});
test("monthly preparation defaults keep selected employee IDs and exact dates", () => {
  expect(
    runDefaults("KWD", "2026-10-16", {
      periodStart: "2026-02-01",
      periodEnd: "2026-02-28",
      employeeIds: [7, 8],
    }),
  ).toMatchObject({
    title: "February 2026 Payroll",
    period_start: "2026-02-01",
    period_end: "2026-02-28",
    pay_date: "2026-03-05",
    employee_ids: [7, 8],
  });
  expect(
    runFormSchema.safeParse({ ...runDefaults("KWD"), employee_ids: [] })
      .success,
  ).toBe(false);
});
async function setup(status: number | "valid" | "malformed") {
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/:org/payroll-runs`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${base}/organizations/:org/payroll-runs/capabilities`, () =>
      status === "valid"
        ? HttpResponse.json({ employee_scope: true })
        : status === "malformed"
          ? HttpResponse.json({ employee_scope: false })
          : new HttpResponse(null, { status }),
    ),
    http.post(
      `${base}/organizations/:org/payroll-runs`,
      async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...run, ...saved });
      },
    ),
  );
  const app = await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  await screen.findAllByRole("button", { name: "New pay run" });
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <WorkspaceContext.Provider
            value={{
              context: app.store.capture(21),
              organization: coreOrg,
              role: "owner",
              modules: ["employees", "payroll"],
            }}
          >
            <PreparePayrollDialog
              periodStart="2026-10-01"
              periodEnd="2026-10-31"
              employeeIds={[7, 8]}
              employeeNames={["Ada", "Ben"]}
              filteredSource
              close={() => undefined}
            />
          </WorkspaceContext.Provider>
        ),
      },
    ],
    { initialEntries: ["/"] },
  );
  render(
    <QueryClientProvider client={app.queryClient}>
      <AuthProvider store={app.store} bootstrap={false}>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { ...app, saved: () => saved };
}
test("capability 404 explains required backend update and blocks selected save", async () => {
  const app = await setup(404);
  expect(await screen.findByText(/backend update/i)).toBeVisible();
  expect(screen.getByRole("button", { name: "Save payroll" })).toBeDisabled();
  expect(app.saved()).toBeUndefined();
});
test("capability 503 offers retry and explicit support enables save", async () => {
  const app = await setup(503);
  expect(
    await screen.findByRole("button", { name: "Retry capability check" }),
  ).toBeVisible();
  server.use(
    http.get(`${base}/organizations/:org/payroll-runs/capabilities`, () =>
      HttpResponse.json({ employee_scope: true }),
    ),
  );
  await app.user.click(
    screen.getByRole("button", { name: "Retry capability check" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save payroll" })).toBeEnabled(),
  );
});
test("malformed capability fails closed", async () => {
  await setup("malformed");
  expect(
    await screen.findByRole("button", { name: "Retry capability check" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Save payroll" })).toBeDisabled();
});
test.each([404, 503, "malformed"] as const)(
  "selected save stays blocked during and after a failed %s capability recheck",
  async (failure) => {
    const app = await setup("valid");
    const save = screen.getByRole("button", { name: "Save payroll" });
    await waitFor(() => expect(save).toBeEnabled());
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const requested = new Promise<void>((resolve) => { started = resolve; });
    server.use(
      http.get(`${base}/organizations/21/payroll-runs/capabilities`, async () => {
        started();
        await pending;
        return failure === "malformed"
          ? HttpResponse.json({ employee_scope: false })
          : new HttpResponse(null, { status: failure });
      }),
    );
    const recheck = app.queryClient.refetchQueries({
      queryKey: queryKey(app.store.capture(21), "payroll-capabilities"),
    });
    await requested;
    await waitFor(() => expect(save).toBeDisabled());
    release();
    await recheck;
    expect(await screen.findByRole("button", { name: "Retry capability check" })).toBeVisible();
    expect(save).toBeDisabled();
    fireEvent.submit((save as HTMLButtonElement).form!);
    expect(app.saved()).toBeUndefined();
  },
);
test("selected preparation saves a draft with exact IDs and never starts payroll actions", async () => {
  const actions: string[] = [];
  server.use(
    http.post(
      `${base}/organizations/:org/payroll-runs/:id/:action`,
      ({ params }) => {
        actions.push(String(params.action));
        return HttpResponse.json({});
      },
    ),
  );
  const app = await setup("valid");
  expect(await screen.findByText(/Ada, Ben/)).toBeVisible();
  expect(screen.getByText(/full period/)).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save payroll" })).toBeEnabled(),
  );
  await app.user.click(screen.getByRole("button", { name: "Save payroll" }));
  await waitFor(() => expect(app.saved()?.employee_ids).toEqual([7, 8]));
  expect(app.saved()).toMatchObject({
    period_start: "2026-10-01",
    period_end: "2026-10-31",
    meta_json: {},
  });
  expect(actions).toEqual([]);
});
test("explicit all-eligible choice sends null scope", async () => {
  const app = await setup("valid");
  // Scope is a shared labelled select (no shared RadioGroup exists), so the choice is made from its dropdown.
  await chooseOption(
    app.user,
    await screen.findByLabelText("Employee scope"),
    "All eligible employees",
  );
  await app.user.click(screen.getByRole("button", { name: "Save payroll" }));
  await waitFor(() => expect(app.saved()?.employee_ids).toBeNull());
});
test("failed save retains employee selection", async () => {
  const app = await setup("valid");
  server.use(
    http.post(`${base}/organizations/:org/payroll-runs`, () =>
      HttpResponse.json({ detail: "Invalid" }, { status: 422 }),
    ),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save payroll" })).toBeEnabled(),
  );
  await app.user.click(screen.getByRole("button", { name: "Save payroll" }));
  expect(
    await screen.findByText(
      /Check the highlighted information|Check the entered information/,
    ),
  ).toBeVisible();
  expect(screen.getByLabelText("Employee scope")).toHaveDisplayValue(
    /Selected employees/,
  );
  expect(screen.getByText(/Ada, Ben/)).toBeVisible();
  expect(app.saved()).toBeUndefined();
});
test("uncertain save blocks duplicate creation while selection stays visible", async () => {
  const app = await setup("valid");
  let calls = 0;
  server.use(
    http.post(`${base}/organizations/:org/payroll-runs`, () => {
      calls++;
      return HttpResponse.error();
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save payroll" })).toBeEnabled(),
  );
  await app.user.click(screen.getByRole("button", { name: "Save payroll" }));
  expect(
    await screen.findByText(/could not confirm whether this pay run was saved/i),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Save payroll" })).toBeDisabled();
  expect(screen.getByText(/Ada, Ben/)).toBeVisible();
  expect(calls).toBe(1);
  expect(app.saved()).toBeUndefined();
});
test("editing a selected run preserves its scope and unknown metadata", async () => {
  let updated: Record<string, unknown> | undefined;
  server.use(
    http.get(`${base}/organizations/21/payroll-runs/1`, () => HttpResponse.json({ ...run, employee_ids: [7, 8] })),
    http.get(`${base}/organizations/21/payslips`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/21/employees`, () => HttpResponse.json([{ id: 7, name: "Ada" }, { id: 8, name: "Ben" }])),
    http.get(`${base}/organizations/21/payroll-runs/capabilities`, () => HttpResponse.json({ employee_scope: true })),
    http.put(`${base}/organizations/21/payroll-runs/1`, async ({ request }) => {
      updated = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...run, ...updated });
    }),
  );
  const app = await coreSetup("/org/21/payroll/1", "owner", ["employees", "payroll"]);
  await app.user.click(await screen.findByRole("button", { name: "Edit payroll" }));
  expect(await screen.findByLabelText("Employee scope")).toHaveDisplayValue(
    "Selected employees (2)",
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "Save payroll" })).toBeEnabled());
  await app.user.click(screen.getByRole("button", { name: "Save payroll" }));
  await waitFor(() => expect(updated?.employee_ids).toEqual([7, 8]));
  expect(updated?.meta_json).toEqual({ keep: 1 });
});
test("capability confirmation does not carry into a different tenant", async () => {
  const requests: number[] = [];
  server.use(
    http.get(`${base}/organizations/:org/payroll-runs`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/payroll-runs/capabilities`, ({ params }) => {
      const org = Number(params.org);
      requests.push(org);
      return org === 21
        ? HttpResponse.json({ employee_scope: true })
        : new HttpResponse(null, { status: 503 });
    }),
  );
  const app = await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  await screen.findAllByRole("button", { name: "New pay run" });
  function CapabilityState() {
    const capability = usePayrollCapabilities();
    return <output data-testid="capability-state">{capability.data?.employee_scope === true ? "supported" : capability.isError ? "unavailable" : "checking"}</output>;
  }
  const view = (orgId: number) => (
    <QueryClientProvider client={app.queryClient}>
      <AuthProvider store={app.store} bootstrap={false}>
        <WorkspaceContext.Provider value={{ context: app.store.capture(orgId), organization: { ...coreOrg, id: orgId }, role: "owner", modules: ["employees", "payroll"] }}>
          <CapabilityState />
        </WorkspaceContext.Provider>
      </AuthProvider>
    </QueryClientProvider>
  );
  render(view(21));
  await waitFor(() => expect(screen.getByTestId("capability-state")).toHaveTextContent("supported"));
  cleanup();
  act(() => app.store.switchOrg(22));
  render(view(22));
  await waitFor(() => expect(screen.getByTestId("capability-state")).toHaveTextContent("unavailable"));
  expect(requests).toEqual([21, 22]);
});
test("a mounted preparation dialog blocks selected save after tenant switch", async () => {
  const posts: number[] = [];
  server.use(
    http.get(`${base}/organizations/:org/payroll-runs`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:org/payroll-runs/capabilities`, ({ params }) =>
      Number(params.org) === 21
        ? HttpResponse.json({ employee_scope: true })
        : new HttpResponse(null, { status: 503 }),
    ),
    http.post(`${base}/organizations/:org/payroll-runs`, ({ params }) => {
      posts.push(Number(params.org));
      return HttpResponse.json(run);
    }),
  );
  const app = await coreSetup("/org/21/payroll", "owner", ["employees", "payroll"]);
  await screen.findAllByRole("button", { name: "New pay run" });
  cleanup();
  let updateOrg!: (orgId: number) => void;
  function DialogView() {
    const [orgId, setOrgId] = useState(21);
    updateOrg = setOrgId;
    return (
      <WorkspaceContext.Provider value={{ context: app.store.capture(orgId), organization: { ...coreOrg, id: orgId }, role: "owner", modules: ["employees", "payroll"] }}>
        <PreparePayrollDialog periodStart="2026-10-01" periodEnd="2026-10-31" employeeIds={[7, 8]} employeeNames={["Ada", "Ben"]} filteredSource={false} close={() => undefined} />
      </WorkspaceContext.Provider>
    );
  }
  const router = createMemoryRouter([{ path: "/", element: <DialogView /> }], { initialEntries: ["/"] });
  render(
    <QueryClientProvider client={app.queryClient}>
      <AuthProvider store={app.store} bootstrap={false}>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  const save = screen.getByRole("button", { name: "Save payroll" });
  await waitFor(() => expect(save).toBeEnabled());
  act(() => { app.store.switchOrg(22); updateOrg(22); });
  expect(screen.getByLabelText("Employee scope")).toHaveDisplayValue(
    /Selected employees/,
  );
  await waitFor(() => expect(save).toBeDisabled());
  expect(await screen.findByRole("button", { name: "Retry capability check" })).toBeVisible();
  fireEvent.submit((save as HTMLButtonElement).form!);
  expect(posts).toEqual([]);
});
