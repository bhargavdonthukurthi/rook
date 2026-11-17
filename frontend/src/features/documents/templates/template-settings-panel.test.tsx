/* eslint-disable local/feature-policy -- the tests type and compare user-chosen document colours (user data, not theme colours) */
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { Organization } from "../../../api/contracts";
import { chooseOption, shownOption } from "../../../test/select";
import { presetConfig } from "../template-customization";
import { TemplateSettingsPanel } from "./template-settings-panel";
import { TEMPLATE_TEXT_LIMITS, type TemplateKind } from "./template-model";
import type { TemplateValue } from "./template-value";

const org = (extra: Record<string, unknown> = {}) =>
  ({ id: 21, name: "Alpha", currency: "AED", meta_json: {}, ...extra }) as unknown as Organization;
const fullOrg = org({
  name_arabic: "ألفا",
  tagline: "We build",
  address: "Dubai",
  email: "a@example.test",
  phone: "123",
  tax_id: "100",
  registration_number: "CR-1",
});

function valueOf(preset: string, kind: TemplateKind, pdfLayout: string | null = null): TemplateValue {
  return { config: presetConfig(preset, kind)!, pdfLayout };
}

function setup(
  props: {
    kind?: TemplateKind;
    initial?: TemplateValue;
    readOnly?: boolean;
    org?: Organization;
    hasLogo?: boolean;
  } = {},
) {
  const kind = props.kind ?? "quote";
  const changes: TemplateValue[] = [];
  function Harness() {
    const [value, setValue] = useState(props.initial ?? valueOf("classic_corporate", kind));
    return (
      <TemplateSettingsPanel
        kind={kind}
        value={value}
        readOnly={props.readOnly}
        org={props.org ?? fullOrg}
        hasLogo={props.hasLogo ?? true}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    );
  }
  const user = userEvent.setup();
  render(<Harness />);
  return { user, changes, last: () => changes[changes.length - 1]! };
}

async function open(user: UserEvent, title: string) {
  const tab = screen.getByRole("button", { name: title });
  if (tab.getAttribute("aria-pressed") !== "true") await user.click(tab);
}

