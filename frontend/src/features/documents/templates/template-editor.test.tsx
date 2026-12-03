/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
import type { PdfDocumentSpec } from "../../../document-engine/types";
import {
  DESIGNS,
  TEMPLATE_TEXT_LIMITS,
  TOO_LARGE_MESSAGE,
  type TemplateItem,
} from "./template-model";

vi.mock("../../../api/render-document-pdf", () => ({
  renderDocumentPdf: vi.fn(),
}));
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
const standard = templateItem(
  "q1",
  "Standard quote",
  "quote",
  "classic_corporate",
);
const site = templateItem(
  "q2",
  "Site quote",
  "quote",
  "construction_subcontractor",
);
const bill = templateItem(
  "i1",
  "Standard invoice",
  "invoice",
  "classic_corporate",
);
const items = [standard, site, bill];

const worldWith = (list: TemplateItem[] = items) =>
  templateWorld(libraryWith(list));
const saved = (world: ReturnType<typeof templateWorld>) => world.library();
const lastSpec = (): PdfDocumentSpec => drawn.mock.calls.at(-1)![0];

/** The page is up. The PDF is drawn only on demand (PDF Preview), so nothing has been drawn yet. */
async function ready() {
  await screen.findByRole("heading", { name: /^(Edit|View) template$/ });
}
/** Opens a tab of the left pane: Add or Outline. */
async function openTab(user: UserEvent, name: "Add" | "Outline") {
  await user.click(screen.getByRole("tab", { name }));
}
/** Ensures the right-hand inspector shows Document & Letterhead settings. */
async function openDocumentPanel(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "View" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Page & Letterhead settings" }),
  );
}
async function setAccent(user: UserEvent, hexCode: string) {
  await openDocumentPanel(user);
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, hexCode);
}
/** The tags of the rows on the sheet, top to bottom ("Row 1: Company header", ...). */
const rowTags = () =>
  screen
    .getAllByRole("button", { name: /^Row \d+:/ })
    .map((tag) => tag.textContent ?? "");
/** Opens the PDF Preview dialog via View, which draws the sample, and waits for a spec that satisfies `check`. */
async function pdfPreview(
  user: UserEvent,
  check?: (spec: PdfDocumentSpec) => void,
) {
  await user.click(screen.getByRole("button", { name: "View" }));
  await user.click(
    screen.getByRole("menuitem", { name: "Open PDF Preview dialog" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Template preview",
  });
  await waitFor(() => expect(drawn).toHaveBeenCalled());
  if (check) await waitFor(() => check(lastSpec()));
  return dialog;
}
async function closePdfPreview(user: UserEvent) {
  const dialog = screen.getByRole("dialog", { name: "Template preview" });
  await user.click(
    within(dialog).getByRole("button", { name: "Close dialog" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Template preview" }),
    ).toBeNull(),
  );
}

test("the studio shows the template, its kind, three panes and no legacy settings", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(
    screen.getByRole("heading", { name: "Edit template", level: 1 }),
  ).toBeVisible();
  const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
  expect(
    within(crumbs).getByRole("link", { name: "Document templates" }),
  ).toHaveAttribute("href", "/org/21/documents/templates");
  expect(within(crumbs).getByText("Standard quote")).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByLabelText("Template name")).toHaveValue("Standard quote");
  // The kind is fixed: a badge, never a switch.
  expect(screen.getByText("Quote template")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /^(Quote|Invoice)$/ }),
  ).toBeNull();
  expect(screen.getByText("All changes saved")).toBeVisible();

  // Left: Add, Outline. Centre: the sheet. Right: the inspector (Document & Letterhead by default).
  const tabs = screen.getByRole("tablist", { name: "Studio tools" });
  expect(
    within(tabs)
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual(["Add", "Outline"]);
  expect(
    screen.getByRole("tab", { name: "Add", selected: true }),
  ).toBeVisible();
  expect(screen.getByTestId("page-sheet")).toBeVisible();
  expect(screen.getByRole("region", { name: "Inspector" })).toBeVisible();
  expect(screen.getByTestId("inspector-document")).toBeVisible();

  // None of the old controls exist any more.
  for (const legacy of ["Brand", "Page", "Content", "Table", "Layout", "Block"])
    expect(screen.queryByRole("button", { name: legacy })).toBeNull();
  expect(screen.queryByRole("button", { name: /Apply .* Preset/ })).toBeNull();
  expect(
    screen.queryByText(/Row order and visibility print in the PDF/),
  ).toBeNull();
  await openTab(user, "Outline");
  expect(screen.queryByText(/Move Totals up/)).toBeNull();

  // Nothing is drawn until the exact preview is asked for.
  expect(drawn).not.toHaveBeenCalled();
  const dialog = await pdfPreview(user);
  const frame = await within(dialog).findByTitle(PREVIEW_TITLE);
  expect(frame).toHaveAttribute("src", expect.stringMatching(/^blob:preview-/));
  expect(
    within(dialog).getByText(
      "Preview uses sample data. Your company details are real.",
    ),
  ).toBeVisible();
  expect(lastSpec().branding.name).toBe("Alpha Trading");
});

