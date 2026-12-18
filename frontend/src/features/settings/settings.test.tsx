import {
  beforeAll,
  afterAll,
  afterEach,
  beforeEach,
  expect,
  test,
} from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() =>
  server.use(
    http.get(`${base}/organizations/:id/tax-rates`, () =>
      HttpResponse.json([]),
    ),
  ),
);
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("profile save posts complete payload and preserves arbitrary metadata/branding and prefs", async () => {
  let body: Record<string, unknown> | undefined;
  const { user } = await coreSetup("/org/21/settings/profile");
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...coreOrg, ...body });
    }),
  );
  const name = await screen.findByLabelText(/^Legal company name/);
  await user.clear(name);
  await user.type(name, "Renamed");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Saved ✓");
  expect(body).toMatchObject({
    name: "Renamed",
    logo_url: "logo-kept",
    signature_url: "signature-kept",
    next_quote_number: 18,
    meta_json: { unknown: { keep: 1 } },
  });
  expect(body).not.toHaveProperty("plan_id");
});
test("API key is shown once and never retained in caches/storage; close and identity switch remove secret", async () => {
  const { user, queryClient, storage, router } = await coreSetup(
    "/org/21/settings/api",
  );
  const row = {
    id: 2,
    name: "Bot",
    key_prefix: "rook_",
    scopes: ["clients:read"],
    revoked_at: null,
  };
  server.use(
    http.get(`${base}/organizations/:id/api-keys`, () =>
      HttpResponse.json([row]),
    ),
    http.get(`${base}/organizations/:id/api-keys/scopes`, () =>
      HttpResponse.json([
        { scope: "clients:read", description: "Read clients" },
      ]),
    ),
    http.post(`${base}/organizations/21/api-keys`, () =>
      HttpResponse.json({ ...row, key: "only-once-secret" }),
    ),
  );
  await user.click(await screen.findByRole("button", { name: "Create key" }));
  const dialog = screen.getByRole("dialog");
  for (const roleLabel of ["Owner", "Admin", "Member", "Cashier", "Viewer"]) {
    expect(within(dialog).getByRole("button", { name: roleLabel })).toBeVisible();
  }
  await user.type(within(dialog).getByLabelText(/^Name/), "Bot");
  await user.click(within(dialog).getByLabelText("clients:read"));
  await user.click(within(dialog).getByRole("button", { name: "Create" }));
  expect(await screen.findByText("only-once-secret")).toBeVisible();
  expect(
    JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain("only-once-secret");
  expect(JSON.stringify(queryClient.getMutationCache().getAll())).not.toContain(
    "only-once-secret",
  );
  expect(JSON.stringify([...storage.entries])).not.toContain(
    "only-once-secret",
  );
  await user.click(screen.getByRole("button", { name: "I've saved it" }));
  expect(screen.queryByText("only-once-secret")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Create key" }));
  const nextDialog = screen.getByRole("dialog");
  await user.type(within(nextDialog).getByLabelText(/^Name/), "Bot2");
  await user.click(within(nextDialog).getByLabelText("clients:read"));
  await user.click(within(nextDialog).getByRole("button", { name: "Create" }));
  expect(await screen.findByText("only-once-secret")).toBeVisible();
  await act(() => router.navigate("/org/22/settings/api"));
  expect(screen.queryByText("only-once-secret")).toBeNull();
});
test("viewer cannot mutate settings, request keys/events/notifications, or owner-only data export", async () => {
  const { router } = await coreSetup("/org/21/settings/profile", "viewer");
  await screen.findByLabelText(/^Legal company name/);
  expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
  for (const section of ["api", "security", "data"]) {
    await act(() => router.navigate(`/org/21/settings/${section}`));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "Export to JSON" })).toBeNull();
  }
});

test("branding stored preview reads capability without bearer and disappears on identity switch", async () => {
  let token: string | null = "pending";
  const { router } = await coreSetup("/org/21/settings/branding");
  server.use(
    http.get(`${base}/organizations/21`, () =>
      HttpResponse.json({
        ...coreOrg,
        logo_url: "https://storage.test/logo.png",
        signature_url: "",
      }),
    ),
    http.get("https://storage.test/logo.png", ({ request }) => {
      token = request.headers.get("Authorization");
      return new HttpResponse(
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]),
        { headers: { "Content-Type": "image/png" } },
      );
    }),
  );
  expect(await screen.findByAltText("logo preview")).toBeVisible();
  expect(token).toBeNull();
  await act(() => router.navigate("/org/22/settings/profile"));
  await screen.findByLabelText(/^Legal company name/);
  expect(screen.queryByAltText("logo preview")).toBeNull();
});

