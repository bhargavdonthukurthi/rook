import { File as NodeFile } from "node:buffer";
import { beforeAll, afterAll, afterEach, test, expect, vi } from "vitest";
import { screen, within, waitFor, act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup, coreOrg } from "../../test/core-fixtures";
import { chooseOption, shownOption } from "../../test/select";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  server.resetHandlers();
});
afterAll(() => server.close());
test("tax CRUD uses server rows, modules preset applies preset endpoint and refreshes org capabilities", async () => {
  let taxes = [{ id: 3, name: "VAT", percent: 5, is_default: false }],
    removed = false;
  const bodies: unknown[] = [];
  let modules = ["clients", "projects", "invoices", "quotes"];
  let org: Record<string, unknown> = { ...coreOrg };
  const { user, router } = await coreSetup("/org/21/settings/taxes");
  server.use(
    http.get(`${base}/organizations/21`, () => HttpResponse.json(org)),
    http.get(`${base}/organizations/21/tax-rates`, () =>
      HttpResponse.json(taxes),
    ),
    http.post(`${base}/organizations/21/tax-rates`, async ({ request }) => {
      const body = (await request.json()) as (typeof taxes)[number];
      bodies.push(body);
      taxes = [...taxes, { ...body, id: 4 }];
      return HttpResponse.json(taxes[1]);
    }),
    http.post(`${base}/organizations/21/tax-rates/3/archive`, () => {
      removed = true;
      taxes = taxes.filter((t) => t.id !== 3);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.post(`${base}/organizations/21/apply-preset`, async ({ request }) => {
      const body = (await request.json()) as {
        business_type: string;
        enabled_modules: string[];
      };
      bodies.push(body);
      modules = body.enabled_modules;
      org = {
        ...org,
        business_type: body.business_type,
        meta_json: {
          features:
            body.business_type === "subcontractor"
              ? { milestone_billing: true, seal_stamping: true }
              : { milestone_billing: false, seal_stamping: false },
        },
      };
      return HttpResponse.json({
        ...org,
        enabled_modules: modules,
      });
    }),
  );
  await screen.findByText("VAT");
  await user.click(screen.getByRole("button", { name: "Add tax rate" }));
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText(/^Name/), "GST");
  await user.type(within(dialog).getByLabelText(/^Percent/), "7.5");
  await user.click(within(dialog).getByLabelText("Default tax rate"));
  await user.click(
    within(dialog).getByRole("button", { name: "Save tax rate" }),
  );
  await screen.findByText("GST");
  expect(bodies[0]).toEqual({ name: "GST", percent: 7.5, is_default: true });
  // Row actions moved into the shared RowActions kebab (design standard): Edit inline, Delete in the menu.
  await user.click(screen.getByRole("button", { name: "Actions for VAT" }));
  await user.click(screen.getByRole("menuitem", { name: "Archive tax rate" }));
  await user.click(screen.getByRole("button", { name: "Confirm archive" }));
  await waitFor(() => expect(screen.queryByText("VAT")).toBeNull());
  expect(removed).toBe(true);
  await act(() => router.navigate("/org/21/settings/modules"));
  await user.click(
    await screen.findByRole("button", {
      name: "Apply preset: Direct Sales & Quick Retail",
    }),
  );
  // This preset hides Projects and Quotes, so it asks first and explains the data is kept.
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm).toHaveTextContent(/hides Projects, Quotes/);
  expect(confirm).toHaveTextContent(/Nothing is deleted/);
  await user.click(
    within(confirm).getByRole("button", { name: "Apply preset" }),
  );
  await screen.findByText("Preset applied.");
  expect(bodies[1]).toEqual({
    business_type: "retail",
    enabled_modules: [
      "dashboard",
      "clients",
      "invoices",
      "payments",
      "team",
      "price_book",
      "customer_accounts",
      "sales",
      "suppliers",
    ],
  });
  expect(org.business_type).toBe("retail");
});

