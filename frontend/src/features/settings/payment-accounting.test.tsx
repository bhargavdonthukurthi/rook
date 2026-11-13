import { beforeAll, afterAll, afterEach, expect, test } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreOrg, coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("Payment modes section renders channels, toggles methods, and saves to organization", async () => {
  let savedMeta: Record<string, unknown> | null = null;
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      const body = (await request.json()) as { meta_json?: Record<string, unknown> };
      savedMeta = body.meta_json ?? null;
      return HttpResponse.json({
        ...coreOrg,
        meta_json: body.meta_json,
      });
    }),
  );

  const { user } = await coreSetup("/org/21/settings/payments", "owner");
  expect(
    await screen.findByRole("heading", { name: "Payment modes" }),
  ).toBeInTheDocument();

  // Check toggle switches exist
  expect(screen.getByRole("switch", { name: "Cash payment" })).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Card payment" })).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "UPI QR Code payment" })).toBeInTheDocument();

  const cardSwitch = screen.getByRole("switch", { name: "Card payment" });
  expect(cardSwitch).toHaveAttribute("aria-checked", "false");

  // Toggle card on
  await user.click(cardSwitch);
  expect(cardSwitch).toHaveAttribute("aria-checked", "true");

  const saveBtn = screen.getByRole("button", { name: "Save payment modes" });
  await user.click(saveBtn);

  await waitFor(() => {
    expect(savedMeta).not.toBeNull();
    const metaRecord = savedMeta as Record<string, unknown> | null;
    const pm = metaRecord?.payment_modes as Record<string, unknown> | undefined;
    expect(pm?.card).toBe(true);
  });
});

test("Accounting section renders Tally XML and Daybook download cards", async () => {
  await coreSetup("/org/21/settings/accounting", "owner");
  expect(
    await screen.findByRole("heading", {
      name: "Accounting & Tally Prime integration",
    }),
  ).toBeInTheDocument();

  expect(screen.getByText("Tally Prime XML (Vouchers)")).toBeInTheDocument();
  expect(
    screen.getByText("Comprehensive Daybook & GST Excel"),
  ).toBeInTheDocument();

  expect(
    screen.getByRole("button", { name: "Download Tally XML" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Download Daybook CSV" }),
  ).toBeInTheDocument();
});
