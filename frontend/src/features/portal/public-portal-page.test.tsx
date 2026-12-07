import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionStore } from "../../auth/session";
import { AuthProvider } from "../../auth/provider";
import { ToastProvider } from "../../design-system";
import { base, memoryStorage, server } from "../../test/identity-fixtures";
import PublicPortalPage from "./public-portal-page";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(() => server.close());

function renderPortal(token: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const store = new SessionStore({
    baseUrl: base.replace("/api/v1", ""),
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider store={store} bootstrap={false}>
          <MemoryRouter initialEntries={[`/portal/${token}`]}>
            <Routes>
              <Route path="/portal/:token" element={<PublicPortalPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

test("public portal renders UAE quote details and submits accept response", async () => {
  let decisionSeen = "";
  server.use(
    http.get(`${base}/public/portal/valid-token-1234567890`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: false,
        stripe_enabled: false,
        organization: {
          name: "Acme UAE LLC",
          tax_id: "100234567800003",
          currency: "AED",
        },
        document: {
          id: 12,
          kind: "quote",
          reference: "QUO-0012",
          recipient: "Emirates Build Co",
          status: "open",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          tax_percent: 5,
          tax_amount_minor: 5_000,
          total_minor: 105_000,
          balance_due_minor: 105_000,
          items_json: JSON.stringify([
            {
              description: "Consulting",
              quantity: 1,
              unitPrice: 1000,
              type: "standard",
              taxCategory: "standard",
            },
          ]),
        },
        quote_responses: [],
      }),
    ),
    http.post(`${base}/public/portal/valid-token-1234567890/respond`, async ({ request }) => {
      const body = (await request.json()) as { decision: string };
      decisionSeen = body.decision;
      return HttpResponse.json({ decision: body.decision, status: "approved" });
    }),
  );

  const user = userEvent.setup();
  renderPortal("valid-token-1234567890");

  expect(await screen.findByText("Acme UAE LLC")).toBeVisible();
  expect(screen.getByText("QUO-0012")).toBeVisible();

  await user.type(screen.getByPlaceholderText("Full name"), "Tariq");
  await user.click(screen.getByRole("button", { name: "Accept quote" }));

  expect(decisionSeen).toBe("accepted");
  expect(
    await screen.findByText(/your quote acceptance has been recorded/i),
  ).toBeVisible();
});

test("public portal shows Pay Online button and UAE Tax Invoice label when payment is enabled", async () => {
  server.use(
    http.get(`${base}/public/portal/invoice-token-1234567890`, () =>
      HttpResponse.json({
        entity_type: "document",
        allow_payment: true,
        stripe_enabled: true,
        organization: {
          name: "Acme UAE LLC",
          tax_id: "100234567800003",
          currency: "AED",
          bank_details: "IBAN AE070331234567890123456",
        },
        document: {
          id: 42,
          kind: "invoice",
          reference: "INV-0042",
          recipient: "Emirates Build Co",
          status: "approved",
          issue_date: "2026-12-01",
          due_date: "2026-12-30",
          currency: "AED",
          subtotal_minor: 100_000,
          tax_percent: 5,
          tax_amount_minor: 5_000,
          total_minor: 105_000,
          balance_due_minor: 105_000,
          items_json: "[]",
        },
      }),
    ),
  );

  renderPortal("invoice-token-1234567890");

  expect(await screen.findByText("INV-0042")).toBeVisible();
  expect(screen.getByText("Tax Invoice")).toBeVisible();
  expect(screen.getByRole("button", { name: "Pay Online" })).toBeVisible();
  expect(screen.getByText(/IBAN AE070331234567890123456/)).toBeVisible();
});
