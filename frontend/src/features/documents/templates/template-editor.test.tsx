/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { server } from "../../../test/identity-fixtures";
import {
  libraryWith,
  setViewport,
  setupTemplates,
  stubObjectUrls,
  templateItem,
  templateWorld,
} from "../../../test/template-fixtures";
import { chooseOption } from "../../../test/select";
import { renderDocumentPdf } from "../../../api/render-document-pdf";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import {
  readLibrary,
  TEMPLATE_TEXT_LIMITS,
  TOO_LARGE_MESSAGE,
  type TemplateItem,
} from "./template-model";

vi.mock("../../../api/render-document-pdf", () => ({ renderDocumentPdf: vi.fn() }));
vi.mock("../../../api/branding-assets", () => ({
  readBrandingAsset: vi.fn(async () => {
    throw new Error("no asset");
  }),
}));

const drawn = vi.mocked(renderDocumentPdf);
const pdf = () => new Blob(["%PDF-1.7"], { type: "application/pdf" });

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  stubObjectUrls();
  drawn.mockReset();
  drawn.mockImplementation(async () => pdf());
  setViewport(1200);
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  setViewport(0);
});
afterAll(() => server.close());

const EDITOR = "/org/21/documents/templates";
const PREVIEW_TITLE = "Template preview (sample data)";
const standard = templateItem("q1", "Standard quote", "quote", "classic_corporate");
const site = templateItem("q2", "Site quote", "quote", "construction_subcontractor");
const bill = templateItem("i1", "Standard invoice", "invoice", "classic_corporate");
const items = [standard, site, bill];

const worldWith = (list: TemplateItem[] = items) => templateWorld(libraryWith(list));
const saved = (world: ReturnType<typeof templateWorld>) => readLibrary(world.meta);
const lastSpec = (): PdfDocumentSpec => drawn.mock.calls.at(-1)![0];
const texts = (spec: PdfDocumentSpec) =>
  spec.blocks.flatMap((block: PdfBlock) =>
    block.type === "text" ? [block.text] : block.type === "money" ? [block.label] : [],
  );

/** The page is up. The PDF is drawn only on demand (PDF Preview), so nothing has been drawn yet. */
async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
}
/** Opens a settings tab (Brand, Page, Content, Table or Layout). */
async function open(user: UserEvent, title: string) {
  const tab = screen.getByRole("button", { name: title });
  if (tab.getAttribute("aria-pressed") !== "true") await user.click(tab);
}
/** Opens the PDF Preview dialog, which draws the sample, and waits for a spec that satisfies `check`. */
async function pdfPreview(user: UserEvent, check?: (spec: PdfDocumentSpec) => void) {
  await user.click(screen.getByRole("button", { name: "PDF Preview" }));
  const dialog = await screen.findByRole("dialog", { name: "Template preview" });
  await waitFor(() => expect(drawn).toHaveBeenCalled());
  if (check) await waitFor(() => check(lastSpec()));
  return dialog;
}
async function closePdfPreview(user: UserEvent) {
  const dialog = screen.getByRole("dialog", { name: "Template preview" });
  await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Template preview" })).toBeNull(),
  );
}
/** Draws the sample with the current settings, checks it, and closes the dialog so the settings are reachable again. */
async function preview(user: UserEvent, check: (spec: PdfDocumentSpec) => void) {
  await pdfPreview(user, check);
  await closePdfPreview(user);
}

test("the editor shows the template, its kind, the live preview and the sample-data caption", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(screen.getByRole("heading", { name: "Edit template", level: 1 })).toBeVisible();
  const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
  expect(within(crumbs).getByRole("link", { name: "Document templates" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates",
  );
  expect(within(crumbs).getByText("Standard quote")).toHaveAttribute("aria-current", "page");
  expect(screen.getByLabelText("Template name")).toHaveValue("Standard quote");
  // The kind is fixed: a badge, never a switch.
  expect(screen.getByText("Quote template")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^(Quote|Invoice)$/ })).toBeNull();
  expect(
    screen.getByText("The canvas is an approximation. PDF Preview shows the exact output."),
  ).toBeVisible();
  expect(screen.getByText("All changes saved")).toBeVisible();
  // Nothing is drawn until the exact preview is asked for.
  expect(drawn).not.toHaveBeenCalled();
  const dialog = await pdfPreview(user);
  const frame = await within(dialog).findByTitle(PREVIEW_TITLE);
  expect(frame).toHaveAttribute("src", expect.stringMatching(/^blob:preview-/));
  expect(
    within(dialog).getByText("Preview uses sample data. Your company details are real."),
  ).toBeVisible();
  // The sample, drawn as a quote, labelled as sample data, with the organization's own name.
  const spec = lastSpec();
  expect(spec.branding.name).toBe("Alpha Trading");
  expect(spec.title).toBe("QUOTATION");
  expect(texts(spec)).toContain("To, Sample Client");
});