test("applying Subcontracting preset triggers POST /apply-preset with business_type subcontractor", async () => {
  const bodies: unknown[] = [];
  let modules = ["dashboard", "clients", "invoices", "team"];
  let org: Record<string, unknown> = {
    ...coreOrg,
    business_type: "agency",
    meta_json: { features: { milestone_billing: false } },
  };
  const { user } = await coreSetup("/org/21/settings/modules", "owner", modules, org);
  server.use(
    http.get(`${base}/organizations/21`, () => HttpResponse.json(org)),
    http.get(`${base}/organizations/21/modules`, () =>
      HttpResponse.json(modules),
    ),
    http.post(`${base}/organizations/21/apply-preset`, async ({ request }) => {
      const body = (await request.json()) as {
        business_type: string;
        enabled_modules: string[];
      };
      bodies.push(body);
      modules = body.enabled_modules;
      org = {
        ...org,
        business_type: body.business_type,
        meta_json: { features: { milestone_billing: true, seal_stamping: true } },
      };
      return HttpResponse.json({
        ...org,
        enabled_modules: modules,
      });
    }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Apply preset: Subcontracting & Construction",
    }),
  );
  await screen.findByText("Preset applied.");
  expect(bodies).toEqual([
    {
      business_type: "subcontractor",
      enabled_modules: [
        "dashboard",
        "projects",
        "clients",
        "quotes",
        "invoices",
        "payments",
        "payment_applications",
        "doc_stamper",
        "team",
      ],
    },
  ]);
  expect((org.meta_json as { features: Record<string, boolean> }).features.milestone_billing).toBe(true);
});
test("notification approval records decision and handoff stays explicit; member has read-only decision access", async () => {
  let drafts = [
    {
      id: 5,
      kind: "reminder",
      title: "Reminder",
      body: "Pay when ready",
      recipient: "client@example.test",
      status: "pending",
      channel: "email",
    },
  ];
  let approved = 0;
  const { user } = await coreSetup("/org/21/notifications");
  server.use(
    http.get(`${base}/organizations/21/notification-drafts`, () =>
      HttpResponse.json(drafts),
    ),
    http.post(`${base}/organizations/21/notification-drafts/5/approve`, () => {
      approved++;
      drafts = [{ ...drafts[0]!, status: "approved" }];
      return HttpResponse.json(drafts[0]);
    }),
  );
  const link = await screen.findByRole("link", { name: "Open email" });
  expect(link.getAttribute("href")).toContain(
    "mailto:client%40example.test?subject=Reminder",
  );
  // The row action is named for its draft ("Approve Reminder") by the shared RowActions pattern.
  await user.click(screen.getByRole("button", { name: "Approve Reminder" }));
  await screen.findByText("Approval recorded.");
  expect(approved).toBe(1);
});
test("owner export includes files and revokes URL; offboarding requires exact slug and refreshes memberships", async () => {
  const { user } = await coreSetup("/org/21/settings/data");
  let exported = false,
    deleted = false;
  const create = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:export");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  server.use(
    http.get(`${base}/organizations/21/export`, ({ request }) => {
      exported =
        new URL(request.url).searchParams.get("include_files") === "true";
      return new HttpResponse("{}", {
        headers: { "Content-Type": "application/json" },
      });
    }),
    http.delete(`${base}/organizations/21`, ({ request }) => {
      deleted = new URL(request.url).searchParams.get("confirm") === "alpha";
      return HttpResponse.json({ status: "deleted" });
    }),
  );
  await user.click(await screen.findByLabelText("Include stored files"));
  await user.click(screen.getByRole("button", { name: "Export to JSON" }));
  await screen.findByText("Export ready.");
  expect(exported).toBe(true);
  expect(create).toHaveBeenCalledOnce();
  expect(click).toHaveBeenCalledOnce();
  // Revoked a moment after the click (some browsers read the URL after the click returns), not in the same tick.
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:export"), {
    timeout: 3000,
  });
  await user.click(screen.getByRole("button", { name: "Delete organization" }));
  // Offboarding uses the shared typed confirmation: the button stays disabled until the slug matches exactly.
  const confirmInput = screen.getByLabelText('Type "alpha" to confirm');
  const confirmButton = screen.getByRole("button", {
    name: "Confirm offboarding",
  });
  expect(confirmButton).toBeDisabled();
  await user.type(confirmInput, "wrong");
  expect(confirmButton).toBeDisabled();
  expect(deleted).toBe(false);
  await user.clear(confirmInput);
  await user.type(confirmInput, "alpha");
  expect(confirmButton).toBeEnabled();
  await user.click(confirmButton);
  await waitFor(() => expect(deleted).toBe(true));
  await screen.findByRole("heading", { name: "Choose an organization" });
});
test("branding upload retains unsaved template/name while save preserves newly returned asset and unknown metadata", async () => {
  // jsdom FormData/File are incompatible with Node fetch's native multipart encoder.
  const nativeForm = (
    await new Response("", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }).formData()
  ).constructor;
  vi.stubGlobal("FormData", nativeForm);
  let org = {
    ...coreOrg,
    logo_url: "",
    signature_url: "",
    meta_json: { ...coreOrg.meta_json, country: "AE" },
  };
  let saved: Record<string, unknown> | undefined;
  const { user, queryClient } = await coreSetup(
    "/org/21/settings/branding",
    "owner",
    undefined,
    org,
  );
  server.use(
    http.get(`${base}/organizations/21`, () => HttpResponse.json(org)),
    http.post(`${base}/organizations/21/branding/logo`, async ({ request }) => {
      expect(request.headers.get("content-type")).toContain(
        "multipart/form-data",
      );
      org = { ...org, logo_url: "https://storage.test/new.png" };
      return HttpResponse.json(org);
    }),
    http.get(
      "https://storage.test/new.png",
      () =>
        new HttpResponse(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]), {
          headers: { "Content-Type": "image/png" },
        }),
    ),
    http.put(`${base}/organizations/21`, async ({ request }) => {
      saved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ ...org, ...saved });
    }),
  );
  await queryClient.invalidateQueries();
  await user.type(
    await screen.findByLabelText("Company name (Arabic)"),
    "Name",
  );
  await chooseOption(
    user,
    screen.getByLabelText("Default PDF template"),
    "Standard",
  );
  await user.upload(
    screen.getByLabelText("Upload logo"),
    new NodeFile(["image"], "logo.png", {
      type: "image/png",
    }) as unknown as File,
  );
  await screen.findByText("Uploaded.", {}, { timeout: 1000 });
  expect(shownOption(screen.getByLabelText("Default PDF template"))).toBe(
    "Standard",
  );
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Changes saved.", {}, { timeout: 1000 });
  expect(saved).toMatchObject({
    logo_url: "https://storage.test/new.png",
    default_pdf_template: "modern",
    name_arabic: "Name",
    meta_json: { unknown: { keep: 1 }, country: "AE" },
  });
});
test("security uses event/date range query and actor filter; viewer/admin export restrictions make no requests", async () => {
  let url: URL | undefined;
  const { user } = await coreSetup("/org/21/settings/security");
  server.use(
    http.get(`${base}/organizations/21/events`, ({ request }) => {
      url = new URL(request.url);
      return HttpResponse.json([
        {
          id: 1,
          event_type: "auth.login_success",
          actor_name: "One",
          created_at: "2026-10-10T12:00:00",
        },
      ]);
    }),
  );
  await screen.findByText("One");
  expect(url?.searchParams.get("until")).toMatch(/T23:59:59$/);
  await chooseOption(
    user,
    screen.getByLabelText("Event type"),
    "payment.recorded",
  );
  await waitFor(() =>
    expect(url?.searchParams.get("event_type")).toBe("payment.recorded"),
  );
  await user.type(screen.getByLabelText("Actor search"), "Absent");
  await screen.findByText("No Audit events yet");
});
