/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setupTemplates,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import { readLibrary, TOO_LARGE_MESSAGE, type TemplateItem } from "./template-model";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

const GALLERY = "/org/21/documents/templates";
const standard = templateItem("q1", "Standard quote", "quote", "classic_corporate", {}, "classic_corporate");
const site = templateItem("q2", "Site quote", "quote", "construction_subcontractor");
const invoice = templateItem("i1", "Standard invoice", "invoice", "modern_agency");

function worldWith(items: TemplateItem[] = [standard, site, invoice]) {
  return templateWorld(libraryWith(items, { quote: "q1" }));
}
const savedLibrary = (world: ReturnType<typeof templateWorld>) => readLibrary(world.meta);
const titles = () =>
  screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);

test("lists the organization's templates first, then the read-only starters, with the default marked", async () => {
  await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByRole("heading", { name: "Document templates", level: 1 });
  expect(titles()).toEqual([
    "Standard quote",
    "Site quote",
    "Classic Corporate",
    "Subcontracting & BOQ",
    "Modern Agency",
    "Clean Minimal",
    "Official Letterhead",
  ]);
  const card = screen.getByRole("article", { name: "Standard quote" });
  expect(within(card).getByText("Default")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Site quote" })).queryByText("Default")).toBeNull();
  // Plain lines from the real settings; the Classic starter is Solid colour, bordered, standard rows, boxed totals.
  expect(
    within(card).getByText("Table header: Solid colour · Grid: Bordered · Rows: Standard"),
  ).toBeVisible();
  expect(within(card).getByText("Totals: Boxed")).toBeVisible();
  expect(within(card).getByText("Page: Classic corporate")).toBeVisible();
  expect(within(card).getByText("Includes: Signature line")).toBeVisible();
  expect(within(card).getByText("Accent colour #1E3A8A")).toBeVisible();
  expect(within(card).getByText("Based on Classic Corporate.")).toBeVisible();
  const starter = screen.getByRole("article", { name: "Modern Agency" });
  expect(within(starter).getByText("Starter")).toBeVisible();
  expect(within(starter).getByText("Totals: Plain list")).toBeVisible();
  expect(within(starter).getByText("Page: Organization default")).toBeVisible();
  // No picture of a page: the cards carry text only.
  expect(document.querySelector(".tpl-card img, .tpl-card canvas, .tpl-card iframe")).toBeNull();
  expect(screen.getByText("3 of 8 templates")).toBeVisible();
});

test("the Quotes and Invoices tabs follow the kind in the URL", async () => {
  const { user } = await setupTemplates(`${GALLERY}?kind=invoice`, { world: worldWith() });
  const tabs = await screen.findByRole("navigation", { name: "Document types" });
  expect(within(tabs).getByRole("link", { name: "Invoices" })).toHaveAttribute("aria-current", "page");
  expect(within(tabs).getByRole("link", { name: "Quotes" })).not.toHaveAttribute("aria-current");
  expect(titles()[0]).toBe("Standard invoice");
  expect(screen.queryByRole("heading", { name: "Standard quote" })).toBeNull();
  // An invoice has bank details by default, a quote does not.
  expect(
    within(screen.getByRole("article", { name: "Standard invoice" })).getByText(/Bank details/),
  ).toBeVisible();
  await user.click(within(tabs).getByRole("link", { name: "Quotes" }));
  expect(await screen.findByRole("heading", { name: "Standard quote" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Standard invoice" })).toBeNull();
});

test("only the kinds whose module is on are offered", async () => {
  await setupTemplates(`${GALLERY}?kind=invoice`, { world: worldWith(), modules: ["quotes"] });
  const tabs = await screen.findByRole("navigation", { name: "Document types" });
  expect(within(tabs).queryByRole("link", { name: "Invoices" })).toBeNull();
  expect(await screen.findByRole("heading", { name: "Standard quote" })).toBeVisible();
});

test("Use as default moves the default badge and saves it in the library", async () => {
  const { user, world } = await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Site quote");
  await user.click(screen.getByRole("button", { name: "Use Site quote as default" }));
  await waitFor(() => expect(savedLibrary(world).defaultByKind.quote).toBe("q2"));
  const card = await screen.findByRole("article", { name: "Site quote" });
  expect(await within(card).findByText("Default")).toBeVisible();
  expect(
    within(screen.getByRole("article", { name: "Standard quote" })).queryByText("Default"),
  ).toBeNull();
  // The other keys of meta_json travel with the library.
  expect(world.meta.unknown).toEqual({ keep: 1 });
  // The default has no "Use as default" button, and can be released from its menu.
  expect(screen.queryByRole("button", { name: "Use Site quote as default" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Actions for Site quote" }));
  await user.click(await screen.findByRole("menuitem", { name: "Stop using as default" }));
  await waitFor(() => expect(savedLibrary(world).defaultByKind.quote).toBeUndefined());
});

test("Duplicate saves a copy with a free name", async () => {
  const { user, world } = await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Standard quote");
  await user.click(screen.getByRole("button", { name: "Duplicate Standard quote" }));
  expect(await screen.findByRole("heading", { name: "Standard quote copy" })).toBeVisible();
  expect(savedLibrary(world).items.map((item) => item.name)).toEqual([
    "Standard quote",
    "Site quote",
    "Standard invoice",
    "Standard quote copy",
  ]);
  await user.click(screen.getByRole("button", { name: "Duplicate Standard quote" }));
  expect(await screen.findByRole("heading", { name: "Standard quote copy 2" })).toBeVisible();
});

test("Rename validates the name and saves it", async () => {
  const { user, world } = await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Site quote");
  await user.click(screen.getByRole("button", { name: "Actions for Site quote" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename template" });
  const name = within(dialog).getByLabelText(/^Name/);
  await user.clear(name);
  await user.click(within(dialog).getByRole("button", { name: "Save name" }));
  expect(await within(dialog).findByText("Give the template a name.")).toBeVisible();
  await user.type(name, "standard QUOTE");
  await user.click(within(dialog).getByRole("button", { name: "Save name" }));
  expect(await within(dialog).findByText("A template with this name already exists.")).toBeVisible();
  expect(world.puts).toHaveLength(0);
  await user.clear(name);
  await user.type(name, "Big site quote");
  await user.click(within(dialog).getByRole("button", { name: "Save name" }));
  expect(await screen.findByRole("heading", { name: "Big site quote" })).toBeVisible();
  expect(savedLibrary(world).items.find((item) => item.id === "q2")?.name).toBe("Big site quote");
  // The same name is fine for the other kind.
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Delete says what happens to documents and the default, then removes the template", async () => {
  const { user, world } = await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Standard quote");
  await user.click(screen.getByRole("button", { name: "Actions for Standard quote" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText(/Documents already using it keep their design\./)).toBeVisible();
  expect(within(confirm).getByText(/default for new quotes/)).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Delete template" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Standard quote" })).toBeNull());
  const saved = savedLibrary(world);
  expect(saved.items.map((item) => item.id)).toEqual(["q2", "i1"]);
  expect(saved.defaultByKind.quote).toBeUndefined();
});

test("New template creates from a starter or one of your own and opens the editor", async () => {
  const { user, world } = await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Standard quote");
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  expect(within(dialog).getByText(/This template is for quotes/)).toBeVisible();
  // Own templates of the same kind are offered next to the starters; the other kind's are not.
  await user.click(within(dialog).getByRole("combobox", { name: "Start from" }));
  const listbox = await screen.findByRole("listbox");
  const labels = within(listbox).getAllByRole("option").map((option) => option.textContent ?? "");
  expect(labels.some((label) => label.includes("Standard quote (your template)"))).toBe(true);
  expect(labels.some((label) => label.includes("Standard invoice"))).toBe(false);
  await user.keyboard("{Escape}");
  await user.type(within(dialog).getByLabelText(/^Name/), "Retainer quote");
  await chooseOption(user, within(dialog).getByRole("combobox", { name: "Start from" }), /Clean Minimal/);
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  expect(await screen.findByRole("heading", { name: "Edit template" })).toBeVisible();
  expect(screen.getByLabelText("Template name")).toHaveValue("Retainer quote");
  const created = savedLibrary(world).items.find((item) => item.name === "Retainer quote");
  expect(created).toMatchObject({ kind: "quote", basePreset: "clean_minimal" });
});

test("the name must be given and free; the template limit and size limit are shown in plain words", async () => {
  const eight = Array.from({ length: 8 }, (_, i) =>
    templateItem(`t${i}`, `Template ${i}`, i % 2 ? "invoice" : "quote"),
  );
  const { user, world } = await setupTemplates(GALLERY, { world: templateWorld(libraryWith(eight)) });
  await screen.findByText("8 of 8 templates");
  await user.click(screen.getByRole("button", { name: "Duplicate Template 0" }));
  expect(
    await screen.findByText("You can keep up to 8 templates. Delete one to add another."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  await user.type(within(dialog).getByLabelText(/^Name/), "template 0");
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  expect(await within(dialog).findByText("A template with this name already exists.")).toBeVisible();
  const name = within(dialog).getByLabelText(/^Name/);
  await user.clear(name);
  await user.type(name, "One too many");
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  expect(
    await within(dialog).findByText("You can keep up to 8 templates. Delete one to add another."),
  ).toBeVisible();
  expect(world.puts).toHaveLength(0);
});

test("a server refusal for size reads as a plain size message", async () => {
  const world = worldWith();
  world.putStatus = 413;
  const { user } = await setupTemplates(GALLERY, { world });
  await screen.findByText("Standard quote");
  await user.click(screen.getByRole("button", { name: "Use Site quote as default" }));
  expect(await screen.findByText(TOO_LARGE_MESSAGE)).toBeVisible();
  expect(
    within(screen.getByRole("article", { name: "Site quote" })).queryByText("Default"),
  ).toBeNull();
});

test("a library close to the size limit shows a warning", async () => {
  const bulky = templateItem("big", "Bulky", "quote", "classic_corporate", {
    note: "x".repeat(12500),
  } as TemplateItem["overrides"]);
  await setupTemplates(GALLERY, { world: templateWorld(libraryWith([bulky])) });
  expect(await screen.findByText("Your templates are close to the size limit")).toBeVisible();
  expect(screen.getByText(/of the space for template settings is used/)).toBeVisible();
});

test("with no templates of its own the page explains and offers to customise a starter", async () => {
  const { user, world } = await setupTemplates(GALLERY);
  expect(await screen.findByText("No quote templates of your own yet")).toBeVisible();
  expect(screen.getByText("0 of 8 templates")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Customise a starter" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  expect(within(dialog).getByRole("combobox", { name: "Start from" })).toHaveValue(
    "Classic Corporate (starter)",
  );
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  // A starter card customises in one step: "<Starter> (custom)", then the editor.
  await user.click(screen.getByRole("button", { name: "Customise Modern Agency" }));
  expect(await screen.findByRole("heading", { name: "Edit template" })).toBeVisible();
  expect(screen.getByLabelText("Template name")).toHaveValue("Modern Agency (custom)");
  expect(savedLibrary(world).items).toHaveLength(1);
});

test("a viewer sees everything and can change nothing", async () => {
  await setupTemplates(GALLERY, { world: worldWith(), role: "viewer" });
  await screen.findByText("Standard quote");
  expect(
    screen.getByText("You can look at templates here. Only owners and admins can create or change them."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "New template" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Use .* as default/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Duplicate/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Customise/ })).toBeNull();
  expect(screen.getByRole("link", { name: "View Standard quote" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates/q1",
  );
  expect(screen.getByRole("link", { name: "View Modern Agency" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates/modern_agency?kind=quote",
  );
  // The Default badge is information, not an action, so it stays.
  expect(within(screen.getByRole("article", { name: "Standard quote" })).getByText("Default")).toBeVisible();
});

test("a member can read but not change; a cashier and a workspace without either module are turned away", async () => {
  await setupTemplates(GALLERY, { world: worldWith(), role: "member" });
  await screen.findByText("Standard quote");
  expect(screen.queryByRole("button", { name: "New template" })).toBeNull();
  cleanup();
  server.resetHandlers();
  await setupTemplates(GALLERY, { world: worldWith(), role: "cashier", modules: ["quotes", "invoices", "sales"] });
  expect(await screen.findByText("Access denied")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Document templates", level: 1 })).toBeNull();
  cleanup();
  server.resetHandlers();
  await setupTemplates(GALLERY, { world: worldWith(), modules: ["clients"] });
  expect(await screen.findByText("This page is unavailable in your workspace.")).toBeVisible();
});

test("Settings > Branding links to the gallery while quotes or invoices are on", async () => {
  await setupTemplates("/org/21/settings/branding", { world: worldWith(), modules: ["invoices"] });
  const link = await screen.findByRole("link", { name: "Document templates" });
  expect(link).toHaveAttribute("href", "/org/21/documents/templates");
  cleanup();
  server.resetHandlers();
  await setupTemplates("/org/21/settings/branding", { world: worldWith(), modules: ["clients"] });
  await screen.findByRole("heading", { name: "Brand Appearance" });
  expect(screen.queryByRole("link", { name: "Document templates" })).toBeNull();
});