test("every group of settings changes what the preview draws", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();

  // Brand
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#112233");
  await preview(user, (spec) => expect(spec.branding.color).toBe("#112233"));

  // Table
  await open(user, "Table");
  await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "Charcoal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Grid" }), "Minimal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Row spacing" }), "Relaxed");
  await preview(user, (spec) =>
    expect(spec.tableStyle).toEqual({ header: "charcoal", grid: "minimal", density: "relaxed" }),
  );
  await user.click(screen.getByRole("checkbox", { name: "Show column headings" }));
  await preview(user, (spec) => {
    const table = spec.blocks.find((block) => block.type === "table");
    expect(table?.type === "table" && table.table.hideHeaders).toBe(true);
  });

  // Content: title and labels
  await open(user, "Content");
  const title = screen.getByRole("textbox", { name: "Document title" });
  await user.clear(title);
  await user.type(title, "PROPOSAL");
  await user.clear(screen.getByRole("textbox", { name: "Reference label" }));
  await user.type(screen.getByRole("textbox", { name: "Reference label" }), "No.");
  await user.clear(screen.getByRole("textbox", { name: "Bill to label" }));
  await user.type(screen.getByRole("textbox", { name: "Bill to label" }), "For:");
  await preview(user, (spec) => {
    expect(spec.title).toBe("PROPOSAL");
    expect(spec.reference).toBe("No. SAMPLE-001");
    expect(texts(spec)).toContain("For: Sample Client");
  });

  // Content: client details
  await user.click(screen.getByRole("checkbox", { name: "Show client email" }));
  await preview(user, (spec) => expect(texts(spec)).not.toContain("sample.client@example.com"));

  // Table: a quote shows no subtotal until the template asks for it (it does, by default); turning each line off removes it.
  await open(user, "Table");
  expect(texts(lastSpec())).toEqual(expect.arrayContaining(["Subtotal"]));
  await user.click(screen.getByRole("checkbox", { name: "Subtotal line" }));
  await user.click(screen.getByRole("checkbox", { name: "Tax line" }));
  await user.click(screen.getByRole("checkbox", { name: "Retention line" }));
  await preview(user, (spec) => {
    const lines = texts(spec).join("|");
    expect(lines).not.toMatch(/Subtotal|Tax \(|Retention/);
    expect(lines).toContain("Total");
  });

  // Footer: the notes heading lives in Content, the stamp box in Table
  await open(user, "Content");
  await user.clear(screen.getByRole("textbox", { name: "Notes heading" }));
  await user.type(screen.getByRole("textbox", { name: "Notes heading" }), "Remarks");
  await open(user, "Table");
  await user.click(screen.getByRole("checkbox", { name: "Stamp box" }));
  await user.clear(screen.getByRole("textbox", { name: "Stamp box label" }));
  await user.type(screen.getByRole("textbox", { name: "Stamp box label" }), "Seal here");
  await preview(user, (spec) => {
    const lines = texts(spec);
    expect(lines).toContain("Remarks");
    expect(lines.some((line) => line.includes("[ Seal here ]"))).toBe(true);
  });

  // Page layout, then section order in Layout
  await open(user, "Page");
  const standardPage = lastSpec().page;
  await chooseOption(user, screen.getByRole("combobox", { name: "PDF page layout" }), "Compact");
  let compactMargin: PdfDocumentSpec["page"] | undefined;
  await preview(user, (spec) => {
    expect(spec.page).not.toEqual(standardPage);
    compactMargin = spec.page;
  });
  await open(user, "Layout");
  await user.click(screen.getByRole("button", { name: "Move Totals up" }));
  await user.click(screen.getByRole("button", { name: "Hide Notes" }));
  await preview(user, (spec) => {
    const lines = texts(spec);
    expect(lines).not.toContain("Remarks");
    expect(spec.page).toEqual(compactMargin);
  });
});

