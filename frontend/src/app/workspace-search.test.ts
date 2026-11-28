import { expect, test } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { queryKey } from "../auth/session";
import type { RequestContext } from "../api/client";
import { collectSearchEntries, collectStaticSearchEntries } from "./workspace-search";

const alpha: RequestContext = {
  sessionKey: "session-a",
  generation: 3,
  userId: 7,
  orgId: 21,
};
const modules = ["clients", "projects", "invoices", "quotes", "employees"];
const client = {
  id: 4,
  name: "Legal Client",
  contact_name: "Ada",
  email: "ada@example.test",
  meta_json: { display_name: "Short Client" },
};

function seeded() {
  const cache = new QueryClient();
  cache.setQueryData(queryKey(alpha, "clients"), [client]);
  cache.setQueryData(queryKey(alpha, "projects", "all"), [
    { id: 5, name: "Site", tagline: "Phase one", status: "Active" },
  ]);
  cache.setQueryData(queryKey(alpha, "documents", "invoice"), [
    { id: 6, kind: "invoice", reference: "INV-6", recipient: "Short Client" },
  ]);
  cache.setQueryData(queryKey(alpha, "documents", "quote"), [
    { id: 8, kind: "quote", reference: "Q-8", project: "Site" },
  ]);
  cache.setQueryData(queryKey(alpha, "employees"), [
    {
      id: 9,
      name: "Grace Hopper",
      role: "Foreman",
      email: "grace@example.test",
      phone: "555-0100",
      national_id: "SECRET-ID",
    },
  ]);
  return cache;
}

test("collects clients, projects, invoices, quotes and employees from the loaded cache with org-scoped links", () => {
  const entries = collectSearchEntries(seeded(), alpha, modules);
  expect(entries).toEqual(
    expect.arrayContaining([
      {
        id: "client:4",
        group: "Client",
        label: "Short Client",
        detail: "Legal Client",
        href: "/org/21/clients/4",
      },
      {
        id: "project:5",
        group: "Project",
        label: "Site",
        detail: "Phase one",
        href: "/org/21/projects/5",
      },
      {
        id: "invoice:6",
        group: "Invoice",
        label: "INV-6",
        detail: "Short Client",
        href: "/org/21/invoices/6",
      },
      {
        id: "quote:8",
        group: "Quote",
        label: "Q-8",
        detail: "Site",
        href: "/org/21/quotes/8",
      },
      {
        id: "employee:9",
        group: "Employee",
        label: "Grace Hopper",
        detail: "Foreman",
        href: "/org/21/employees/9",
      },
    ]),
  );
  expect(entries).toHaveLength(5);
});

test("never returns another organization, session, generation or user, and never contact or identity data", () => {
  const cache = seeded();
  const otherOrg = { ...alpha, orgId: 22 };
  const otherSession = { ...alpha, sessionKey: "session-b" };
  const staleGeneration = { ...alpha, generation: 2 };
  const otherUser = { ...alpha, userId: 8 };
  for (const [index, context] of [
    otherOrg,
    otherSession,
    staleGeneration,
    otherUser,
  ].entries())
    cache.setQueryData(queryKey(context, "clients"), [
      { id: 100 + index, name: `Foreign ${index}` },
    ]);
  const entries = collectSearchEntries(cache, alpha, modules);
  expect(entries.map((entry) => entry.label).join("|")).not.toMatch(/Foreign/);
  expect(
    collectSearchEntries(cache, otherOrg, modules).map((entry) => entry.id),
  ).toEqual(["client:100"]);
  const serialised = JSON.stringify(entries);
  for (const secret of [
    "grace@example.test",
    "555-0100",
    "SECRET-ID",
    "ada@example.test",
  ])
    expect(serialised).not.toContain(secret);
});

test("only searches modules that are enabled for the organization", () => {
  const entries = collectSearchEntries(seeded(), alpha, ["clients"]);
  expect(entries.map((entry) => entry.id)).toEqual(["client:4"]);
  expect(collectSearchEntries(seeded(), alpha, [])).toEqual([]);
});

test("deduplicates records seen under several query keys and ignores malformed rows", () => {
  const cache = seeded();
  cache.setQueryData(queryKey(alpha, "projects", 4), [
    { id: 5, name: "Site" },
    { id: "bad", name: "No id" },
    { id: -1, name: "Negative" },
    null,
  ]);
  const projects = collectSearchEntries(cache, alpha, modules).filter(
    (entry) => entry.group === "Project",
  );
  expect(projects.map((entry) => entry.id)).toEqual(["project:5"]);
  expect(
    collectSearchEntries(cache, { ...alpha, orgId: null }, modules),
  ).toEqual([]);
});

test("static search entries follow settings capabilities and point counter quick action at /sales/new", () => {
  const retailEntries = collectStaticSearchEntries(
    21,
    ["clients", "customer_accounts", "sales", "price_book"],
    "owner",
  );
  const counter = retailEntries.find((entry) => entry.id === "action:counter");
  expect(counter?.href).toBe("/org/21/sales/new");
  expect(
    retailEntries.find((entry) => entry.id === "settings:payments")?.label,
  ).toBe("Counter Payment Modes");
  expect(
    retailEntries.find((entry) => entry.id === "action:new-invoice"),
  ).toBeUndefined();

  const serviceEntries = collectStaticSearchEntries(
    21,
    ["clients", "invoices", "quotes", "payments"],
    "owner",
  );
  expect(
    serviceEntries.find((entry) => entry.id === "settings:payments"),
  ).toBeUndefined();
  expect(
    serviceEntries.find((entry) => entry.id === "settings:outlets"),
  ).toBeUndefined();
  expect(
    serviceEntries.find((entry) => entry.id === "action:counter"),
  ).toBeUndefined();
  expect(
    serviceEntries.find((entry) => entry.id === "action:new-invoice")?.href,
  ).toBe("/org/21/invoices/new");

  // Quick actions never point at nonexistent /new routes, and viewers do not get create actions
  const fullEntries = collectStaticSearchEntries(
    21,
    ["clients", "projects", "price_book", "invoices", "quotes"],
    "owner",
  );
  expect(fullEntries.find((entry) => entry.id === "action:new-client")?.href).toBe(
    "/org/21/clients",
  );
  expect(fullEntries.find((entry) => entry.id === "action:new-project")?.href).toBe(
    "/org/21/projects",
  );
  expect(fullEntries.find((entry) => entry.id === "action:new-item")?.href).toBe(
    "/org/21/price_book",
  );

  const viewerEntries = collectStaticSearchEntries(
    21,
    ["clients", "projects", "price_book", "invoices", "quotes"],
    "viewer",
  );
  expect(
    viewerEntries.filter((entry) => entry.id.startsWith("action:")),
  ).toHaveLength(0);
});