test("settings come in five tabs, with Brand open first", () => {
  setup();
  const tabs = within(screen.getByRole("group", { name: "Template settings" }));
  expect(tabs.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Brand",
    "Page",
    "Content",
    "Table",
    "Layout",
  ]);
  expect(tabs.getByRole("button", { name: "Brand" })).toHaveAttribute("aria-pressed", "true");
  expect(tabs.getByRole("button", { name: "Table" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("checkbox", { name: "Show logo" })).toBeInTheDocument();
  // Only the open tab's controls exist.
  expect(screen.queryByRole("checkbox", { name: "Subtotal line" })).toBeNull();
});

test("brand: the accent colour and each detail switch change the design", async () => {
  const { user, last } = setup();
  const hex = screen.getByRole("textbox", { name: "Accent colour hex code" });
  await user.clear(hex);
  await user.type(hex, "#112233");
  expect(last().config.accentColor).toBe("#112233");
  const switches: [string, keyof TemplateValue["config"]][] = [
    ["Show logo", "showLogo"],
    ["Show Arabic name", "showArabicName"],
    ["Show tagline", "showTagline"],
    ["Show address, email and phone", "showContactInfo"],
    ["Show tax registration number", "showTaxId"],
    ["Show company registration number", "showRegistration"],
  ];
  for (const [label, key] of switches) {
    const box = screen.getByRole("checkbox", { name: label });
    expect(box).toBeChecked();
    await user.click(box);
    expect(last().config[key]).toBe(false);
    expect(screen.getByRole("checkbox", { name: label })).not.toBeChecked();
  }
});

test("Show logo is disabled with a hint when the organization has no logo", () => {
  setup({ hasLogo: false });
  const box = screen.getByRole("checkbox", { name: "Show logo" });
  expect(box).toBeDisabled();
  expect(box).toHaveAccessibleDescription("Upload a logo in Settings > Branding");
});

test("a company detail that is not set says nothing will print", () => {
  setup({ org: org({ tagline: "We build" }) });
  expect(screen.getByRole("checkbox", { name: "Show tagline" })).not.toHaveAccessibleDescription(
    /not set/i,
  );
  expect(screen.getByRole("checkbox", { name: "Show Arabic name" })).toHaveAccessibleDescription(
    "Not set for your company yet, so nothing prints.",
  );
  expect(screen.getByRole("checkbox", { name: "Show tax registration number" })).toHaveAccessibleDescription(
    /Not set/,
  );
});

test("content: title, reference label and bill-to label, with the kind's own default as placeholder", async () => {
  const quote = setup();
  await open(quote.user, "Content");
  const title = screen.getByRole("textbox", { name: "Document title" });
  expect(title).toHaveAttribute("placeholder", "QUOTATION");
  expect(title).toHaveAttribute("maxlength", String(TEMPLATE_TEXT_LIMITS.documentTitle));
  await quote.user.clear(title);
  await quote.user.type(title, "PROPOSAL");
  expect(quote.last().config.documentTitle).toBe("PROPOSAL");
  const reference = screen.getByRole("textbox", { name: "Reference label" });
  expect(reference).toHaveAttribute("maxlength", String(TEMPLATE_TEXT_LIMITS.prefix));
  await quote.user.clear(reference);
  await quote.user.type(reference, "No.");
  expect(quote.last().config.referencePrefix).toBe("No.");
  const billTo = screen.getByRole("textbox", { name: "Bill to label" });
  await quote.user.clear(billTo);
  await quote.user.type(billTo, "For:");
  expect(quote.last().config.recipientPrefix).toBe("For:");
  expect(quote.last().config.documentTitle).toBe("PROPOSAL");
});

test("content: an invoice's placeholder is TAX INVOICE", async () => {
  const { user } = setup({ kind: "invoice", initial: valueOf("classic_corporate", "invoice") });
  await open(user, "Content");
  expect(screen.getByRole("textbox", { name: "Document title" })).toHaveAttribute(
    "placeholder",
    "TAX INVOICE",
  );
});

test("client details: four switches", async () => {
  const { user, last } = setup();
  await open(user, "Content");
  for (const [label, key] of [
    ["Show client address", "showClientAddress"],
    ["Show client email", "showClientEmail"],
    ["Show project", "showProject"],
    ["Show subject", "showSubject"],
  ] as const) {
    await user.click(screen.getByRole("checkbox", { name: label }));
    expect(last().config[key]).toBe(false);
  }
});

test("table: headings switch is the opposite of hide-headings, and the three styles use the engine's values", async () => {
  const { user, last } = setup();
  await open(user, "Table");
  const headings = screen.getByRole("checkbox", { name: "Show column headings" });
  expect(headings).toBeChecked();
  await user.click(headings);
  expect(last().config.hideTableHeaders).toBe(true);
  await user.click(screen.getByRole("checkbox", { name: "Show column headings" }));
  expect(last().config.hideTableHeaders).toBe(false);

  const header = screen.getByRole("combobox", { name: "Header style" });
  expect(shownOption(header)).toBe("Solid colour");
  await chooseOption(user, header, "Charcoal");
  expect(last().config.tableHeaderStyle).toBe("charcoal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "Light");
  expect(last().config.tableHeaderStyle).toBe("subtle");
  await chooseOption(user, screen.getByRole("combobox", { name: "Header style" }), "None");
  expect(last().config.tableHeaderStyle).toBe("clean");
  await chooseOption(user, screen.getByRole("combobox", { name: "Grid" }), "Horizontal lines");
  expect(last().config.tableGridStyle).toBe("horizontal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Grid" }), "Minimal");
  expect(last().config.tableGridStyle).toBe("minimal");
  await chooseOption(user, screen.getByRole("combobox", { name: "Row spacing" }), "Relaxed");
  expect(last().config.tableDensity).toBe("relaxed");
  await chooseOption(user, screen.getByRole("combobox", { name: "Row spacing" }), "Compact");
  expect(last().config.tableDensity).toBe("compact");
});

test("totals: lines and boxed totals; a boxing page layout locks the box on with its reason", async () => {
  const { user, last } = setup({ initial: valueOf("modern_agency", "quote") });
  await open(user, "Table");
  for (const [label, key] of [
    ["Subtotal line", "showSubtotal"],
    ["Tax line", "showTaxBreakdown"],
    ["Retention line", "showRetention"],
  ] as const) {
    await user.click(screen.getByRole("checkbox", { name: label }));
    expect(last().config[key]).toBe(false);
  }
  const boxed = screen.getByRole("checkbox", { name: "Boxed totals" });
  expect(boxed).not.toBeChecked();
  await user.click(boxed);
  expect(last().config.totalsStyle).toBe("boxed");
  await user.click(screen.getByRole("checkbox", { name: "Boxed totals" }));
  expect(last().config.totalsStyle).toBe("inline");
});