test("a section moved with the keyboard changes the order of the printed page", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await open(user, "Layout");
  const down = screen.getByRole("button", { name: "Move Reference and dates down" });
  down.focus();
  await user.keyboard("{Enter}");
  await preview(user, (spec) => {
    const lines = texts(spec);
    expect(lines).toContain("Total");
    expect(lines.findIndex((l) => l.startsWith("To,"))).toBeLessThan(
      lines.findIndex((l) => l.startsWith("Date:")),
    );
  });
});

test("a change makes the page dirty; Discard asks first and restores the saved design", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#112233");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Discard" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Discard changes?")).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard changes" }),
  );
  expect(await screen.findByText("All changes saved")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Accent colour hex code" })).toHaveValue("#1E3A8A");
  await preview(user, (spec) => expect(spec.branding.color).toBe("#1e3a8a"));
});

test("Save writes the design as differences from its starter and reports it", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#112233");
  await open(user, "Table");
  await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "Light");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Template saved.")).toBeVisible();
  expect(world.puts).toHaveLength(1);
  const item = saved(world).items.find((candidate) => candidate.id === "q1")!;
  expect(item.overrides).toEqual({ accentColor: "#112233", tableHeaderStyle: "subtle" });
  expect(world.meta.unknown).toEqual({ keep: 1 });
  await waitFor(() => expect(screen.getByText("All changes saved")).toBeVisible());
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("a save the server refuses for size shows the plain message and keeps the work", async () => {
  const world = worldWith();
  world.putStatus = 422;
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world });
  await ready();
  await user.clear(screen.getByRole("textbox", { name: "Accent colour hex code" }));
  await user.type(screen.getByRole("textbox", { name: "Accent colour hex code" }), "#112233");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(TOO_LARGE_MESSAGE)).toBeVisible();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
});

test("a template too large for the budget is refused before it is sent", async () => {
  const bulky = templateItem("q1", "Standard quote", "quote", "classic_corporate", {
    note: "x".repeat(14300),
  } as TemplateItem["overrides"]);
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith([bulky]) });
  await ready();
  await open(user, "Content");
  await user.type(screen.getByRole("textbox", { name: "Document title" }), "A longer heading");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(TOO_LARGE_MESSAGE)).toBeVisible();
  expect(world.puts).toHaveLength(0);
});

