/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { base, server } from "../../../test/identity-fixtures";
import {
  FULL_DOCUMENT_MODULES,
  libraryWith,
  progressiveTemplateWorld,
  setupTemplates,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import {
  createTemplate,
  designSchema,
  designsForKind,
  MAX_TEMPLATES,
  TOO_LARGE_MESSAGE,
  type TemplateItem,
} from "./template-model";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

const GALLERY = "/org/21/documents/templates";
const standard = templateItem("q1", "Standard quote", "quote", "quotation");
const site = templateItem("q2", "Site quote", "quote", "boq_quote");
const invoice = templateItem("i1", "Standard invoice", "invoice", "tax_invoice");
const designNames = (kind: "quote" | "invoice" | "letter") => designsForKind(kind).map((d) => d.name);

function worldWith(items: TemplateItem[] = [standard, site, invoice]) {
  return progressiveTemplateWorld(libraryWith(items, { quote: "q1" }));
}
const savedLibrary = (world: ReturnType<typeof templateWorld>) => world.library();
const titles = () =>
  screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);

test("lists the organization's templates first, then the built-in starters, with the default marked", async () => {
  await setupTemplates(GALLERY, {
    world: worldWith(),
    modules: FULL_DOCUMENT_MODULES,
  });
  await screen.findByRole("heading", { name: "Document templates", level: 1 });
  await screen.findByText("Standard quote"); // the list arrives after the page
  expect(titles()).toEqual(["Standard quote", "Site quote", ...designNames("quote")]);
  const card = screen.getByRole("article", { name: "Standard quote" });
  expect(within(card).getByText("Default")).toBeVisible();
  expect(within(screen.getByRole("article", { name: "Site quote" })).queryByText("Default")).toBeNull();
  // Plain lines from the real canvas: the document type, the blocks it holds and the accent colour.
  expect(within(card).getByText("Quote template.")).toBeVisible();
  expect(within(card).getByText(/^Contains: Company header, Title, Party details/)).toBeVisible();
  expect(within(card).getByText("Accent colour #1E3A8A")).toBeVisible();
  const design = screen.getByRole("article", { name: "Proposal" });
  expect(within(design).getByText("Starter")).toBeVisible();
  expect(within(design).getByText("Document type: Quote")).toBeVisible();
  expect(within(design).getByText(/^Contains: Company header, Title/)).toBeVisible();
  // No picture of a page and none of the old wording: the cards carry text only.
  expect(document.querySelector(".tpl-card img, .tpl-card canvas, .tpl-card iframe")).toBeNull();
  expect(screen.queryByText(/preset|page layout|boxed|totals:|page:/i)).toBeNull();
  expect(screen.getByRole("heading", { name: "Starters", level: 2 })).toBeVisible();
  expect(screen.getByText(`3 of ${MAX_TEMPLATES} templates`)).toBeVisible();
});

test("lists the Classic quotation and Classic invoice as starters, and neither is the default", async () => {
  await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Standard quote");
  const quote = screen.getByRole("article", { name: "Classic quotation" });
  expect(within(quote).getByText("Starter")).toBeVisible();
  expect(within(quote).queryByText("Default")).toBeNull();
  expect(screen.getByRole("button", { name: "Use this starter: Classic quotation" })).toBeVisible();
});

test("the Invoices tab lists the Classic invoice as a starter", async () => {
  await setupTemplates(`${GALLERY}?kind=invoice`, { world: worldWith() });
  await screen.findByText("Standard invoice");
  const invoice = screen.getByRole("article", { name: "Classic invoice" });
  expect(within(invoice).getByText("Starter")).toBeVisible();
  expect(within(invoice).queryByText("Default")).toBeNull();
  expect(within(invoice).getByText(/^Contains: Company header, Title/)).toBeVisible();
});