test("a document setting changes the sheet and what the preview draws", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await setAccent(user, "#112233");
  expect(
    screen
      .getByTestId("page-sheet")
      .style.getPropertyValue("--doc-accent-color"),
  ).toBe("#112233");
  await pdfPreview(user, (spec) =>
    expect(spec.branding.color?.toLowerCase()).toBe("#112233"),
  );
});

test("page size and orientation resize the drawn sheet", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const sheet = screen.getByTestId("page-sheet");
  expect(sheet).toHaveAttribute("data-page-size", "A4");
  expect(sheet.style.width).toBe("210mm");
  await openDocumentPanel(user);
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Page size" }),
    /Letter/,
  );
  await chooseOption(
    user,
    screen.getByRole("combobox", { name: "Orientation" }),
    "Landscape",
  );
  const resized = screen.getByTestId("page-sheet");
  expect(resized).toHaveAttribute("data-page-size", "LETTER");
  expect(resized).toHaveAttribute("data-orientation", "landscape");
  expect(resized.style.width).toBe("279.4mm");
  expect(resized.style.minHeight).toBe("215.9mm");
  const top = screen.getByRole("textbox", { name: "Top margin (mm)" });
  await user.clear(top);
  await user.type(top, "30");
  expect(screen.getByTestId("page-sheet").style.paddingTop).toBe("30mm");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
});

test("a change makes the page dirty; Discard asks first and restores the saved design", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  await setAccent(user, "#112233");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Discard" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Discard changes?")).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Discard" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Discard changes",
    }),
  );
  expect(await screen.findByText("All changes saved")).toBeVisible();
  expect(
    screen.getByRole("textbox", { name: "Accent colour hex code" }),
  ).not.toHaveValue("#112233");
});

test("Save writes the canvas design and reports it", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, {
    world: worldWith(),
  });
  await ready();
  await setAccent(user, "#112233");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Template saved.")).toBeVisible();
  expect(world.puts).toHaveLength(1);
  const item = saved(world).items.find((candidate) => candidate.id === "q1")!;
  expect(item.layoutSchemaV2.brandConfig.accentColor.toLowerCase()).toBe(
    "#112233",
  );
  expect(world.meta.unknown).toEqual({ keep: 1 });
  await waitFor(() =>
    expect(screen.getByText("All changes saved")).toBeVisible(),
  );
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
});

test("a save the server refuses for size shows the plain message and keeps the work", async () => {
  const world = worldWith();
  world.putStatus = 422;
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world });
  await ready();
  await setAccent(user, "#112233");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(TOO_LARGE_MESSAGE)).toBeVisible();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
});