test("Save as new copies what is on screen under '<name> copy', opens it, and leaves the original as saved", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#445566");
  await user.click(screen.getByRole("button", { name: "Save as new" }));
  // The unsaved-changes guard does not stand in the way of opening the new template.
  await waitFor(() => expect(screen.getByLabelText("Template name")).toHaveValue("Standard quote copy"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const library = saved(world);
  expect(library.items.find((item) => item.id === "q1")?.overrides).toEqual({});
  const copy = library.items.find((item) => item.name === "Standard quote copy")!;
  expect(copy.overrides).toEqual({ accentColor: "#445566" });
  expect(copy.kind).toBe("quote");
  expect(screen.getByRole("textbox", { name: "Accent colour hex code" })).toHaveValue("#445566");
  expect(screen.getByText("All changes saved")).toBeVisible();
});

test("renaming checks the name: blank, taken (any case) and too long are refused", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const name = screen.getByLabelText("Template name");
  expect(name).toHaveAttribute("maxlength", String(TEMPLATE_TEXT_LIMITS.name));
  await user.clear(name);
  expect(await screen.findByText("Give the template a name.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  await user.type(name, "SITE QUOTE");
  expect(await screen.findByText("A template with this name already exists.")).toBeVisible();
  expect(name).toBeInvalid();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.change(name, { target: { value: "x".repeat(TEMPLATE_TEXT_LIMITS.name + 1) } });
  expect(await screen.findByText(`Use ${TEMPLATE_TEXT_LIMITS.name} characters or fewer.`)).toBeVisible();
  // The same name is free for the other kind.
  await user.clear(name);
  await user.type(name, "Standard invoice");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Template saved.")).toBeVisible();
  expect(saved(world).items.find((item) => item.id === "q1")?.name).toBe("Standard invoice");
  await waitFor(() => expect(screen.getByText("All changes saved")).toBeVisible());
});

test("the default switch saves immediately and can be turned off", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q2`, { world: worldWith() });
  await ready();
  const box = screen.getByRole("checkbox", { name: "Use as default for quotes" });
  expect(box).not.toBeChecked();
  await user.click(box);
  await waitFor(() => expect(saved(world).defaultByKind.quote).toBe("q2"));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Use as default for quotes" })).toBeChecked());
  await user.click(screen.getByRole("checkbox", { name: "Use as default for quotes" }));
  await waitFor(() => expect(saved(world).defaultByKind.quote).toBeUndefined());
});

test("an invoice template says invoices and shows the bank details switch; a quote template does not", async () => {
  const { user } = await setupTemplates(`${EDITOR}/i1`, { world: worldWith() });
  await ready();
  expect(screen.getByText("Invoice template")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Use as default for invoices" })).toBeVisible();
  await open(user, "Table");
  expect(screen.getByRole("checkbox", { name: "Show bank details" })).toBeChecked();
  await preview(user, (spec) => expect(spec.title).toBe("TAX INVOICE"));
  cleanup();
  server.resetHandlers();
  const quote = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await open(quote.user, "Table");
  expect(screen.queryByRole("checkbox", { name: "Show bank details" })).toBeNull();
});

test("the logo switch is disabled with a hint until the organization has a logo", async () => {
  await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const box = screen.getByRole("checkbox", { name: "Show logo" });
  expect(box).toBeDisabled();
  expect(box).toHaveAccessibleDescription("Upload a logo in Settings > Branding");
  cleanup();
  server.resetHandlers();
  const world = worldWith();
  world.extra = { logo_url: "logos/alpha.png" };
  await setupTemplates(`${EDITOR}/q1`, { world });
  await ready();
  expect(screen.getByRole("checkbox", { name: "Show logo" })).toBeEnabled();
});

test("a starter opens read-only; Customise this starter makes a template of your own", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/modern_agency?kind=invoice`, {
    world: worldWith(),
  });
  await screen.findByRole("heading", { name: "View template" });
  expect(screen.getByText("Starter")).toBeVisible();
  expect(screen.getByText("Invoice template")).toBeVisible();
  expect(screen.getByLabelText("Template name")).toBeDisabled();
  expect(screen.getByLabelText("Template name")).toHaveValue("Modern Agency");
  expect(screen.getByRole("textbox", { name: "Accent colour hex code" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /Use as default/ })).toBeNull();
  await preview(user, (spec) => {
    expect(spec.title).toBe("TAX INVOICE");
    expect(spec.tableStyle).toMatchObject({ header: "subtle", grid: "horizontal", density: "relaxed" });
  });
  await user.click(screen.getByRole("button", { name: "Customise this starter" }));
  await waitFor(() => expect(screen.getByLabelText("Template name")).toHaveValue("Modern Agency (custom)"));
  expect(screen.getByRole("heading", { name: "Edit template" })).toBeVisible();
  expect(screen.getByText("Invoice template")).toBeVisible();
  expect(saved(world).items.find((item) => item.name === "Modern Agency (custom)")).toMatchObject({
    kind: "invoice",
    basePreset: "modern_agency",
  });
});

test("a viewer sees the template with every control disabled and no way to save", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith(), role: "viewer" });
  await screen.findByRole("heading", { name: "View template" });
  expect(
    screen.getByText("You can look at this template. Only owners and admins can change it."),
  ).toBeVisible();
  expect(screen.getByLabelText("Template name")).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Accent colour hex code" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Customise this starter" })).toBeNull();
  // A viewer can still look at the exact preview.
  await pdfPreview(user);
});