test("the Quotes and Invoices tabs follow the kind in the URL", async () => {
  const { user } = await setupTemplates(`${GALLERY}?kind=invoice`, {
    world: worldWith(),
    modules: FULL_DOCUMENT_MODULES,
  });
  const tabs = await screen.findByRole("navigation", { name: "Document types" });
  expect(within(tabs).getByRole("link", { name: "Invoices" })).toHaveAttribute("aria-current", "page");
  expect(within(tabs).getByRole("link", { name: "Quotes" })).not.toHaveAttribute("aria-current");
  expect(titles()).toEqual(["Standard invoice", ...designNames("invoice")]);
  expect(screen.queryByRole("heading", { name: "Standard quote" })).toBeNull();
  // The tax invoice design carries bank details.
  expect(
    within(screen.getByRole("article", { name: "Tax invoice" })).getByText(/Bank details/),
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
  await user.click(screen.getByRole("button", { name: "Use as default: Site quote" }));
  await waitFor(() => expect(savedLibrary(world).defaultByKind.quote).toBe("q2"));
  const card = await screen.findByRole("article", { name: "Site quote" });
  expect(await within(card).findByText("Default")).toBeVisible();
  expect(
    within(screen.getByRole("article", { name: "Standard quote" })).queryByText("Default"),
  ).toBeNull();
  // The other keys of meta_json travel with the library.
  expect(world.meta.unknown).toEqual({ keep: 1 });
  // The default has no "Use as default" button, and can be released from its menu.
  expect(screen.queryByRole("button", { name: "Use as default: Site quote" })).toBeNull();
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
  // There is no size budget any more: the next copy is stored too, under the next free name.
  await user.click(screen.getByRole("button", { name: "Duplicate Standard quote" }));
  expect(await screen.findByRole("heading", { name: "Standard quote copy 2" })).toBeVisible();
  expect(savedLibrary(world).items).toHaveLength(5);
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
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText(/Documents already using it keep their design\./)).toBeVisible();
  expect(within(confirm).getByText(/default for new quotes/)).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Confirm archive" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Standard quote" })).toBeNull());
  const saved = savedLibrary(world);
  expect(saved.items.map((item) => item.id)).toEqual(["q2", "i1"]);
  expect(saved.defaultByKind.quote).toBeUndefined();
});

test("New template creates from a design or one of your own and saves its canvas", async () => {
  const { user, world } = await setupTemplates(GALLERY, { world: worldWith([standard, invoice]) });
  await screen.findByText("Standard quote");
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  expect(within(dialog).getByText(/This template is for quotes/)).toBeVisible();
  // Blank is the first choice; own templates of the same kind are offered next to the starters, the other kind's are not.
  const start = within(dialog).getByRole("combobox", { name: "Start from" });
  expect(start).toHaveValue("Blank");
  await user.click(start);
  const listbox = await screen.findByRole("listbox");
  const labels = within(listbox).getAllByRole("option").map((option) => option.textContent ?? "");
  expect(labels.some((label) => label.includes("Standard quote (your template)"))).toBe(true);
  expect(labels.some((label) => label.includes("Proposal (starter)"))).toBe(true);
  expect(labels.some((label) => label.includes("Standard invoice"))).toBe(false);
  expect(labels.some((label) => /preset|(design)/i.test(label))).toBe(false);
  await user.keyboard("{Escape}");
  await user.type(within(dialog).getByLabelText(/^Name/), "Retainer quote");
  await chooseOption(user, start, /Proposal/);
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  await waitFor(() => expect(savedLibrary(world).items.some((item) => item.name === "Retainer quote")).toBe(true));
  const created = savedLibrary(world).items.find((item) => item.name === "Retainer quote");
  expect(created).toMatchObject({ kind: "quote" });
  expect(created?.layoutSchemaV2).toEqual(
    savedLibrary(templateWorld(libraryWith([createTemplate("x", "quote", "proposal", { id: "x" })]))).items[0]!
      .layoutSchemaV2,
  );
  expect(world.meta.unknown).toEqual({ keep: 1 });
});

test("the name must be given and free; the template limit is shown in plain words", async () => {
  const eight = Array.from({ length: MAX_TEMPLATES }, (_, i) =>
    templateItem(`t${i}`, `Template ${i}`, i % 2 ? "invoice" : "quote"),
  );
  const { user, world } = await setupTemplates(GALLERY, { world: templateWorld(libraryWith(eight)) });
  await screen.findByText(`${MAX_TEMPLATES} of ${MAX_TEMPLATES} templates`);
  await user.click(screen.getByRole("button", { name: "Duplicate Template 0" }));
  expect(
    await screen.findByText(`You can keep up to ${MAX_TEMPLATES} templates. Delete one to add another.`),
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
    await within(dialog).findByText(`You can keep up to ${MAX_TEMPLATES} templates. Delete one to add another.`),
  ).toBeVisible();
  expect(world.puts).toHaveLength(0);
});

test("a server refusal for size reads as a plain size message", async () => {
  const world = worldWith();
  world.putStatus = 413;
  const { user } = await setupTemplates(GALLERY, { world });
  await screen.findByText("Standard quote");
  await user.click(screen.getByRole("button", { name: "Use as default: Site quote" }));
  expect(await screen.findByText(TOO_LARGE_MESSAGE)).toBeVisible();
  expect(
    within(screen.getByRole("article", { name: "Site quote" })).queryByText("Default"),
  ).toBeNull();
});