test("a page layout that always boxes the totals shows them boxed and locked", async () => {
  const { user } = setup({ initial: valueOf("modern_agency", "quote", "classic_corporate") });
  await open(user, "Table");
  const boxed = screen.getByRole("checkbox", { name: "Boxed totals" });
  expect(boxed).toBeChecked();
  expect(boxed).toBeDisabled();
  expect(boxed).toHaveAccessibleDescription("The Classic corporate page layout always boxes the totals.");
});

test("content: notes and terms headings, with no bank details on a quote", async () => {
  const quote = setup();
  await open(quote.user, "Content");
  const notes = screen.getByRole("textbox", { name: "Notes heading" });
  expect(notes).toHaveAttribute("maxlength", String(TEMPLATE_TEXT_LIMITS.heading));
  await quote.user.clear(notes);
  await quote.user.type(notes, "Remarks");
  expect(quote.last().config.notesTitle).toBe("Remarks");
  await quote.user.clear(screen.getByRole("textbox", { name: "Terms heading" }));
  await quote.user.type(screen.getByRole("textbox", { name: "Terms heading" }), "Payment");
  expect(quote.last().config.termsTitle).toBe("Payment");
  await open(quote.user, "Table");
  expect(screen.queryByRole("checkbox", { name: "Show bank details" })).toBeNull();
});

test("table: signature and stamp fields appear on demand", async () => {
  const quote = setup();
  await open(quote.user, "Table");
  // Classic Corporate has a signature line on and no stamp box.
  expect(screen.getByRole("textbox", { name: "Signatory name" })).toHaveAttribute(
    "maxlength",
    String(TEMPLATE_TEXT_LIMITS.signatory),
  );
  expect(screen.queryByRole("textbox", { name: "Stamp box label" })).toBeNull();
  await quote.user.click(screen.getByRole("checkbox", { name: "Stamp box" }));
  const stamp = screen.getByRole("textbox", { name: "Stamp box label" });
  expect(stamp).toHaveAttribute("maxlength", String(TEMPLATE_TEXT_LIMITS.stampLabel));
  await quote.user.clear(stamp);
  await quote.user.type(stamp, "Seal");
  expect(quote.last().config).toMatchObject({ showStampBox: true, stampBoxLabel: "Seal" });
  await quote.user.type(screen.getByRole("textbox", { name: "Signatory title" }), "!");
  await quote.user.click(screen.getByRole("checkbox", { name: "Signature line" }));
  expect(quote.last().config.showSignatoryBlock).toBe(false);
  expect(screen.queryByRole("textbox", { name: "Signatory name" })).toBeNull();
  // The text stays in the design while the group is folded away.
  expect(quote.last().config.signatoryTitle).toMatch(/!$/);
});

test("table: an invoice can show or hide the bank details", async () => {
  const { user, last } = setup({ kind: "invoice", initial: valueOf("classic_corporate", "invoice") });
  await open(user, "Table");
  const bank = screen.getByRole("checkbox", { name: "Show bank details" });
  expect(bank).toBeChecked();
  await user.click(bank);
  expect(last().config.showBankDetails).toBe(false);
});