test("Save as new copies what is on screen under '<name> copy', opens it, and leaves the original as saved", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, {
    world: worldWith(),
  });
  await ready();
  const original = saved(world).items.find((item) => item.id === "q1")!
    .layoutSchemaV2.brandConfig.accentColor;
  await setAccent(user, "#445566");
  await user.click(screen.getByRole("button", { name: "Save as new" }));
  // The unsaved-changes guard does not stand in the way of opening the new template.
  await waitFor(() =>
    expect(screen.getByLabelText("Template name")).toHaveValue(
      "Standard quote copy",
    ),
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const library = saved(world);
  expect(
    library.items.find((item) => item.id === "q1")?.layoutSchemaV2.brandConfig
      .accentColor,
  ).toBe(original);
  const copy = library.items.find(
    (item) => item.name === "Standard quote copy",
  )!;
  expect(copy.layoutSchemaV2.brandConfig.accentColor.toLowerCase()).toBe(
    "#445566",
  );
  expect(copy.kind).toBe("quote");
  await openDocumentPanel(user);
  expect(
    screen.getByRole("textbox", { name: "Accent colour hex code" }),
  ).toHaveValue("#445566");
  expect(screen.getByText("All changes saved")).toBeVisible();
});

test("renaming checks the name: blank, taken (any case) and too long are refused", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q1`, {
    world: worldWith(),
  });
  await ready();
  const name = screen.getByLabelText("Template name");
  expect(name).toHaveAttribute("maxlength", String(TEMPLATE_TEXT_LIMITS.name));
  await user.clear(name);
  expect(await screen.findByText("Give the template a name.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  await user.type(name, "SITE QUOTE");
  expect(
    await screen.findByText("A template with this name already exists."),
  ).toBeVisible();
  expect(name).toBeInvalid();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.change(name, {
    target: { value: "x".repeat(TEMPLATE_TEXT_LIMITS.name + 1) },
  });
  expect(
    await screen.findByText(
      `Use ${TEMPLATE_TEXT_LIMITS.name} characters or fewer.`,
    ),
  ).toBeVisible();
  // The same name is free for the other kind.
  await user.clear(name);
  await user.type(name, "Standard invoice");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Template saved.")).toBeVisible();
  expect(saved(world).items.find((item) => item.id === "q1")?.name).toBe(
    "Standard invoice",
  );
  await waitFor(() =>
    expect(screen.getByText("All changes saved")).toBeVisible(),
  );
});

test("the default switch saves immediately and can be turned off", async () => {
  const { user, world } = await setupTemplates(`${EDITOR}/q2`, {
    world: worldWith(),
  });
  await ready();
  const box = screen.getByRole("checkbox", {
    name: "Use as default for quotes",
  });
  expect(box).not.toBeChecked();
  await user.click(box);
  await waitFor(() => expect(saved(world).defaultByKind.quote).toBe("q2"));
  await waitFor(() =>
    expect(
      screen.getByRole("checkbox", { name: "Use as default for quotes" }),
    ).toBeChecked(),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Use as default for quotes" }),
  );
  await waitFor(() => expect(saved(world).defaultByKind.quote).toBeUndefined());
});

test("an invoice template says invoices and previews as a tax invoice", async () => {
  const { user } = await setupTemplates(`${EDITOR}/i1`, { world: worldWith() });
  await ready();
  expect(screen.getByText("Invoice template")).toBeVisible();
  expect(
    screen.getByRole("checkbox", { name: "Use as default for invoices" }),
  ).toBeVisible();
  await pdfPreview(user, (spec) => expect(spec.title).toBe("TAX INVOICE"));
});

test("the logo switch is disabled with a hint until the organization has a logo", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await openDocumentPanel(user);
  const box = screen.getByRole("checkbox", { name: "Show logo" });
  expect(box).toBeDisabled();
  expect(box).toHaveAccessibleDescription(
    "Upload a logo in Settings > Branding",
  );
  cleanup();
  server.resetHandlers();
  const world = worldWith();
  world.extra = { logo_url: "logos/alpha.png" };
  const again = await setupTemplates(`${EDITOR}/q1`, { world });
  await ready();
  await openDocumentPanel(again.user);
  expect(screen.getByRole("checkbox", { name: "Show logo" })).toBeEnabled();
});

test("a starter opens read-only; Customise this starter makes a template of your own", async () => {
  const design = DESIGNS.find((candidate) => candidate.kind === "invoice")!;
  const { user, world } = await setupTemplates(
    `${EDITOR}/${design.id}?kind=invoice`,
    {
      world: worldWith(),
    },
  );
  await screen.findByRole("heading", { name: "View template" });
  expect(screen.getByText("Starter")).toBeVisible();
  expect(screen.getByText("Invoice template")).toBeVisible();
  expect(screen.getByLabelText("Template name")).toBeDisabled();
  expect(screen.getByLabelText("Template name")).toHaveValue(design.name);
  // Read-only: the sheet is the view-only sheet, and nothing can be changed.
  expect(screen.getByTestId("page-sheet")).toHaveAttribute("data-mode", "view");
  expect(screen.queryByRole("button", { name: "Drag to reorder" })).toBeNull();
  await openDocumentPanel(user);
  expect(
    screen.getByRole("textbox", { name: "Accent colour hex code" }),
  ).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /Use as default/ })).toBeNull();
  await pdfPreview(user, (spec) => expect(spec.title).toBe("TAX INVOICE"));
  await closePdfPreview(user);
  await user.click(
    screen.getByRole("button", { name: "Customise this starter" }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Template name")).toHaveValue(
      `${design.name} (custom)`,
    ),
  );
  expect(screen.getByRole("heading", { name: "Edit template" })).toBeVisible();
  expect(screen.getByText("Invoice template")).toBeVisible();
  expect(
    saved(world).items.find((item) => item.name === `${design.name} (custom)`),
  ).toMatchObject({
    kind: "invoice",
  });
});

test("a viewer sees the template with every control disabled and no way to save", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, {
    world: worldWith(),
    role: "viewer",
  });
  await screen.findByRole("heading", { name: "View template" });
  expect(
    screen.getByText(
      "You can look at this template. Only owners and admins can change it.",
    ),
  ).toBeVisible();
  expect(screen.getByLabelText("Template name")).toBeDisabled();
  expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  await openDocumentPanel(user);
  expect(
    screen.getByRole("textbox", { name: "Accent colour hex code" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("tab", { name: "Outline" }));
  expect(screen.getByRole("button", { name: "Delete row 1" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save as new" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Customise this starter" }),
  ).toBeNull();
  // A viewer can still look at the exact preview.
  await pdfPreview(user);
});

test("an unknown or deleted template reads as not found", async () => {
  await setupTemplates(`${EDITOR}/gone`, { world: worldWith() });
  expect(await screen.findByText("Template not found")).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Back to document templates" }),
  ).toHaveAttribute("href", "/org/21/documents/templates");
  expect(drawn).not.toHaveBeenCalled();
});

test("a preview that cannot be drawn shows the reason and a retry; the studio stays usable", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  // A first good draw, so there is a frame to keep.
  await pdfPreview(user);
  await closePdfPreview(user);
  const { DocumentEngineError } =
    await import("../../../document-engine/types");
  await setAccent(user, "#778899");
  drawn.mockRejectedValueOnce(
    new DocumentEngineError("invalid-layout", "A table word cannot fit"),
  );
  const dialog = await pdfPreview(user);
  const alert = await within(dialog).findByText("A table word cannot fit");
  expect(alert).toBeVisible();
  expect(within(dialog).getByTitle(PREVIEW_TITLE)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(within(dialog).queryByText("A table word cannot fit")).toBeNull(),
  );
  expect(lastSpec().branding.color?.toLowerCase()).toBe("#778899");
  await closePdfPreview(user);
  expect(
    screen.getByRole("textbox", { name: "Accent colour hex code" }),
  ).toBeEnabled();
});

test("leaving with unsaved changes asks first; staying keeps the work", async () => {
  const { user, router } = await setupTemplates(`${EDITOR}/q1`, {
    world: worldWith(),
  });
  await ready();
  await setAccent(user, "#112233");
  await user.click(screen.getByRole("link", { name: "Document templates" }));
  const guard = await screen.findByRole("alertdialog");
  expect(within(guard).getByText("Leave without saving?")).toBeVisible();
  await user.click(within(guard).getByRole("button", { name: "Cancel" }));
  expect(router.state.location.pathname).toBe("/org/21/documents/templates/q1");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Document templates" }));
  await user.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Leave page",
    }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/org/21/documents/templates"),
  );
  expect(
    await screen.findByRole("heading", {
      name: "Document templates",
      level: 1,
    }),
  ).toBeVisible();
});

/* ------------------------------------------------------------- the three panes */

test("a block picked in the Add tab goes after the selected row and becomes the selection", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const before = rowTags();
  // Select the second row, then add a table.
  await user.click(screen.getByRole("button", { name: /^Row 2:/ }));
  await user.click(screen.getByRole("button", { name: /^Item table/ }));
  const after = rowTags();
  expect(after).toHaveLength(before.length + 1);
  expect(after[2]).toBe("Row 3: Item table");
  expect(after[1]).toBe(before[1]);
  expect(after[3]).toBe(before[2]!.replace("Row 3", "Row 4"));
  // The new block is selected: the inspector is showing it, and the change is unsaved and announced.
  expect(screen.getByRole("group", { name: "Inspector view" })).toBeVisible();
  expect(screen.queryByTestId("inspector-document")).toBeNull();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(
    document.querySelector('[aria-live="polite"][aria-atomic]'),
  ).toHaveTextContent("Item table added as row 3.");
});

test("with nothing selected a block is added at the end", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const count = rowTags().length;
  await user.click(screen.getByRole("button", { name: /^Divider/ }));
  expect(rowTags()).toHaveLength(count + 1);
  expect(rowTags().at(-1)).toBe(`Row ${count + 1}: Divider`);
});

test("the 2-column row item adds a row with two columns", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await user.click(screen.getByRole("button", { name: /^2-column row/ }));
  expect(rowTags().at(-1)).toMatch(/: Rich text section \+ Rich text section$/);
});

test("a + handle between rows opens the Add tab for that position", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await openTab(user, "Outline");
  await user.click(
    screen.getByRole("button", { name: "Insert block above row 1" }),
  );
  expect(
    screen.getByRole("tab", { name: "Add", selected: true }),
  ).toBeVisible();
  expect(screen.getByText(/Adding before row 1/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Signatures/ }));
  expect(rowTags()[0]).toBe("Row 1: Signatures");
  // The handle's position is used once.
  expect(screen.queryByText(/Adding before row/)).toBeNull();
});

test("the Outline lists the rows and reorders, hides, duplicates, deletes and page-breaks them", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const before = rowTags();
  await openTab(user, "Outline");
  const list = screen.getByRole("list", { name: "Page outline" });
  expect(within(list).getAllByText(/^\d+$/)).toHaveLength(before.length);

  // Reorder by button (the keyboard way).
  await user.click(screen.getByRole("button", { name: "Move row 1 down" }));
  expect(rowTags()[0]).toBe(before[1]!.replace("Row 2", "Row 1"));
  expect(rowTags()[1]).toBe(before[0]!.replace("Row 1", "Row 2"));
  expect(
    document.querySelector('[aria-live="polite"][aria-atomic]'),
  ).toHaveTextContent(/moved from position 1 to 2/);

  // Hide: the sheet keeps the row, dimmed, with a Show button.
  await user.click(screen.getByRole("button", { name: "Hide row 3" }));
  expect(screen.getByRole("button", { name: "Show row" })).toBeVisible();
  expect(screen.getByText("Hidden")).toBeVisible();

  // Duplicate and delete.
  await user.click(screen.getByRole("button", { name: "Duplicate row 1" }));
  expect(rowTags()).toHaveLength(before.length + 1);
  await user.click(screen.getByRole("button", { name: "Delete row 2" }));
  expect(rowTags()).toHaveLength(before.length);

  // Page break: the sheet draws the boundary and the page count follows.
  expect(screen.getByText("Page 1 of 1")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Add page break before row 4" }),
  );
  expect(screen.getByTestId("page-boundary")).toHaveTextContent(
    "Page 2 starts here",
  );
  expect(screen.getByText(/Page \d of 2/)).toBeVisible();
});

test("selecting in the Outline selects on the sheet and opens the inspector", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await openTab(user, "Outline");
  await user.click(
    screen.getByRole("button", { name: "Select Document title in row 2" }),
  );
  expect(
    document.querySelector(".doc-block-wrapper.is-selected"),
  ).toHaveAttribute("data-block-type", "document_title");
  expect(
    screen.getByRole("button", {
      name: "Edit Document title, row 2",
      pressed: true,
    }),
  ).toBeVisible();
  expect(screen.queryByTestId("inspector-document")).toBeNull();
});

test("Add page appends a page and says so", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await openTab(user, "Outline");
  await user.click(screen.getByRole("button", { name: "Add page" }));
  expect(screen.getByTestId("page-boundary")).toBeVisible();
  expect(
    document.querySelector('[aria-live="polite"][aria-atomic]'),
  ).toHaveTextContent("Page 2 added.");
});

test("a row's own inspector resizes its columns and adds one", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  // The party / dates row has two columns.
  const parties = screen
    .getAllByRole("button", { name: /^Row \d+:/ })
    .find((tag) => /Party card \+ Key-value grid/.test(tag.textContent ?? ""))!;
  await user.click(parties);
  expect(screen.queryByRole("group", { name: "Inspector view" })).toBeNull();
  const widthOne = screen.getByRole("textbox", { name: "Column 1 width (%)" });
  await user.clear(widthOne);
  await user.type(widthOne, "70");
  expect(
    screen.getByRole("textbox", { name: "Column 2 width (%)" }),
  ).toHaveValue("30");
  const cell = document.querySelector<HTMLElement>(
    '[data-col-id="col_party"]',
  )!;
  expect(cell.style.width).toBe("70%");
  // A third column, and a text on the columns' printing.
  await user.click(screen.getByRole("button", { name: "Add column" }));
  expect(
    screen.getByRole("textbox", { name: "Column 3 width (%)" }),
  ).toBeVisible();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
});

test("a block's inspector and its row's inspector are one switch apart", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await user.click(document.querySelector<HTMLElement>(".doc-block-wrapper")!);
  const switcher = screen.getByRole("group", { name: "Inspector view" });
  expect(
    within(switcher).getByRole("button", { name: "Block", pressed: true }),
  ).toBeVisible();
  await user.click(within(switcher).getByRole("button", { name: "Row" }));
  expect(screen.getByTestId("row-inspector")).toBeVisible();
});

test("zoom steps from the fitted size, and Fit to width goes back to following the pane", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  const fit = screen.getByRole("button", { name: "Fit to width" });
  expect(fit).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("100%")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(screen.getByText("110%")).toBeVisible();
  expect(fit).toHaveAttribute("aria-pressed", "false");
  const frame = screen.getByTestId("page-sheet-frame");
  expect(parseFloat(frame.style.width)).toBeCloseTo((210 * 96 * 1.1) / 25.4, 0);
  await user.click(screen.getByRole("button", { name: "Zoom out" }));
  await user.click(screen.getByRole("button", { name: "Zoom out" }));
  expect(screen.getByText("90%")).toBeVisible();
  await user.click(fit);
  expect(fit).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("100%")).toBeVisible();
});

test("Signers & Fields takes the inspector's place and closes again", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  await user.click(screen.getByRole("button", { name: "Signers & Fields" }));
  expect(
    screen.getByRole("complementary", { name: "Signers and fields panel" }),
  ).toBeVisible();
  expect(screen.queryByRole("region", { name: "Inspector" })).toBeNull();
  await user.click(screen.getByRole("button", { name: /close/i }));
  expect(
    screen.queryByRole("complementary", { name: "Signers and fields panel" }),
  ).toBeNull();
  expect(screen.getByRole("region", { name: "Inspector" })).toBeVisible();
});

/* --------------------------------------------------------- narrow and wide */

test("on a small screen the studio shows one pane at a time", async () => {
  setViewport(500);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  const group = screen.getByRole("group", { name: "Editor view" });
  const tools = within(group).getByRole("button", { name: "Tools" });
  const canvas = within(group).getByRole("button", { name: "Canvas" });
  const inspector = within(group).getByRole("button", { name: "Inspector" });
  const studio = document.querySelector(".studio-shell")!;
  expect(canvas).toHaveAttribute("aria-pressed", "true");
  expect(studio).toHaveAttribute("data-pane", "canvas");
  // The exact PDF is not drawn until it is asked for.
  expect(drawn).not.toHaveBeenCalled();
  await user.click(tools);
  expect(studio).toHaveAttribute("data-pane", "tools");
  expect(
    screen.getByRole("tablist", { name: "Studio tools" }),
  ).toBeInTheDocument();
  await user.click(inspector);
  expect(studio).toHaveAttribute("data-pane", "inspector");
  await user.click(canvas);
  // Selecting on the sheet brings the inspector forward.
  await user.click(screen.getAllByRole("button", { name: /^Row \d+:/ })[1]!);
  expect(studio).toHaveAttribute("data-pane", "inspector");
  // The unsaved bar stays reachable on every pane.
  expect(screen.getByText("All changes saved")).toBeVisible();
});

test("a block added on a small screen returns to the sheet", async () => {
  setViewport(500);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  await user.click(screen.getByRole("button", { name: "Tools" }));
  await user.click(screen.getByRole("button", { name: /^Divider/ }));
  expect(document.querySelector(".studio-shell")).toHaveAttribute(
    "data-pane",
    "canvas",
  );
});

test("on a tablet the studio is single-pane and PDF Preview opens the exact preview in a dialog", async () => {
  setViewport(900);
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await screen.findByRole("heading", { name: "Edit template" });
  expect(screen.getByRole("group", { name: "Editor view" })).toBeVisible();
  expect(drawn).not.toHaveBeenCalled();
  const dialog = await pdfPreview(user);
  expect(await within(dialog).findByTitle(PREVIEW_TITLE)).toBeVisible();
  expect(
    within(dialog).getByText(
      "Preview uses sample data. Your company details are real.",
    ),
  ).toBeVisible();
});

test("on a wide screen the three panes sit side by side with no pane switch", async () => {
  const { user } = await setupTemplates(`${EDITOR}/q1`, { world: worldWith() });
  await ready();
  expect(screen.queryByRole("group", { name: "Editor view" })).toBeNull();
  const studio = document.querySelector(".studio-shell");
  expect(studio).not.toBeNull();
  expect(studio).not.toHaveAttribute("data-pane");
  expect(studio).toHaveAttribute("data-wide", "true");
  expect(screen.getByRole("tablist", { name: "Studio tools" })).toBeVisible();
  expect(screen.getByTestId("page-sheet")).toBeVisible();
  expect(screen.getByRole("region", { name: "Inspector" })).toBeVisible();
  expect(screen.getByRole("group", { name: "Studio mode" })).toBeVisible();
  expect(screen.getByRole("button", { name: "View" })).toBeVisible();
  expect(drawn).not.toHaveBeenCalled();
  await pdfPreview(user);
});