test("a large design shows no size warning: templates have their own storage", async () => {
  const schema = designSchema("quotation");
  schema.rows.push({
    id: "row_bulk",
    visible: true,
    columns: [
      {
        id: "col_bulk",
        widthPct: 100,
        block: { type: "rich_text_section", id: "rich_text_bulk", contentHtml: `<p>${"x".repeat(12500)}</p>` },
      },
    ],
  });
  const bulky = createTemplate("Bulky", "quote", "quotation", { id: "big", layoutSchemaV2: schema });
  await setupTemplates(GALLERY, { world: templateWorld(libraryWith([bulky])) });
  expect(await screen.findByText("Bulky")).toBeVisible();
  expect(screen.queryByText(/close to the size limit/)).toBeNull();
});

test("with no templates of its own the page explains, and a starter opens setup pre-filled to create in one click", async () => {
  const { user, world } = await setupTemplates(GALLERY);
  expect(await screen.findByText("No quote templates of your own yet")).toBeVisible();
  expect(screen.getByText(`0 of ${MAX_TEMPLATES} templates`)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Use this starter: Proposal" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  expect(within(dialog).getByLabelText(/^Name/)).toHaveValue("Proposal");
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  await waitFor(() => expect(savedLibrary(world).items).toHaveLength(1));
  expect(savedLibrary(world).items[0]).toMatchObject({ name: "Proposal", kind: "quote" });
  expect(savedLibrary(world).items[0]!.layoutSchemaV2.rows.length).toBeGreaterThan(3);
});

test("Start from blank opens the setup modal and configures letterhead safe margins when selected", async () => {
  const { user, world } = await setupTemplates(`${GALLERY}?kind=invoice`);
  await user.click((await screen.findAllByRole("button", { name: "Start from blank" }))[0]!);
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  expect(within(dialog).getByLabelText(/^Name/)).toHaveValue("Blank template");
  // Even without a letterhead file uploaded yet, user can choose letterhead background and get a non-blocking Settings link.
  const letterheadRadio = within(dialog).getByRole("radio", { name: /Use my letterhead background/i });
  await user.click(letterheadRadio);
  const uploadLink = within(dialog).getByRole("link", { name: /upload one in Settings/i });
  expect(uploadLink).toHaveAttribute("target", "_blank");
  expect(within(dialog).getByLabelText("Top safe margin (mm)")).toHaveValue(38);
  expect(within(dialog).getByLabelText("Bottom safe margin (mm)")).toHaveValue(22);
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  await waitFor(() => expect(savedLibrary(world).items).toHaveLength(1));
  const [blank] = savedLibrary(world).items;
  expect(blank).toMatchObject({ name: "Blank template", kind: "invoice" });
  expect(blank!.layoutSchemaV2.pageConfig).toMatchObject({
    isPreprintedLetterhead: true,
    headerOnLetterhead: "hide",
    marginsMm: { top: 38, bottom: 22 },
  });
  expect(blank!.layoutSchemaV2.rows.length).toBeLessThanOrEqual(3);
});

test("a viewer sees everything and can change nothing", async () => {
  await setupTemplates(GALLERY, { world: worldWith(), role: "viewer" });
  await screen.findByText("Standard quote");
  expect(
    screen.getByText("You can look at templates here. Only owners and admins can create or change them."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "New template" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Use as default/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Duplicate/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Use this starter/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start from blank" })).toBeNull();
  expect(screen.getByRole("link", { name: "View Standard quote" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates/q1",
  );
  expect(screen.getByRole("link", { name: "View Proposal" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates/proposal?kind=quote",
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

const brokenRow = (over: Record<string, unknown> = {}) => ({
  id: "bad1",
  kind: "quote",
  name: "Old quote",
  schema: {},
  legacy: null,
  pdf_layout: null,
  is_default: false,
  version: 3,
  updated_at: null,
  ...over,
});

test("a template the app cannot open is listed as needing repair, counts as a slot and can only be deleted", async () => {
  const world = worldWith();
  world.rows = [...world.rows, brokenRow()];
  const { user } = await setupTemplates(GALLERY, { world });
  const card = await screen.findByRole("article", { name: "Old quote" });
  expect(within(card).getByText("Needs repair")).toBeVisible();
  expect(within(card).getByText("This template can't be opened. You can archive it.")).toBeVisible();
  // No way to open, use or copy it.
  expect(within(card).queryByRole("link")).toBeNull();
  expect(within(card).queryByRole("button", { name: /Edit|Use|Duplicate|default/ })).toBeNull();
  // It holds one of the slots (2 quotes + 1 invoice + this one) and stays on its own tab.
  expect(screen.getByText(`4 of ${MAX_TEMPLATES} templates`)).toBeVisible();
  const tabs = screen.getByRole("navigation", { name: "Document types" });
  await user.click(within(tabs).getByRole("link", { name: "Invoices" }));
  expect(screen.queryByRole("article", { name: "Old quote" })).toBeNull();
  await user.click(within(tabs).getByRole("link", { name: "Quotes" }));

  const urls: string[] = [];
  server.use(
    http.post(`${base}/organizations/:id/document-templates/:tid/archive`, ({ request, params }) => {
      urls.push(request.url);
      world.rows = world.rows.filter((row) => row.id !== params.tid);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  await user.click(await screen.findByRole("button", { name: "Archive Old quote" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Confirm archive" }));
  await waitFor(() => expect(screen.queryByRole("article", { name: "Old quote" })).toBeNull());
  // The delete carries the version the screen holds, so a template changed meanwhile is refused.
  expect(urls).toHaveLength(1);
  expect(new URL(urls[0]!).searchParams.get("version")).toBe("3");
  expect(world.rows.map((row) => row.id)).not.toContain("bad1");
  expect(await screen.findByText(`3 of ${MAX_TEMPLATES} templates`)).toBeVisible();
});

test("a template that needs repair keeps its name, so a new template cannot take it", async () => {
  const world = worldWith();
  world.rows = [...world.rows, brokenRow()];
  const { user } = await setupTemplates(GALLERY, { world });
  await screen.findByRole("article", { name: "Old quote" });
  await user.click(screen.getByRole("button", { name: "New template" }));
  const dialog = await screen.findByRole("dialog", { name: "New template" });
  await user.type(within(dialog).getByLabelText(/^Name/), "old QUOTE");
  await user.click(within(dialog).getByRole("button", { name: "Create template" }));
  expect(await within(dialog).findByText("A template with this name already exists.")).toBeVisible();
  expect(world.puts).toHaveLength(0);
});

test("a viewer sees a template that needs repair without any action", async () => {
  const world = worldWith();
  world.rows = [...world.rows, brokenRow()];
  await setupTemplates(GALLERY, { world, role: "viewer" });
  const card = await screen.findByRole("article", { name: "Old quote" });
  expect(within(card).getByText("Needs repair")).toBeVisible();
  expect(within(card).queryByRole("button")).toBeNull();
});

test("a stale delete of a template that needs repair says someone else changed it", async () => {
  const world = worldWith();
  world.rows = [...world.rows, brokenRow()];
  const { user } = await setupTemplates(GALLERY, { world });
  await screen.findByRole("article", { name: "Old quote" });
  server.use(
    http.post(`${base}/organizations/:id/document-templates/:tid/archive`, () =>
      HttpResponse.json(
        { detail: "This template was changed elsewhere; reload it and try again" },
        { status: 409 },
      ),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Archive Old quote" }));
  const confirm = await screen.findByRole("alertdialog");
  await user.click(within(confirm).getByRole("button", { name: "Confirm archive" }));
  expect(await within(confirm).findByText("This template was changed by someone else.")).toBeVisible();
  expect(screen.getByRole("article", { name: "Old quote", hidden: true })).toBeInTheDocument();
});

test("every card button's accessible name starts with its visible text (WCAG 2.5.3)", async () => {
  await setupTemplates(GALLERY, { world: worldWith() });
  await screen.findByText("Site quote");
  for (const card of screen.getAllByRole("article")) {
    for (const button of within(card).queryAllByRole("button")) {
      const visible = (button.textContent ?? "").trim();
      const name = button.getAttribute("aria-label");
      if (!visible || !name) continue;
      expect(name.toLowerCase().startsWith(visible.toLowerCase()), `${name} / ${visible}`).toBe(true);
    }
    for (const link of within(card).queryAllByRole("link")) {
      const visible = (link.textContent ?? "").trim();
      const name = link.getAttribute("aria-label");
      if (!visible || !name) continue;
      expect(name.toLowerCase().startsWith(visible.toLowerCase()), `${name} / ${visible}`).toBe(true);
    }
  }
  expect(screen.getAllByRole("button", { name: /^Use this starter: / }).length).toBeGreaterThan(0);
  expect(screen.getAllByRole("button", { name: /^Use as default: / }).length).toBeGreaterThan(0);
});

test("template gallery hides construction, payment-app, and HR starters when required capabilities are off", async () => {
  const plainWorld = templateWorld(libraryWith([standard, invoice]));
  await setupTemplates(`${GALLERY}?kind=invoice`, {
    world: plainWorld,
    modules: ["clients", "invoices", "quotes"],
  });
  await screen.findByRole("article", { name: "Standard invoice" });
  expect(screen.getByRole("article", { name: "Tax invoice" })).toBeVisible();
  expect(screen.queryByRole("article", { name: "Commercial invoice" })).toBeNull();
  expect(screen.queryByRole("article", { name: "Interim payment application" })).toBeNull();
  expect(screen.queryByRole("article", { name: "Delivery note" })).toBeNull();
});