test("preferences bank values are masked until revealed; server field errors attach inline", async () => {
  const { user } = await coreSetup("/org/21/settings/general");
  const value = await screen.findByLabelText(
    "Bank value 1",
    {},
    { timeout: 1000 },
  );
  expect(value).toHaveAttribute("type", "password");
  await user.click(screen.getByRole("button", { name: "Show bank details" }));
  expect(value).toHaveAttribute("type", "text");
  server.use(
    http.put(`${base}/organizations/21`, () =>
      HttpResponse.json(
        {
          detail: [
            { loc: ["body", "next_quote_number"], type: "greater_than_equal" },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(screen.getByLabelText(/^Next quote number/)).toHaveAttribute(
      "aria-invalid",
      "true",
    ),
  );
});

test("saved empty currency opens editable preferences with only source currency fallback", async () => {
  await coreSetup(
    "/org/21/settings/general",
    "owner",
    ["clients", "projects", "invoices", "quotes", "employees"],
    {
      ...coreOrg,
      currency: "",
    },
  );
  expect(await screen.findByLabelText("Currency symbol or code")).toHaveValue(
    "₹",
  );
  expect(screen.getByLabelText("Next quote number")).toHaveValue("18");
  expect(screen.queryByLabelText("Standard hours per day")).toBeNull();
});
test("malformed persisted hours remain editable in Timesheets & Payroll and validate inline before saving repairs without losing metadata", async () => {
  const { user } = await coreSetup(
    "/org/21/settings/workforce",
    "owner",
    ["clients", "projects", "invoices", "quotes", "employees", "timesheets"],
    {
      ...coreOrg,
      meta_json: { ...coreOrg.meta_json, standard_hours_per_day: "broken" },
    },
  );
  let saved: Record<string, unknown> | undefined;
  server.use(
    http.put(`${base}/organizations/21`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...coreOrg, ...saved });
    }),
  );
  const hours = await screen.findByLabelText("Standard hours per day");
  expect(hours).toHaveValue("broken");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Enter a finite number")).toBeVisible();
  expect(saved).toBeUndefined();
  await user.clear(hours);
  await user.type(hours, "8");
  const maxDay = screen.getByLabelText("Maximum hours per day");
  await user.clear(maxDay);
  await user.type(maxDay, "12");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(saved).toMatchObject({
      currency: "KWD",
      logo_url: "logo-kept",
      next_quote_number: 18,
      meta_json: {
        unknown: { keep: 1 },
        standard_hours_per_day: 8,
        standard_hours_per_week: 40,
        max_hours_per_day: 12,
      },
    }),
  );
});

test("general preferences hides workforce and quote/receipt sequences when those capabilities are disabled", async () => {
  await coreSetup(
    "/org/21/settings/general",
    "owner",
    ["clients", "invoices", "payments"],
    coreOrg,
  );
  expect(await screen.findByLabelText("Currency symbol or code")).toBeVisible();
  expect(screen.getByLabelText("Invoice prefix")).toBeVisible();
  expect(screen.queryByLabelText("Quote prefix")).toBeNull();
  expect(screen.queryByLabelText("Default retail receipt format")).toBeNull();
  expect(screen.queryByLabelText("Standard hours per day")).toBeNull();
});

test("Email & SMTP settings tab is discoverable and renders expanded email settings on /settings/email", async () => {
  server.use(
    http.get(`${base}/organizations/21/email-settings`, () =>
      HttpResponse.json({
        mode: "smtp",
        from_name: "Acme Billing",
        from_email: "billing@acme.test",
        reply_to: "support@acme.test",
        smtp_host: "smtp.acme.test",
        smtp_port: 587,
        smtp_username: "mailer",
        smtp_use_tls: true,
        has_smtp_password: true,
      }),
    ),
  );
  await coreSetup("/org/21/settings/email", "owner", ["clients"], coreOrg);
  expect(await screen.findByRole("link", { name: "Email & SMTP" })).toHaveAttribute(
    "href",
    "/org/21/settings/email",
  );
  expect(
    await screen.findByRole("heading", { level: 1, name: "Email & SMTP" }),
  ).toBeVisible();
  expect(await screen.findByDisplayValue("billing@acme.test")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Save email settings" }),
  ).toBeVisible();
});

