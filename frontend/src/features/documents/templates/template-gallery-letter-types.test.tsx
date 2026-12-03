import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  FULL_DOCUMENT_MODULES,
  libraryWith,
  progressiveTemplateWorld,
  setupTemplates,
  stubObjectUrls,
  templateItem,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import { templateToFile } from "./template-import-export";
import { LETTER_TYPES } from "./letter-types";
import { LETTER_STARTER_DESIGNS, designsForKind, type TemplateItem } from "./template-model";

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
  stubObjectUrls();
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const LETTERS = "/org/21/documents/templates?kind=letter";
const withType = (item: TemplateItem, category: string): TemplateItem => ({ ...item, category });
const offerA = withType(templateItem("o1", "Offer A", "letter"), "offer");
const offerB = withType(templateItem("o2", "Offer B", "letter"), "offer");
const experience = withType(templateItem("e1", "Experience A", "letter"), "experience");
const plain = templateItem("p1", "Plain letter", "letter");
const quote = templateItem("q1", "Standard quote", "quote", "quotation");

const world = () => {
  const lib = libraryWith([offerA, offerB, experience, plain, quote], { letter: "p1" });
  lib.defaultByCategory = { letter: { offer: "o1" } };
  return progressiveTemplateWorld(lib);
};
const ownTitles = () =>
  screen
    .getAllByRole("heading", { level: 3 })
    .map((heading) => heading.textContent)
    .filter(
      (title) =>
        !designsForKind("letter").some((design) => design.name === title) &&
        !LETTER_STARTER_DESIGNS.some((design) => design.name === title),
    );

