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

async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
  await waitFor(() => expect(drawn).toHaveBeenCalled());
}
async function open(user: UserEvent, title: string) {
  const toggle = screen.getByRole("button", { name: title });
  if (toggle.getAttribute("aria-expanded") === "false") await user.click(toggle);
}
/** Waits for the (debounced) preview to draw a spec that satisfies `check`. */
const preview = (check: (spec: PdfDocumentSpec) => void) =>
  waitFor(() => check(lastSpec()));

test("the editor shows the template, its kind, the live preview and the sample-data caption", async () => {
  await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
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
  const frame = await screen.findByTitle("Template preview (sample data)");
  expect(frame).toHaveAttribute("src", expect.stringMatching(/^blob:preview-/));
  expect(screen.getByText("Preview uses sample data. Your company details are real.")).toBeVisible();
  expect(screen.getByText("All changes saved")).toBeVisible();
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
  await preview((spec) => expect(spec.branding.color).toBe("#112233"));

  // Table
  await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "Charcoal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Grid" }), "Minimal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Row spacing" }), "Relaxed");
  await preview((spec) =>
    expect(spec.tableStyle).toEqual({ header: "charcoal", grid: "minimal", density: "relaxed" }),
  );
  await user.click(screen.getByRole("checkbox", { name: "Show column headings" }));
  await preview((spec) => {
    const table = spec.blocks.find((block) => block.type === "table");
    expect(table?.type === "table" && table.table.hideHeaders).toBe(true);
  });

  // Header
  await open(user, "Header");
  const title = screen.getByRole("textbox", { name: "Document title" });
  await user.clear(title);
  await user.type(title, "PROPOSAL");
  await user.clear(screen.getByRole("textbox", { name: "Reference label" }));
  await user.type(screen.getByRole("textbox", { name: "Reference label" }), "No.");
  await user.clear(screen.getByRole("textbox", { name: "Bill to label" }));
  await user.type(screen.getByRole("textbox", { name: "Bill to label" }), "For:");
  await preview((spec) => {
    expect(spec.title).toBe("PROPOSAL");
    expect(spec.reference).toBe("No. SAMPLE-001");
    expect(texts(spec)).toContain("For: Sample Client");
  });

  // Client details
  await open(user, "Client details");
  await user.click(screen.getByRole("checkbox", { name: "Show client email" }));
  await preview((spec) => expect(texts(spec)).not.toContain("sample.client@example.com"));

  // Totals: a quote shows no subtotal until the template asks for it (it does, by default); turning each line off removes it.
  await open(user, "Totals");
  expect(texts(lastSpec())).toEqual(expect.arrayContaining(["Subtotal"]));
  await user.click(screen.getByRole("checkbox", { name: "Subtotal line" }));
  await user.click(screen.getByRole("checkbox", { name: "Tax line" }));
  await user.click(screen.getByRole("checkbox", { name: "Retention line" }));
  await preview((spec) => {
    const lines = texts(spec).join("|");
    expect(lines).not.toMatch(/Subtotal|Tax \(|Retention/);
    expect(lines).toContain("Total");
  });

  // Footer
  await open(user, "Footer");
  await user.clear(screen.getByRole("textbox", { name: "Notes heading" }));
  await user.type(screen.getByRole("textbox", { name: "Notes heading" }), "Remarks");
  await user.click(screen.getByRole("checkbox", { name: "Stamp box" }));
  await user.clear(screen.getByRole("textbox", { name: "Stamp box label" }));
  await user.type(screen.getByRole("textbox", { name: "Stamp box label" }), "Seal here");
  await preview((spec) => {
    const lines = texts(spec);
    expect(lines).toContain("Remarks");
    expect(lines.some((line) => line.includes("[ Seal here ]"))).toBe(true);
  });

  // Page: layout and order
  await open(user, "Page");
  const standardPage = lastSpec().page;
  await chooseOption(user, screen.getByRole("combobox", { name: "Paper and margins" }), "Compact");
  const compactMargin = await waitFor(() => {
    const page = lastSpec().page;
    expect(page).not.toEqual(standardPage);
    return page;
  });
  await user.click(screen.getByRole("button", { name: "Move Totals up" }));
  await user.click(screen.getByRole("button", { name: "Hide Notes" }));
  await preview((spec) => {
    const lines = texts(spec);
    expect(lines).not.toContain("Remarks");
    expect(spec.page).toEqual(compactMargin);
  });
});

