import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreProject, coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("ProjectPage renders backend next_step lifecycle state and action", async () => {
  const { user, queryClient } = await coreSetup("/org/21/projects/5", "owner", [
    "clients",
    "projects",
    "invoices",
    "quotes",
    "employees",
  ]);

  server.use(
    http.get(`${base}/organizations/:id/projects/5`, () =>
      HttpResponse.json({
        ...coreProject,
        currency: "AED",
        documents_count: 2,
        next_step: {
          stage: 3,
          key: "unpaid_balance",
          title: "Unpaid invoice balance",
          description: "1 issued invoice(s) have an unpaid balance due.",
          action_label: "Review invoices",
          action_kind: "tab",
          target_tab: "financials",
          amount_minor: 95000,
          count: 1,
        },
      }),
    ),
  );
  await queryClient.invalidateQueries();

  expect(
    await screen.findByText("Unpaid invoice balance"),
  ).toBeInTheDocument();
  expect(
    screen.getByText("1 issued invoice(s) have an unpaid balance due."),
  ).toBeInTheDocument();
  expect(screen.getByText(/AED\s*950\.00/)).toBeInTheDocument();

  const reviewBtn = screen.getByRole("button", { name: "Review invoices" });
  await user.click(reviewBtn);

  await waitFor(() =>
    expect(
      screen.getByRole("tab", { name: "Financials" }),
    ).toHaveAttribute("aria-selected", "true"),
  );
});

test("ProjectPage exposes dedicated Documents tab with LPO, LOA, signed contract, and signed timesheet", async () => {
  let docsRequested = 0;
  const { user, queryClient } = await coreSetup("/org/21/projects/5", "owner");

  server.use(
    http.get(`${base}/organizations/:id/projects/5`, () =>
      HttpResponse.json({
        ...coreProject,
        currency: "AED",
        documents_count: 4,
      }),
    ),
    http.get(`${base}/organizations/:id/projects/5/documents`, () => {
      docsRequested += 1;
      return HttpResponse.json([
        {
          id: 101,
          org_id: 21,
          project_id: 5,
          doc_type: "LPO",
          title: "Client LPO 441",
          reference: "LPO-441",
          notes: "",
          created_at: "2026-04-01",
        },
        {
          id: 102,
          org_id: 21,
          project_id: 5,
          doc_type: "LOA",
          title: "Award Letter",
          reference: "LOA-22",
          notes: "",
          created_at: "2026-04-02",
        },
        {
          id: 103,
          org_id: 21,
          project_id: 5,
          doc_type: "SIGNED_CONTRACT",
          title: "Executed Subcontract",
          reference: "SC-01",
          notes: "",
          created_at: "2026-04-03",
        },
        {
          id: 104,
          org_id: 21,
          project_id: 5,
          doc_type: "SIGNED_TIMESHEET",
          title: "April Week 1 Signed Sheet",
          reference: "TS-W1",
          notes: "",
          created_at: "2026-04-08",
        },
      ]);
    }),
  );
  await queryClient.invalidateQueries();

  const docsTab = await screen.findByRole("tab", { name: /Documents/i });
  await waitFor(() => expect(docsTab).toHaveTextContent("4"));
  expect(screen.queryByText("Client LPO 441")).not.toBeInTheDocument();
  expect(docsRequested).toBe(0);

  await user.click(docsTab);

  expect(await screen.findByText("Client LPO 441")).toBeInTheDocument();
  expect(screen.getByText("Award Letter")).toBeInTheDocument();
  expect(screen.getByText("Executed Subcontract")).toBeInTheDocument();
  expect(screen.getByText("April Week 1 Signed Sheet")).toBeInTheDocument();
  expect(screen.getByText("LPO")).toBeInTheDocument();
  expect(screen.getByText("LOA")).toBeInTheDocument();
  expect(screen.getByText("Signed contract")).toBeInTheDocument();
  expect(screen.getByText("Signed timesheet")).toBeInTheDocument();
  expect(docsRequested).toBeGreaterThanOrEqual(1);
});
