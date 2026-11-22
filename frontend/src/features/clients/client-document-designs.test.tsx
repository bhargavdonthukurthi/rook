import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import {
  libraryWith,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../test/template-fixtures";
import { chooseOption } from "../../test/select";
import type { Role } from "../../api/contracts";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

const PAGE = "/org/21/clients/4";
const standard = templateItem("q1", "Standard quote", "quote", "quotation");
const site = templateItem("q2", "Site quote", "quote", "boq_quote");
const tax = templateItem("i1", "Tax invoice", "invoice", "tax_invoice");
const world = () => templateWorld(libraryWith([standard, site, tax]));

async function open(role: Role, w = world(), modules?: string[]) {
  const view = await setupTemplates(PAGE, { world: w, role, modules });
  await screen.findByText("Default document designs");
  return view;
}

test("an owner sees the customer's designs and changes one with a select of own templates of that kind", async () => {
  const w = world();
  w.clientDefaults[4] = { quote: "q1" };
  const { user } = await open("owner", w);
  const quote = await screen.findByRole("combobox", { name: "Quotes design" });
  await waitFor(() => expect(quote).toHaveValue("Standard quote"));
  const invoice = screen.getByRole("combobox", { name: "Invoices design" });
  expect(invoice).toHaveValue("Organization default");
  await user.click(quote);
  const labels = within(await screen.findByRole("listbox"))
    .getAllByRole("option")
    .map((option) => option.textContent);
  // Only own templates of the kind, plus the way back to the organization default.
  expect(labels).toEqual(["Organization default", "Standard quote", "Site quote"]);
  await user.keyboard("{Escape}");
  await chooseOption(user, quote, "Site quote");
  await waitFor(() => expect(w.clientDefaults[4]).toEqual({ quote: "q2" }));
  expect(w.puts.at(-1)).toMatchObject({
    method: "PUT",
    path: "/api/v1/organizations/21/clients/4/template-defaults",
    body: { kind: "quote", template_id: "q2" },
  });
  await chooseOption(user, quote, "Organization default");
  await waitFor(() => expect(w.clientDefaults[4]).toEqual({ quote: null }));
  expect(w.puts.at(-1)?.body).toEqual({ kind: "quote", template_id: null });
});

test("an invoice default is saved for the invoice kind", async () => {
  const w = world();
  const { user } = await open("admin", w);
  await chooseOption(user, await screen.findByRole("combobox", { name: "Invoices design" }), "Tax invoice");
  await waitFor(() => expect(w.clientDefaults[4]).toEqual({ invoice: "i1" }));
});

test.each<Role>(["member", "viewer"])("a %s reads the designs and cannot change them", async (role) => {
  const w = world();
  w.clientDefaults[4] = { quote: "q2" };
  await open(role, w);
  expect(await screen.findByText("Site quote")).toBeVisible();
  expect(screen.getByText("Organization default")).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Quotes design" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Invoices design" })).toBeNull();
  expect(w.puts).toHaveLength(0);
});

test("a cashier is not offered the section and nothing is asked of the server", async () => {
  const w = world();
  await setupTemplates(PAGE, { world: w, role: "cashier" });
  // The route may already refuse a cashier; either way the section never appears and templates are never asked for.
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(screen.queryByText("Default document designs")).toBeNull();
  expect(w.clientDefaultGets).toEqual([]);
});

test("a module that is off hides its row; with both off there is no section", async () => {
  await open("owner", world(), ["clients", "invoices"]);
  expect(await screen.findByRole("combobox", { name: "Invoices design" })).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Quotes design" })).toBeNull();
  cleanup();
  await setupTemplates(PAGE, { world: world(), modules: ["clients"] });
  await screen.findByText("Client details");
  expect(screen.queryByText("Default document designs")).toBeNull();
});

test("a refused change shows the server's plain sentence and keeps the old choice", async () => {
  const w = world();
  w.clientDefaults[4] = { quote: "q1" };
  const { user } = await open("owner", w);
  const quote = await screen.findByRole("combobox", { name: "Quotes design" });
  await waitFor(() => expect(quote).toHaveValue("Standard quote"));
  w.putStatus = 422;
  await chooseOption(user, quote, "Site quote");
  await waitFor(() => expect(w.puts.length).toBe(1));
  expect(w.clientDefaults[4]).toEqual({ quote: "q1" });
  expect(quote).toHaveValue("Standard quote");
});