test("a section moved with the keyboard changes the order of the printed page", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await open(user, "Page");
  await preview((spec) => expect(texts(spec)).toContain("Total"));
  const up = screen.getByRole("button", { name: "Move Reference and dates down" });
  up.focus();
  await user.keyboard("{Enter}");
  await preview((spec) => {
    const lines = texts(spec);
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
  await preview((spec) => expect(spec.branding.color).toBe("#1e3a8a"));
});

test("Save writes the design as differences from its starter and reports it", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#112233");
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
  await open(user, "Header");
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
  await open(user, "Footer");
  expect(screen.getByRole("checkbox", { name: "Show bank details" })).toBeChecked();
  expect(lastSpec().title).toBe("TAX INVOICE");
  cleanup();
  server.resetHandlers();
  await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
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
  await waitFor(() => expect(drawn).toHaveBeenCalled());
  expect(lastSpec().title).toBe("TAX INVOICE");
  expect(lastSpec().tableStyle).toMatchObject({ header: "subtle", grid: "horizontal", density: "relaxed" });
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
  await setupTemplates(`${EDITOR}/q1`, { world: worldWith(), role: "viewer" });
  await screen.findByRole("heading", { name: "View template" });
  expect(
    screen.getByText("You can look at this template. Only owners and admins can change it."),
  ).toBeVisible();
  expect(screen.getByLabelText("Template name")).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Accent colour hex code" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Customise this starter" })).toBeNull();
  await waitFor(() => expect(drawn).toHaveBeenCalled());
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
  const { DocumentEngineError } = await import("../../../document-engine/types");
  drawn.mockRejectedValueOnce(new DocumentEngineError("invalid-layout", "A table word cannot fit"));
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#778899");
  const alert = await screen.findByText("A table word cannot fit");
  expect(alert).toBeVisible();
  expect(screen.getByTitle("Template preview (sample data)")).toBeVisible();
  expect(hex).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText("A table word cannot fit")).toBeNull());
  expect(lastSpec().branding.color).toBe("#778899");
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

test("on a small screen the editor switches between Settings and Preview", async () => {
  setViewport(500);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  const group = screen.getByRole("group", { name: "Editor view" });
  const settings = within(group).getByRole("button", { name: "Settings" });
  const previewButton = within(group).getByRole("button", { name: "Preview" });
  expect(settings).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("heading", { name: "Brand" })).toBeVisible();
  // Nothing is drawn while the preview is out of sight.
  expect(screen.queryByTitle("Template preview (sample data)")).toBeNull();
  expect(drawn).not.toHaveBeenCalled();
  await user.click(previewButton);
  expect(previewButton).toHaveAttribute("aria-pressed", "true");
  expect(await screen.findByTitle("Template preview (sample data)")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Brand" })).toBeNull();
  await user.click(settings);
  expect(screen.getByRole("heading", { name: "Brand" })).toBeVisible();
  // The unsaved bar stays reachable on every pane.
  expect(screen.getByText("All changes saved")).toBeVisible();
});

test("on a tablet the preview opens in a dialog from the Preview button", async () => {
  setViewport(900);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  expect(screen.queryByRole("group", { name: "Editor view" })).toBeNull();
  expect(screen.queryByTitle("Template preview (sample data)")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Preview" }));
  const dialog = await screen.findByRole("dialog", { name: "Template preview" });
  expect(await within(dialog).findByTitle("Template preview (sample data)")).toBeVisible();
  expect(within(dialog).getByText("Preview uses sample data. Your company details are real.")).toBeVisible();
});

test("on a wide screen the preview sits beside the settings and no Preview button is offered", async () => {
  await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Editor view" })).toBeNull();
  expect(document.querySelector(".tpl-editor-grid[data-wide]")).not.toBeNull();
});
