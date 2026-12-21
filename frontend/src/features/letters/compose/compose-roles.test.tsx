import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../../test/identity-fixtures";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { setupTemplates, stubObjectUrls } from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import { lettersApi } from "../../../api/letters";
import type { Role } from "../../../api/contracts";

vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

beforeAll(() => {
  stubProseMirrorDom();
  server.listen({ onUnhandledFrame: "error" });
});
beforeEach(() => {
  stubObjectUrls();
  vi.mocked(renderDocumentPdf).mockReset();
  vi.mocked(renderDocumentPdf).mockImplementation(
    async () => new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  );
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
  cleanup();
});
afterAll(() => server.close());

const saved = {
  id: 5,
  org_id: 21,
  employee_id: null,
  candidate_name: "Ada Lovelace",
  letter_type: "offer",
  issue_date: "2026-11-01",
  subject: "Offer of Employment",
  signatory_name: "Grace Hopper",
  signatory_title: "HR Director",
  details: "",
  storage_key: "k",
  created_at: "2026-11-01",
  body_html: "<p>Saved text</p>",
  has_body: 1,
  template_id: "starter-letter-offer",
  template_name: "Offer letter",
  meta_json: {
    composer: {
      v: 1,
      values: { employeeName: "Ada Lovelace", currency: "AED", custom: ["", "", ""] },
      recipient: { kind: "other", name: "Ada Lovelace" },
      salutation_html: "<p>Dear Ada,</p>",
      template_key: "s:starter-letter-offer",
    },
  },
};

async function open(path: string, role: Role, withSaved = false) {
  server.use(
    http.get(`${base}/organizations/:id/employees`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:id/letters`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:id/letters/:letterId`, () =>
      withSaved ? HttpResponse.json(saved) : HttpResponse.json({ detail: "x" }, { status: 404 }),
    ),
  );
  return setupTemplates(path, { role, modules: ["letters", "employees", "clients"] });
}
const button = (name: string) => screen.findByRole("button", { name });

test.each(["owner", "admin", "member"] as const)("%s can download, share and save a new letter", async (role) => {
  await open("/org/21/letters/compose?template=offer", role);
  expect(await button("Download PDF")).toBeEnabled();
  expect(screen.getByRole("button", { name: "Share" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save to records" })).toBeEnabled();
  expect(screen.queryByText(/cannot save it to the records/)).toBeNull();
});

test("a viewer can download and share but sees save disabled, with the reason", async () => {
  await open("/org/21/letters/compose?template=offer", "viewer");
  expect(await button("Download PDF")).toBeEnabled();
  expect(screen.getByRole("button", { name: "Share" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save to records" })).toBeDisabled();
  expect(
    screen.getByText(/Your role can download and share this letter but cannot save it to the records/),
  ).toBeVisible();
  // The reason is tied to the disabled button.
  expect(screen.getByRole("button", { name: "Save to records" })).toHaveAccessibleDescription(
    "Your role can download and share this letter but cannot save it to the records.",
  );
});

test.each(["owner", "admin"] as const)("%s updates a saved letter with a regenerated PDF", async (role) => {
  const update = vi.spyOn(lettersApi, "update").mockResolvedValue(saved as never);
  const { user } = await open("/org/21/letters/compose?letter=5", role, true);
  expect(await button("Save as new")).toBeEnabled();
  await user.click(await button("Update saved letter"));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0]![2]).toBe(5);
  expect(update.mock.calls[0]![3]).toMatchObject({ template_id: "starter-letter-offer", body_html: "<p>Saved text</p>" });
  expect(update.mock.calls[0]![4]).toBeInstanceOf(Blob);
});

test("a member can only save a saved letter as new", async () => {
  const update = vi.spyOn(lettersApi, "update");
  const archive = vi.spyOn(lettersApi, "archive").mockResolvedValue({ ...saved, id: 6 } as never);
  const { user } = await open("/org/21/letters/compose?letter=5", "member", true);
  expect(screen.queryByRole("button", { name: "Update saved letter" })).toBeNull();
  expect(await screen.findByText(/Only an owner or admin can update a saved letter/)).toBeVisible();
  await user.click(await button("Save as new"));
  await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
  expect(update).not.toHaveBeenCalled();
});

test("a failed save keeps the work on screen and says so", async () => {
  vi.spyOn(lettersApi, "archive").mockRejectedValue(new Error("Storage is down"));
  const { user } = await open("/org/21/letters/compose?template=offer", "owner");
  await user.click(await button("Other or no recipient"));
  await user.type(await screen.findByLabelText(/^Recipient name/), "Someone Else");
  await user.click(await button("Save to records"));
  expect((await screen.findAllByText(/Your work is still here/))[0]).toBeVisible();
  expect(screen.getByLabelText(/^Recipient name/)).toHaveValue("Someone Else");
});
