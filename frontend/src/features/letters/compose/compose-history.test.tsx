import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../../test/identity-fixtures";
import { coreSetup } from "../../../test/core-fixtures";
import { stubProseMirrorDom } from "../../../test/prosemirror-dom";
import { setupTemplates, stubObjectUrls } from "../../../test/template-fixtures";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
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
  cleanup();
});
afterAll(() => server.close());

const composed = {
  id: 5,
  org_id: 21,
  candidate_name: "Ada Lovelace",
  letter_type: "offer",
  subject: "Offer of Employment",
  issue_date: "2026-11-01",
  storage_key: "k5",
  has_body: 1,
  template_id: "starter-letter-offer",
};
const legacy = {
  id: 6,
  org_id: 21,
  candidate_name: "Bob Older",
  letter_type: "experience",
  subject: "Experience Letter",
  issue_date: "2026-10-01",
  storage_key: "k6",
  has_body: 0,
};

async function history(role: Role) {
  server.use(
    http.get(`${base}/organizations/:org/letters`, () => HttpResponse.json([composed, legacy])),
  );
  return coreSetup("/org/21/letters?tab=history", role, ["letters", "employees"]);
}

test("the letters page offers Compose a letter", async () => {
  await history("owner");
  const link = await screen.findByRole("link", { name: "Compose a letter" });
  expect(link).toHaveAttribute("href", "/org/21/letters/compose");
});

test("a composed letter shows type, recipient, subject and date, opens in the composer and warns before deleting its PDF", async () => {
  const { user } = await history("owner");
  expect(await screen.findByText("Ada Lovelace")).toBeVisible();
  expect(screen.getByText("Offer of Employment")).toBeVisible();
  expect(screen.getByText("Offer letter")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Actions for .*Ada Lovelace/ }));
  expect(await screen.findByRole("menuitem", { name: "Open in composer" })).toHaveAttribute(
    "href",
    "/org/21/letters/compose?letter=5",
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(
    within(dialog).getByText("Deleting a saved letter also deletes its PDF. This cannot be undone."),
  ).toBeVisible();
});

test("a letter generated the old way keeps its row actions and its own delete wording", async () => {
  const { user } = await history("owner");
  await screen.findByText("Bob Older");
  await user.click(screen.getByRole("button", { name: /^Actions for .*Bob Older/ }));
  expect(screen.queryByRole("menuitem", { name: "Open in composer" })).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(
    within(await screen.findByRole("alertdialog")).getByText(
      "Deletes the archived letter and its stored PDF.",
    ),
  ).toBeVisible();
});

test("a viewer can open a composed letter but not delete it", async () => {
  const { user } = await history("viewer");
  await screen.findByText("Ada Lovelace");
  await user.click(screen.getByRole("button", { name: /^Actions for .*Ada Lovelace/ }));
  expect(await screen.findByRole("menuitem", { name: "Open in composer" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
});

test("on a phone the composer shows one pane at a time", async () => {
  window.matchMedia = ((query: string) => ({
    matches: /max-width:\s*768px/.test(query),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  })) as typeof window.matchMedia;
  server.use(
    http.get(`${base}/organizations/:id/employees`, () => HttpResponse.json([])),
    http.get(`${base}/organizations/:id/letters`, () => HttpResponse.json([])),
  );
  const { user } = await setupTemplates("/org/21/letters/compose?template=offer", {
    modules: ["letters", "employees", "clients"],
  });
  const compose = await screen.findByRole("button", { name: "Compose" });
  expect(compose).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("combobox", { name: "Template" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Preview" }));
  expect(await screen.findByRole("region", { name: "Preview" })).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Template" })).toBeNull();
});
