import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test("restores archived document drafts from Cleanup", async () => {
  let restored = false;
  server.use(
    http.get(`${base}/organizations/:id/letters/drafts`, () => HttpResponse.json(restored ? [] : [{ id: 42, title: "My document", revision: 1, created_by: 7, updated_at: "2026-01-01" }])),
    http.post(`${base}/organizations/:id/letters/drafts/42/restore`, () => { restored = true; return HttpResponse.json({ id: 42, archived: false }); }),
  );
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["letters"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Document drafts" }));
  await user.click(await screen.findByRole("button", { name: "Restore My document" }));
  await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirm restore" }));
  await waitFor(() => expect(restored).toBe(true));
});

test("restores an archived milestone through the project archive endpoint", async () => {
  let restored = false;
  server.use(
    http.get(`${base}/organizations/21/project-record-archives/milestones`, () => HttpResponse.json(restored ? [] : [{ id: 42, project_id: 5, name: "Foundation", project_name: "Site", can_delete: true }])),
    http.post(`${base}/organizations/21/project-record-archives/milestones/42/restore`, () => { restored = true; return new HttpResponse(null, { status: 204 }); }),
  );
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["projects"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Project milestones" }));
  await user.click(await screen.findByRole("button", { name: "Restore Site · Foundation" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Confirm restore" }));
  await waitFor(() => expect(restored).toBe(true));
  await waitFor(() => expect(screen.queryByText("Site · Foundation")).not.toBeInTheDocument());
});

test("shows protected history without a permanent delete action", async () => {
  let restored = false;
  server.use(
    http.get(`${base}/organizations/21/contract-record-archives/contracts`, () => HttpResponse.json([{ id: 9, name: "Signed agreement", can_delete: false }])),
    http.post(`${base}/organizations/21/contract-record-archives/contracts/9/restore`, () => { restored = true; return new HttpResponse(null, { status: 204 }); }),
  );
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["projects"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Contracts" }));
  await screen.findByText(/Signed agreement/);
  expect(screen.getByRole("button", { name: "Restore Signed agreement" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Delete Signed agreement permanently" })).not.toBeInTheDocument();
  expect(screen.getByText(/Permanent deletion unavailable/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Restore Signed agreement" }));
  await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirm restore" }));
  await waitFor(() => expect(restored).toBe(true));
});

test("a failed stored-file deletion refreshes the row and offers a retry", async () => {
  let pending = false;
  server.use(
    http.get(`${base}/organizations/21/employee-file-archives/attachments`, () => HttpResponse.json([{ id: 7, name: "Ada · passport.pdf", can_delete: true, delete_reason: null, deletion_pending: pending }])),
    http.delete(`${base}/organizations/21/employee-file-archives/attachments/7`, () => { pending = true; return HttpResponse.json({ detail: "Storage unavailable" }, { status: 500 }); }),
  );
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["employees"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Employee files" }));
  await user.click(await screen.findByRole("button", { name: "Delete Ada · passport.pdf permanently" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Confirm deletion" }));
  await within(confirm).findByRole("alert");
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(await screen.findByText(/Deletion incomplete; retry to finish/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Delete Ada · passport.pdf permanently" })).toHaveTextContent("Retry deletion");
  expect(screen.queryByRole("button", { name: "Restore Ada · passport.pdf" })).not.toBeInTheDocument();
});

test("reversing an archived payment requires confirmation and preserves the audit path", async () => {
  let reversed = false;
  server.use(
    http.get(`${base}/organizations/21/payment-archives`, () => HttpResponse.json(reversed ? [] : [{ id: 7, invoice_ref: "INV-7", payment_date: "2026-01-01", amount_minor: 2500, currency: "USD", can_reverse: true, reverse_reason: null }])),
    http.post(`${base}/organizations/21/payments/7/reverse`, () => { reversed = true; return new HttpResponse(null, { status: 204 }); }),
  );
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["invoices", "payments"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Payments" }));
  await user.click(await screen.findByRole("button", { name: /^Reverse INV-7/ }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm).toHaveTextContent("does not issue a refund");
  await user.click(within(confirm).getByRole("button", { name: "Confirm reversal" }));
  await waitFor(() => expect(reversed).toBe(true));
});

test("restores an archived document template and explains its default", async () => {
  let restored = false;
  server.use(
    http.get(`${base}/organizations/21/document-template-archives`, () => HttpResponse.json(restored ? [] : [{ id: "quote-1", name: "Standard quote", kind: "quote", can_delete: false }])),
    http.post(`${base}/organizations/21/document-templates/quote-1/restore`, () => { restored = true; return new HttpResponse(null, { status: 204 }); }),
  );
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["quotes"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Document templates" }));
  await user.click(await screen.findByRole("button", { name: "Restore Standard quote" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm).toHaveTextContent(/default/i);
  await user.click(within(confirm).getByRole("button", { name: "Confirm restore" }));
  await waitFor(() => expect(restored).toBe(true));
});

test("searches all archived suppliers on the server and resets pagination", async () => {
  const requests: Array<{ q: string; offset: string }> = [];
  server.use(http.get(`${base}/organizations/21/suppliers/archived`, ({ request }) => {
    const params = new URL(request.url).searchParams;
    requests.push({ q: params.get("q") ?? "", offset: params.get("offset") ?? "0" });
    if (params.get("q") === "Acme") return HttpResponse.json([{ id: 501, name: "Acme Supplies" }]);
    return HttpResponse.json(Array.from({ length: 101 }, (_, index) => ({ id: index + 1, name: `Supplier ${index + 1}` })));
  }));
  const { user } = await coreSetup("/org/21/settings/cleanup", "owner", ["suppliers"]);
  await user.click(await screen.findByLabelText("Record type"));
  await user.click(await screen.findByRole("option", { name: "Suppliers" }));
  await screen.findByRole("button", { name: "Restore Supplier 1" });
  await user.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(requests.some((request) => request.offset === "100")).toBe(true));
  await user.type(screen.getByLabelText("Search records"), "Acme");
  expect(await screen.findByRole("button", { name: "Restore Acme Supplies" })).toBeVisible();
  expect(requests).toContainEqual({ q: "Acme", offset: "0" });
});
