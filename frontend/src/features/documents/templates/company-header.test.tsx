import { useState } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { chooseOption } from "../../../test/select";
import type { Organization } from "../../../api/contracts";
import { BlockInspector, findBlock } from "./block-inspector";
import {
  CompanyHeaderBlockView,
  type BlockRenderContext,
} from "./canvas/atomic-blocks";
import { HEADER_SIZES, headerDetailLines, resolveHeader } from "./header-model";
import {
  createDefaultTemplateSchema,
  type CompanyHeaderBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

afterEach(cleanup);

const brand = createDefaultTemplateSchema("quote").brandConfig;
const full = {
  id: 21,
  name: "Alpha Trading LLC",
  name_arabic: "ألفا للتجارة",
  tagline: "Quality since 1999",
  address: "Dubai, UAE",
  email: "hello@alpha.test",
  phone: "+971 4 000 0000",
  tax_id: "100200300",
  registration_number: "CR-555",
  logo_url: "https://files.test/logo.png",
  meta_json: {},
} as unknown as Organization;
const org = (patch: Record<string, unknown>) =>
  ({ ...full, ...patch }) as unknown as Organization;

const header = (settings?: CompanyHeaderBlock["settings"]): CompanyHeaderBlock => ({
  type: "company_header",
  id: "h",
  ...(settings ? { settings } : {}),
});
const view = (
  block: CompanyHeaderBlock,
  organization: Organization | undefined,
  extra: Partial<BlockRenderContext> = {},
) =>
  render(
    <CompanyHeaderBlockView
      block={block}
      context={{ brand, organization, ...extra }}
    />,
  );
const lines = (container: HTMLElement) =>
  [...container.querySelectorAll(".doc-header-name, .doc-header-detail")].map(
    (node) => node.textContent,
  );

describe("the company header on the canvas", () => {
  it("shows the Arabic name from name_arabic, right to left on its own line in the Arabic font", () => {
    const { container } = view(header(), full);
    const arabic = screen.getByText("ألفا للتجارة");
    expect(arabic).toHaveAttribute("dir", "rtl");
    expect(arabic.style.fontFamily).toBe("var(--doc-font-ar)");
    // Its own line: a sibling row of the name, not part of it.
    expect(arabic.parentElement).toBe(
      container.querySelector(".doc-header-text"),
    );
    expect(arabic).not.toHaveTextContent("Alpha Trading LLC");
  });

  it("does not read an arabic_name the PDF never reads", () => {
    view(
      header(),
      org({ name_arabic: "", meta_json: { arabic_name: "قديم" } }),
    );
    expect(screen.queryByText("قديم")).toBeNull();
  });

  it("leaves the Arabic name out when it is switched off", () => {
    view(header({ showArabicName: false }), full);
    expect(screen.queryByText("ألفا للتجارة")).toBeNull();
  });

  it("never invents company data: an empty organization prints nothing and says so in editor-only chrome", () => {
    const { container } = view(header(), org({
      name: "",
      name_arabic: "",
      tagline: "",
      address: "",
      email: "",
      phone: "",
      tax_id: "",
      registration_number: "",
      logo_url: "",
    }));
    expect(container.textContent).not.toMatch(/Headquarters|info@company|Company Name/);
    expect(lines(container)).toEqual([]);
    const note = screen.getByText("Company details are not set");
    expect(note).toHaveAttribute("data-editor-only", "true");
  });

  it("with no organization at all it is the same: no invented name or contact line", () => {
    const { container } = view(header(), undefined);
    expect(container.textContent).not.toMatch(/Headquarters|info@company|Company Name/);
    expect(screen.getByText("Company details are not set")).toBeInTheDocument();
  });

  it("prints an unset detail as nothing, never as a placeholder value", () => {
    const { container } = view(header(), org({ email: "", tagline: "" }));
    expect(lines(container)).toEqual([
      "Alpha Trading LLC",
      "ألفا للتجارة",
      "Dubai, UAE",
      "+971 4 000 0000",
      `${brand.trnLabel.replace(/:?\s*$/, "")}: 100200300`,
      `${brand.crnLabel.replace(/:?\s*$/, "")}: CR-555`,
    ]);
  });

  it("characterisation: a header with no new settings shows the same text as before, from the same fields", () => {
    const { container } = view(header(), full);
    const text = container.textContent ?? "";
    for (const expected of [
      "Alpha Trading LLC",
      "Quality since 1999",
      "Dubai, UAE",
      "hello@alpha.test",
      "+971 4 000 0000",
      `${brand.trnLabel.replace(/:?\s*$/, "")}: 100200300`,
      `${brand.crnLabel.replace(/:?\s*$/, "")}: CR-555`,
      "ألفا للتجارة",
    ])
      expect(text).toContain(expected);
    // The canvas prints exactly what the shared model (the PDF's source) resolves.
    const resolved = resolveHeader({ organization: full, settings: undefined, brand });
    expect(lines(container)).toEqual([resolved.name, ...headerDetailLines(resolved)]);
    // Defaults: left aligned, medium sizes, logo above the name, no extra space.
    const text_ = container.querySelector<HTMLElement>(".doc-header-text")!;
    expect(text_.style.textAlign).toBe("left");
    expect(container.querySelector<HTMLElement>(".doc-header-name")!.style.fontSize).toBe(
      `${HEADER_SIZES.name.medium / 10}em`,
    );
    expect(container.querySelector<HTMLElement>(".doc-header-stack")).not.toBeNull();
    expect(screen.getByTestId("company-header").style.paddingTop).toBe("");
    expect(screen.getByRole("img", { name: "Alpha Trading LLC" })).toHaveAttribute(
      "src",
      "https://files.test/logo.png",
    );
  });

  it("honours the switches of the block, falling back to the brand switches", () => {
    const { container } = view(
      header({ showContactDetails: false, showTrn: false, showCrn: false, showTagline: false, showLogo: false }),
      full,
    );
    expect(lines(container)).toEqual(["Alpha Trading LLC", "ألفا للتجارة"]);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("lays the logo above, left of or right of the name", () => {
    for (const [position, direction] of [
      ["left", "row"],
      ["right", "row-reverse"],
    ] as const) {
      const { container, unmount } = view(header({ logoPosition: position }), full);
      const row = container.querySelector<HTMLElement>(".doc-header-row")!;
      expect(row.style.flexDirection).toBe(direction);
      expect(container.querySelector(".doc-header-stack")).toBeNull();
      unmount();
    }
    const { container } = view(header({ logoPosition: "above", align: "center" }), full);
    const stack = container.querySelector<HTMLElement>(".doc-header-stack")!;
    expect(stack.style.flexDirection).toBe("column");
    expect(stack.style.alignItems).toBe("center");
  });

  it("applies alignment, sizes, colour and the space above, from the same size table as the PDF", () => {
    const { container } = view(
      header({
        align: "right",
        nameSize: "large",
        detailSize: "small",
        color: "muted",
        logoSize: "large",
        offsetTopMm: 12,
      }),
      full,
    );
    expect(container.querySelector<HTMLElement>(".doc-header-text")!.style.textAlign).toBe("right");
    const name = container.querySelector<HTMLElement>(".doc-header-name")!;
    expect(name.style.fontSize).toBe(`${HEADER_SIZES.name.large / 10}em`);
    expect(name.style.color).toBe("var(--doc-muted-color)");
    expect(
      container.querySelector<HTMLElement>(".doc-header-detail")!.style.fontSize,
    ).toBe(`${HEADER_SIZES.detail.small / 10}em`);
    const logo = screen.getByRole("img", { name: "Alpha Trading LLC" });
    expect(logo.style.maxWidth).toBe(`${HEADER_SIZES.logo.large.width}pt`);
    expect(logo.style.maxHeight).toBe(`${HEADER_SIZES.logo.large.height}pt`);
    expect(screen.getByTestId("company-header").style.paddingTop).toBe("12mm");
  });

  it("colours the name by the choice: brand colour by default, dark or grey on request", () => {
    const ink = (settings?: CompanyHeaderBlock["settings"]) => {
      const { container, unmount } = view(header(settings), full);
      const value = container.querySelector<HTMLElement>(".doc-header-name")!.style.color;
      unmount();
      return value;
    };
    expect(ink()).toBe("var(--doc-accent-color)");
    expect(ink({ color: "dark" })).toBe("var(--doc-text-color)");
    expect(ink({ color: "muted" })).toBe("var(--doc-muted-color)");
  });

  it("is full strength when it prints, and shows a clean letterhead safe zone without overlapping details when replaced", () => {
    const printed = view(header(), full);
    expect(screen.getByTestId("company-header")).not.toHaveAttribute("data-not-printed");
    expect(screen.queryByTestId("letterhead-safe-zone")).toBeNull();
    printed.unmount();
    view(header(), full, { headerNotPrinted: true });
    const safeZone = screen.getByTestId("company-header");
    expect(safeZone).toHaveAttribute("data-not-printed", "true");
    expect(
      within(safeZone).getByTestId("letterhead-safe-zone"),
    ).toHaveTextContent("Letterhead header zone");
    expect(within(safeZone).queryByText("Alpha Trading LLC")).toBeNull();
  });
});

function Harness({
  block,
  organization,
  isPreprintedLetterhead = false,
}: {
  block: CompanyHeaderBlock;
  organization: Organization;
  isPreprintedLetterhead?: boolean;
}) {
  const base = createDefaultTemplateSchema("quote");
  const [schema, setSchema] = useState<TemplateLayoutSchema>({
    ...base,
    pageConfig: {
      ...base.pageConfig,
      isPreprintedLetterhead,
      ...(isPreprintedLetterhead ? { headerOnLetterhead: "hide" as const } : {}),
    },
    rows: [{ id: "r", visible: true, columns: [{ id: "c", widthPct: 100, block }] }],
  });
  return (
    <MemoryRouter>
      <BlockInspector
        schema={schema}
        selectedBlockId="h"
        organization={organization}
        onChange={setSchema}
      />
      <output data-testid="json">{JSON.stringify(schema)}</output>
    </MemoryRouter>
  );
}
const settingsOf = () =>
  (
    findBlock(
      JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema,
      "h",
    ) as CompanyHeaderBlock
  ).settings;

describe("the company header inspector", () => {
  it("keeps the six switches", () => {
    render(<Harness block={header()} organization={full} />);
    for (const label of [
      "Show logo",
      "Show Arabic name",
      "Show tagline",
      "Show contact details",
      "Show TRN",
      "Show CRN",
    ])
      expect(screen.getByRole("checkbox", { name: label })).toBeInTheDocument();
  });

  it("starts every dropdown at the original look", () => {
    render(<Harness block={header()} organization={full} />);
    expect(screen.getByRole("combobox", { name: "Alignment" })).toHaveValue("Left");
    expect(screen.getByRole("combobox", { name: "Company name size" })).toHaveValue("Medium");
    expect(screen.getByRole("combobox", { name: "Details size" })).toHaveValue("Medium");
    expect(screen.getByRole("combobox", { name: "Text colour" })).toHaveValue("Brand colour");
    expect(screen.getByRole("combobox", { name: "Logo position" })).toHaveValue("Above the name");
    expect(screen.getByRole("combobox", { name: "Logo size" })).toHaveValue("Medium");
    expect(screen.getByRole("textbox", { name: "Space above the header (mm)" })).toHaveValue("0");
    // Nothing is written until something is changed.
    expect(settingsOf()).toBeUndefined();
  });

  it("every dropdown writes the block's settings and nothing else", async () => {
    const user = userEvent.setup();
    render(<Harness block={header({ showTagline: false })} organization={full} />);
    await chooseOption(user, screen.getByRole("combobox", { name: "Alignment" }), "Centre");
    await chooseOption(user, screen.getByRole("combobox", { name: "Company name size" }), "Large");
    await chooseOption(user, screen.getByRole("combobox", { name: "Details size" }), "Small");
    await chooseOption(user, screen.getByRole("combobox", { name: "Text colour" }), "Grey");
    await chooseOption(user, screen.getByRole("combobox", { name: "Logo position" }), "Left of the name");
    await chooseOption(user, screen.getByRole("combobox", { name: "Logo size" }), "Small");
    expect(settingsOf()).toEqual({
      showTagline: false,
      align: "center",
      nameSize: "large",
      detailSize: "small",
      color: "muted",
      logoPosition: "left",
      logoSize: "small",
    });
  });

  it("writes the space above the header, holding back values outside 0 to 60", async () => {
    const user = userEvent.setup();
    render(<Harness block={header()} organization={full} />);
    const box = screen.getByRole("textbox", { name: "Space above the header (mm)" });
    await user.clear(box);
    await user.type(box, "12");
    expect(settingsOf()?.offsetTopMm).toBe(12);
    await user.clear(box);
    await user.type(box, "90");
    // "9" was fine on the way; "90" is held back until the box is left, then snapped to the limit.
    expect(settingsOf()?.offsetTopMm).toBe(9);
    await user.tab();
    expect(settingsOf()?.offsetTopMm).toBe(60);
  });

  it("lists where each detail comes from, with its value or Not set and a link to Settings", () => {
    render(
      <Harness
        block={header({ showTrn: false })}
        organization={org({ tagline: "", email: "", registration_number: "" })}
      />,
    );
    const list = screen.getByRole("region", { name: "Where this comes from" });
    const row = (element: string) =>
      list.querySelector<HTMLElement>(`li[data-element="${element}"]`)!;
    expect(row("name")).toHaveTextContent("Company name: Alpha Trading LLC");
    expect(row("arabicName")).toHaveTextContent("Arabic name: ألفا للتجارة");
    expect(row("address")).toHaveTextContent("Address: Dubai, UAE");
    expect(row("logo")).toHaveTextContent("Logo: Uploaded");
    // A value that is set but switched off is said to be left out.
    expect(row("taxId")).toHaveTextContent("100200300 (not printed: switched off above)");
    expect(row("email")).toHaveTextContent("Email: Not set");
    expect(within(row("email")).getByRole("link", { name: "Add it in Settings" })).toHaveAttribute(
      "href",
      "/org/21/settings/profile",
    );
    expect(row("tagline")).toHaveTextContent("Tagline: Not set");
    expect(row("registrationNumber")).toHaveTextContent("Not set");
    // The Arabic name and logo are kept under Branding & Assets.
    expect(within(row("arabicName")).queryByRole("link")).toBeNull();
    expect(list).toHaveTextContent("These come from your organization profile");
  });

  it("points a missing logo or Arabic name to Branding & Assets", () => {
    render(
      <Harness block={header()} organization={org({ logo_url: "", name_arabic: "" })} />,
    );
    const list = screen.getByRole("region", { name: "Where this comes from" });
    for (const element of ["logo", "arabicName"])
      expect(
        within(list.querySelector<HTMLElement>(`li[data-element="${element}"]`)!).getByRole("link"),
      ).toHaveAttribute("href", "/org/21/settings/branding");
  });

  it("hides dead header toggles when letterhead provides the header, and binds safe margins directly to pageConfig", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        block={header()}
        organization={org({ letterhead_url: "" })}
        isPreprintedLetterhead
      />,
    );
    expect(screen.queryByRole("checkbox", { name: "Show logo" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Header layout" })).toBeNull();
    const topSafe = screen.getByLabelText(/^Top safe margin/);
    const bottomSafe = screen.getByLabelText(/^Bottom safe margin/);
    expect(topSafe).toHaveValue("15");
    expect(bottomSafe).toHaveValue("15");
    await user.clear(topSafe);
    await user.type(topSafe, "40");
    await user.tab();
    const updated = JSON.parse(screen.getByTestId("json").textContent ?? "{}") as TemplateLayoutSchema;
    expect(updated.pageConfig.marginsMm.top).toBe(40);
    // Switching on overlay details reveals the header controls.
    await user.click(screen.getByRole("checkbox", { name: "Print company details over letterhead" }));
    expect(await screen.findByRole("checkbox", { name: "Show logo" })).toBeVisible();
  });
});