test("an unknown or deleted template reads as not found", async () => {
  await setupTemplates(`${EDITOR}/gone`, { world: worldWith() });
  expect(await screen.findByText("Template not found")).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to document templates" })).toHaveAttribute(
    "href",
    "/org/21/documents/templates",
  );
  expect(drawn).not.toHaveBeenCalled();
});

test("a preview that cannot be drawn shows the reason and a retry; the form stays usable", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  // A first good draw, so there is a frame to keep.
  await preview(user, () => undefined);
  const { DocumentEngineError } = await import("../../../document-engine/types");
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#778899");
  drawn.mockRejectedValueOnce(new DocumentEngineError("invalid-layout", "A table word cannot fit"));
  const dialog = await pdfPreview(user);
  const alert = await within(dialog).findByText("A table word cannot fit");
  expect(alert).toBeVisible();
  expect(within(dialog).getByTitle(PREVIEW_TITLE)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(within(dialog).queryByText("A table word cannot fit")).toBeNull());
  expect(lastSpec().branding.color).toBe("#778899");
  await closePdfPreview(user);
  expect(hex).toBeEnabled();
});

test("leaving with unsaved changes asks first; staying keeps the work", async () => {
  const { user, router } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await user.clear(screen.getByRole("textbox", { name: "Accent colour hex code" }));
  await user.type(screen.getByRole("textbox", { name: "Accent colour hex code" }), "#112233");
  await user.click(screen.getByRole("link", { name: "Document templates" }));
  const guard = await screen.findByRole("alertdialog");
  expect(within(guard).getByText("Leave without saving?")).toBeVisible();
  await user.click(within(guard).getByRole("button", { name: "Cancel" }));
  expect(router.state.location.pathname).toBe("/org/21/documents/templates/q1");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Document templates" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave page" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/org/21/documents/templates"));
  expect(await screen.findByRole("heading", { name: "Document templates", level: 1 })).toBeVisible();
});

test("on a small screen the editor switches between Settings and Canvas", async () => {
  setViewport(500);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  const group = screen.getByRole("group", { name: "Editor view" });
  const settings = within(group).getByRole("button", { name: "Settings" });
  const canvas = within(group).getByRole("button", { name: "Canvas" });
  const studio = document.querySelector(".tpl-studio-wrap")!;
  expect(settings).toHaveAttribute("aria-pressed", "true");
  expect(studio).toHaveAttribute("data-pane", "settings");
  expect(
    within(screen.getByRole("group", { name: "Template settings" })).getByRole("button", {
      name: "Brand",
    }),
  ).toHaveAttribute("aria-pressed", "true");
  // The exact PDF is not drawn until it is asked for.
  expect(drawn).not.toHaveBeenCalled();
  await user.click(canvas);
  expect(canvas).toHaveAttribute("aria-pressed", "true");
  expect(studio).toHaveAttribute("data-pane", "preview");
  expect(screen.getByRole("button", { name: "PDF Preview" })).toBeVisible();
  await user.click(settings);
  expect(studio).toHaveAttribute("data-pane", "settings");
  // The unsaved bar stays reachable on every pane.
  expect(screen.getByText("All changes saved")).toBeVisible();
});

test("on a tablet the PDF Preview button opens the exact preview in a dialog", async () => {
  setViewport(900);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  expect(screen.getByRole("group", { name: "Editor view" })).toBeVisible();
  expect(drawn).not.toHaveBeenCalled();
  const dialog = await pdfPreview(user);
  expect(await within(dialog).findByTitle(PREVIEW_TITLE)).toBeVisible();
  expect(within(dialog).getByText("Preview uses sample data. Your company details are real.")).toBeVisible();
});

test("on a wide screen settings and canvas sit side by side with no pane switch, and PDF Preview is one click away", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(screen.queryByRole("group", { name: "Editor view" })).toBeNull();
  const studio = document.querySelector(".tpl-studio-wrap");
  expect(studio).not.toBeNull();
  expect(studio).not.toHaveAttribute("data-pane");
  expect(screen.getByRole("group", { name: "Template settings" })).toBeVisible();
  expect(screen.getByRole("button", { name: "PDF Preview" })).toBeVisible();
  expect(drawn).not.toHaveBeenCalled();
  await pdfPreview(user);
});