test("page: the PDF page layout uses the honest layout descriptions, and null means the organization default", async () => {
  const { user, last } = setup();
  await open(user, "Page");
  const paper = screen.getByRole("combobox", { name: "PDF page layout" });
  expect(shownOption(paper)).toBe("Organization default");
  expect(paper).toHaveAccessibleDescription(/new documents use your organization's default/i);
  await chooseOption(user, paper, "Compact");
  expect(last().pdfLayout).toBe("compact_clean");
  expect(screen.getByRole("combobox", { name: "PDF page layout" })).toHaveAccessibleDescription(
    "The narrowest margins, so more fits on a page.",
  );
  await chooseOption(user, screen.getByRole("combobox", { name: "PDF page layout" }), "Organization default");
  expect(last().pdfLayout).toBeNull();
});

test("section order: Up and Down with the keyboard, the eye hides, the header stays first", async () => {
  const { user, last } = setup({ initial: valueOf("classic_corporate", "quote") });
  await open(user, "Layout");
  const list = screen.getByRole("list", { name: "Sections, top to bottom" });
  const names = () =>
    within(list)
      .getAllByRole("listitem")
      .map((row) => row.querySelector(".tpl-section-name")?.textContent ?? "");
  expect(names()[0]).toBe("Company name and details");
  expect(within(list).getByText("Always first")).toBeVisible();
  expect(within(list).queryByRole("button", { name: /Move Company name/ })).toBeNull();
  // Classic order: meta, recipient, scope, items, totals, terms, notes, signatures.
  expect(last).toBeDefined();
  const up = within(list).getByRole("button", { name: "Move Reference and dates up" });
  expect(up).toBeDisabled();
  const down = within(list).getByRole("button", { name: "Move Reference and dates down" });
  down.focus();
  await user.keyboard("{Enter}");
  expect(last().config.blockOrder).toEqual([
    "header",
    "recipient",
    "meta",
    "scope",
    "items",
    "totals",
    "terms",
    "notes",
    "signatures",
  ]);
  expect(names().slice(0, 3)).toEqual([
    "Company name and details",
    "Bill to",
    "Reference and dates",
  ]);
  expect(screen.getByText("Reference and dates moved to position 3 of 9")).toBeInTheDocument();
  // The last row cannot move down; the first movable row cannot move up.
  expect(within(list).getByRole("button", { name: "Move Signature and stamp down" })).toBeDisabled();
  expect(within(list).getByRole("button", { name: "Move Bill to up" })).toBeDisabled();
  // Space also works on a keyboard-focused button.
  const notes = within(list).getByRole("button", { name: "Move Notes up" });
  notes.focus();
  await user.keyboard(" ");
  expect(last().config.blockOrder?.indexOf("notes")).toBe(
    (valueOf("classic_corporate", "quote").config.blockOrder?.indexOf("notes") ?? 0) - 1,
  );
  // The eye hides an optional section and shows it again; required ones have none.
  await user.click(within(list).getByRole("button", { name: "Hide Project and subject" }));
  expect(last().config.hiddenBlocks).toEqual(["scope"]);
  expect(within(list).getByText("Hidden")).toBeVisible();
  await user.click(within(list).getByRole("button", { name: "Show Project and subject" }));
  expect(last().config.hiddenBlocks).toEqual([]);
  expect(within(list).queryByRole("button", { name: /(Hide|Show) Line items table/ })).toBeNull();
  expect(within(list).getAllByText("Always shown").length).toBeGreaterThan(0);
});

test("a stored order that leaves a section out lists it as hidden and can bring it back", async () => {
  // Modern Agency has no signature block in its order.
  const { user, last } = setup({ initial: valueOf("modern_agency", "quote") });
  await open(user, "Layout");
  const list = screen.getByRole("list", { name: "Sections, top to bottom" });
  const row = within(list).getByText("Signature and stamp").closest("li")!;
  expect(within(row).getByText("Hidden")).toBeVisible();
  expect(within(row).getByRole("button", { name: "Move Signature and stamp up" })).toBeDisabled();
  await user.click(within(row).getByRole("button", { name: "Show Signature and stamp" }));
  expect(last().config.blockOrder?.at(-1)).toBe("signatures");
  expect(last().config.hiddenBlocks).toEqual([]);
});

test("read-only: every control is disabled, the tabs still open and nothing changes", async () => {
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(
    <TemplateSettingsPanel
      kind="invoice"
      value={valueOf("classic_corporate", "invoice")}
      onChange={onChange}
      readOnly
      org={fullOrg}
      hasLogo
    />,
  );
  for (const tab of ["Brand", "Page", "Content", "Table", "Layout"]) {
    await user.click(screen.getByRole("button", { name: tab }));
    expect(screen.getByRole("button", { name: tab })).toHaveAttribute("aria-pressed", "true");
    for (const control of [
      ...screen.queryAllByRole("checkbox"),
      ...screen.queryAllByRole("textbox"),
      ...screen.queryAllByRole("combobox"),
    ])
      expect(control).toBeDisabled();
    for (const label of [/^Move .* (up|down)$/, /^(Hide|Show) /, /^Apply /])
      for (const button of screen.queryAllByRole("button", { name: label }))
        expect(button).toBeDisabled();
  }
  await user.click(screen.getByRole("button", { name: "Brand" }));
  await user.click(screen.getByRole("checkbox", { name: "Show logo" }));
  expect(onChange).not.toHaveBeenCalled();
});