test("each letter type shows its own default badge, and the uncategorised default keeps the plain one", async () => {
  await setupTemplates(LETTERS, { world: world() });
  const offer = await screen.findByRole("article", { name: "Offer A" });
  expect(within(offer).getByText("Default for Offer letter")).toBeVisible();
  expect(within(offer).getByText("Letter type: Offer letter")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Offer B" })).queryByText(/Default/)).toBeNull();
  expect(within(screen.getByRole("article", { name: "Plain letter" })).getByText("Default")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Experience A" })).queryByText(/Default/)).toBeNull();
});

test("the Letter type filter offers All and the types in use, and narrows the list", async () => {
  const { user } = await setupTemplates(LETTERS, {
    world: world(),
    modules: FULL_DOCUMENT_MODULES,
  });
  await screen.findByRole("article", { name: "Offer A" });
  const filter = screen.getByRole("combobox", { name: /Letter type/ });
  await user.click(filter);
  const labels = within(await screen.findByRole("listbox"))
    .getAllByRole("option")
    .map((option) => option.textContent);
  // The types in use plus every type a built-in starter exists for.
  expect(labels).toEqual([
    "All letter types",
    "Appreciation letter",
    "Experience letter",
    "Offer letter",
    "Other",
    "Promotion letter",
    "Recommendation letter",
    "Relieving letter",
    "Salary revision letter",
    "Termination letter",
    "Undertaking",
    "Warning letter",
  ]);
  await user.keyboard("{Escape}");
  await chooseOption(user, filter, "Offer letter");
  expect(ownTitles()).toEqual(["Offer A", "Offer B"]);
  // The built-in starters narrow with it: only the offer starter is left, in its own group; other designs are hidden.
  expect(screen.getByRole("group", { name: "Offer letter" })).toBeVisible();
  expect(screen.queryByRole("group", { name: "Experience letter" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Other designs" })).toBeNull();
  await chooseOption(user, filter, "All letter types");
  expect(ownTitles()).toHaveLength(4);
});

test("the Letters tab lists a starter per letter type in groups, and 'Use this starter' files the template under the type", async () => {
  const { user, world: w } = await setupTemplates(LETTERS, {
    world: world(),
    modules: FULL_DOCUMENT_MODULES,
  });
  await screen.findByRole("article", { name: "Offer A" });
  for (const type of LETTER_TYPES)
    expect(screen.getByRole("group", { name: type.label })).toBeVisible();
  expect(screen.getByRole("group", { name: "Other designs" })).toBeVisible();
  const experience = screen.getByRole("group", { name: "Experience letter" });
  expect(within(experience).getByRole("heading", { name: "Experience certificate" })).toBeVisible();
  await user.click(within(experience).getByRole("button", { name: "Use this starter: Experience certificate" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  await waitFor(() => expect(w.puts.some((put) => put.method === "POST")).toBe(true));
  expect(w.puts.find((put) => put.method === "POST")?.body).toMatchObject({
    kind: "letter",
    category: "experience",
    name: "Experience certificate",
  });
});

test("quotes have no Letter type filter", async () => {
  await setupTemplates("/org/21/documents/templates", { world: world() });
  await screen.findByRole("article", { name: "Standard quote" });
  expect(screen.queryByRole("combobox", { name: /Letter type/ })).toBeNull();
});

test("Use as default for a letter type replaces only that type's default", async () => {
  const { user, world: w } = await setupTemplates(LETTERS, { world: world() });
  await screen.findByRole("article", { name: "Offer B" });
  await user.click(screen.getByRole("button", { name: "Use as default: Offer B for Offer letter" }));
  await waitFor(() => expect(w.rows.find((row) => row.id === "o2")?.is_default).toBe(true));
  expect(w.rows.find((row) => row.id === "o1")?.is_default).toBe(false);
  expect(w.rows.find((row) => row.id === "p1")?.is_default).toBe(true);
  expect(w.puts.filter((put) => put.path.endsWith("/defaults/letter")).map((put) => put.body)).toEqual([
    { template_id: "o2", category: "offer" },
  ]);
});

test("New template for a letter has a Letter type select that is saved as the category; a quote has none", async () => {
  const { user, world: w } = await setupTemplates(LETTERS, { world: world() });
  await screen.findByRole("article", { name: "Offer A" });
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  await user.type(within(dialog).getByLabelText(/^Name/), "Promotion letter A");
  const type = within(dialog).getByRole("combobox", { name: "Letter type" });
  expect(type).toHaveValue("Not set");
  await chooseOption(user, type, "Promotion letter");
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  await waitFor(() => expect(w.rows.some((row) => row.name === "Promotion letter A")).toBe(true));
  const created = w.rows.find((row) => row.name === "Promotion letter A");
  expect(created).toMatchObject({ kind: "letter", category: "promotion" });
  // The stored value is the id, not the label.
  expect(w.puts.find((put) => put.method === "POST")?.body).toMatchObject({ category: "promotion" });
});

test("a letter created without a type sends no category", async () => {
  const { user, world: w } = await setupTemplates(LETTERS, { world: world() });
  await screen.findByRole("article", { name: "Offer A" });
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  await user.type(within(dialog).getByLabelText(/^Name/), "Untyped letter");
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  await waitFor(() => expect(w.puts.some((put) => put.method === "POST")).toBe(true));
  expect("category" in w.puts.find((put) => put.method === "POST")!.body).toBe(false);
});

test("New template for a quote has no Letter type select", async () => {
  const { user } = await setupTemplates("/org/21/documents/templates", { world: world() });
  await screen.findByRole("article", { name: "Standard quote" });
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  expect(within(dialog).queryByRole("combobox", { name: "Letter type" })).toBeNull();
});

test("duplicating a letter keeps its type", async () => {
  const { user, world: w } = await setupTemplates(LETTERS, { world: world() });
  await screen.findByRole("article", { name: "Experience A" });
  await user.click(screen.getByRole("button", { name: "Duplicate Experience A" }));
  await waitFor(() => expect(w.rows.some((row) => row.name === "Experience A copy")).toBe(true));
  expect(w.rows.find((row) => row.name === "Experience A copy")).toMatchObject({ category: "experience" });
});

test("exporting and importing a letter keeps its type", async () => {
  const { user, world: w } = await setupTemplates(LETTERS, { world: world() });
  await screen.findByRole("article", { name: "Offer A" });
  const importFile = async (content: string) => {
    await user.click(screen.getByRole("button", { name: "Import template" }));
    const dialog = await screen.findByRole("dialog", { name: "Import template" });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File([content], "t.rook-template.json", { type: "application/json" }));
    await user.click(await within(dialog).findByRole("button", { name: "Import template" }));
  };
  const file = templateToFile(offerA);
  expect(file.category).toBe("offer");
  await importFile(JSON.stringify(file));
  await waitFor(() => expect(w.rows.some((row) => row.name === "Offer A (imported)")).toBe(true));
  expect(w.rows.find((row) => row.name === "Offer A (imported)")).toMatchObject({ kind: "letter", category: "offer" });
  expect(w.puts.find((put) => put.method === "POST")?.body).toMatchObject({ category: "offer" });
});

test("the Letter type filter is kept in the letterType search param: read on load, written on change", async () => {
  const { user, router } = await setupTemplates(`${LETTERS}&letterType=offer`, { world: world() });
  await screen.findByRole("article", { name: "Offer A" });
  // read on load
  expect(ownTitles()).toEqual(["Offer A", "Offer B"]);
  const filter = screen.getByRole("combobox", { name: /Letter type/ });
  // written on change, the kind stays
  await chooseOption(user, filter, "Experience letter");
  expect(ownTitles()).toEqual(["Experience A"]);
  const search = new URLSearchParams(router.state.location.search);
  expect(search.get("letterType")).toBe("experience");
  expect(search.get("kind")).toBe("letter");
  await chooseOption(user, filter, "All letter types");
  const cleared = new URLSearchParams(router.state.location.search);
  expect(cleared.has("letterType")).toBe(false);
  expect(cleared.get("kind")).toBe("letter");
  expect(ownTitles()).toHaveLength(4);
});

test("an unknown letterType in the URL reads as all letter types", async () => {
  await setupTemplates(`${LETTERS}&letterType=nonsense`, { world: world() });
  await screen.findByRole("article", { name: "Offer A" });
  expect(ownTitles()).toHaveLength(4);
});