test("branding settings warns on stored PDF logo and blocks uploading PDF to logo, stamp, or signature", async () => {
  let uploaded = false;
  await coreSetup("/org/21/settings/branding");
  server.use(
    http.get(`${base}/organizations/21`, () =>
      HttpResponse.json({
        ...coreOrg,
        logo_url: "https://storage.test/logo.pdf",
      }),
    ),
    http.get("https://storage.test/logo.pdf", () =>
      new HttpResponse(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
        headers: { "Content-Type": "application/pdf" },
      }),
    ),
    http.post(`${base}/organizations/21/branding/:asset`, () => {
      uploaded = true;
      return HttpResponse.json(coreOrg);
    }),
  );

  expect(
    await screen.findByText(/This logo is a PDF and will be skipped/i),
  ).toBeVisible();

  const logoInput = screen.getByLabelText("Upload logo");
  expect(logoInput).toHaveAttribute(
    "accept",
    "image/png,image/jpeg,image/webp,image/gif",
  );
  expect(screen.getByLabelText("Upload letterhead")).toHaveAttribute(
    "accept",
    "image/png,image/jpeg,image/webp,image/gif,application/pdf",
  );

  fireEvent.change(logoInput, {
    target: {
      files: [new File(["%PDF-1.7"], "logo.pdf", { type: "application/pdf" })],
    },
  });
  expect(
    await screen.findByText(/PDF files are only supported for Letterhead/i),
  ).toBeVisible();
  expect(uploaded).toBe(false);
});

test("Email settings supports platform read-only sender, custom Resend, test email, and reset to platform", async () => {
  let savedPayload: Record<string, unknown> | null = null;
  let testPayload: Record<string, unknown> | null = null;
  let currentSettings: Record<string, unknown> = {
    mode: "platform",
    from_name: "SoloHQ Billing",
    from_email: "",
    reply_to: "reply@acme.test",
    has_resend_api_key: false,
    smtp_host: "",
    smtp_port: 587,
    smtp_username: "",
    smtp_use_tls: true,
    smtp_encryption: "starttls",
    has_smtp_password: false,
    platform_from_email: "noreply@solohq.app",
    platform_configured: true,
    provider_configured: true,
    last_test_sent_at: null,
    last_test_error: null,
  };
  server.use(
    http.get(`${base}/organizations/21/email-settings`, () =>
      HttpResponse.json(currentSettings),
    ),
    http.put(`${base}/organizations/21/email-settings`, async ({ request }) => {
      savedPayload = (await request.json()) as Record<string, unknown>;
      currentSettings = {
        ...currentSettings,
        mode: savedPayload.reset_to_platform ? "platform" : (savedPayload.mode ?? "platform"),
        from_name: savedPayload.from_name ?? "",
        from_email: savedPayload.from_email ?? "",
        reply_to: savedPayload.reply_to ?? "",
        has_resend_api_key: savedPayload.reset_to_platform
          ? false
          : Boolean(savedPayload.resend_api_key || currentSettings.has_resend_api_key),
      };
      return HttpResponse.json(currentSettings);
    }),
    http.post(`${base}/organizations/21/email-settings/test`, async ({ request }) => {
      testPayload = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({
        ok: true,
        provider: "resend",
        from_email: "billing@acme.test",
        sent_at: "2026-12-17T12:00:00Z",
        provider_message_id: "re_msg_123",
      });
    }),
  );

  await coreSetup("/org/21/settings/email", "owner", ["clients"], coreOrg);

  const platformFrom = await screen.findByDisplayValue("noreply@solohq.app");
  expect(platformFrom).toHaveAttribute("readonly");

  const user = userEvent.setup();
  const providerSelect = screen.getByLabelText("Email provider");
  await user.click(providerSelect);
  await user.click(await screen.findByRole("option", { name: "Custom Resend" }));

  const fromInput = await screen.findByPlaceholderText("billing@company.ae");
  fireEvent.change(fromInput, { target: { value: "billing@acme.test" } });

  const keyInput = await screen.findByPlaceholderText("re_...");
  fireEvent.change(keyInput, { target: { value: "re_org_secret_123456" } });

  fireEvent.click(screen.getByRole("button", { name: "Save email settings" }));
  expect(await screen.findByText("Email delivery settings saved.")).toBeVisible();
  expect(savedPayload).toMatchObject({
    mode: "resend",
    from_email: "billing@acme.test",
    resend_api_key: "re_org_secret_123456",
  });

  const testInput = screen.getByLabelText("Test recipient email");
  fireEvent.change(testInput, { target: { value: "qa@acme.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
  expect(
    await screen.findByText(/Test email sent via resend from billing@acme.test/i),
  ).toBeVisible();
  expect(testPayload).toEqual({ recipient_email: "qa@acme.test" });

  fireEvent.click(
    screen.getByRole("button", { name: "Reset to platform-managed email" }),
  );
  expect(
    await screen.findByText("Reset to platform-managed email delivery."),
  ).toBeVisible();
  expect(savedPayload).toMatchObject({
    mode: "platform",
    reset_to_platform: true,
  });
});
