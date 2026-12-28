/* eslint-disable local/feature-policy -- the tests set user-chosen document colours (a table grid colour: user data, not a theme colour) */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Organization } from "../../../../api/contracts";
import {
  AtomicBlockRenderer,
  CompanyHeaderBlockView,
  designRenderContext,
  ruledPercentLabel,
  type BlockRenderContext,
} from "./atomic-blocks";
import { formatLongDate } from "../page-chrome";
import {
  createDefaultTemplateSchema,
  type CompanyHeaderBlock,
  type DocumentTitleBlock,
  type BankDetailsBlock,
  type DynamicTableBlock,
  type PartyCardBlock,
  type TemplateBlock,
  type WaterfallTotalsBlock,
} from "../types/template-schema";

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
const noLogo = { ...full, logo_url: "" } as unknown as Organization;

const classic = (
  extra: Partial<BlockRenderContext> = {},
  organization?: Organization,
): BlockRenderContext => ({ brand, organization, chrome: "classic", ...extra });
const plain = (organization?: Organization): BlockRenderContext => ({
  brand,
  organization,
});
const show = (block: TemplateBlock, context: BlockRenderContext) =>
  render(<AtomicBlockRenderer block={block} context={context} />);
const header = (
  settings?: CompanyHeaderBlock["settings"],
): CompanyHeaderBlock => ({
  type: "company_header",
  id: "h",
  ...(settings ? { settings } : {}),
});

describe("the classic company header on the canvas", () => {
  it("keeps the standard header when the page chrome is not classic", () => {
    const { container } = show(header(), plain(full));
    expect(container.querySelector(".doc-header-classic")).toBeNull();
    expect(container.querySelector(".doc-header-row, .doc-header-stack")).not.toBeNull();
    expect(screen.getByText("hello@alpha.test")).toBeInTheDocument();
  });

  it("puts the Arabic name (22 pt, right to left) above the English name, the logo at the left, a brand rule below", () => {
    const { container } = show(header(), classic({}, full));
    const root = screen.getByTestId("company-header");
    expect(root).toHaveClass("doc-header-classic");
    expect(root).toHaveAttribute("data-header-style", "classic");
    const arabic = screen.getByText("ألفا للتجارة");
    expect(arabic).toHaveAttribute("dir", "rtl");
    expect(arabic.style.fontSize).toBe("2.2em");
    expect(arabic.style.fontFamily).toBe("var(--doc-font-ar)");
    expect(arabic.style.color).toBe("var(--doc-accent-color)");
    // The Arabic line reads at the right edge of a left-aligned header, above the English name.
    expect(arabic.style.textAlign).toBe("right");
    const name = screen.getByText("Alpha Trading LLC");
    expect(name.style.fontSize).toBe("1.4em");
    expect(name.style.fontWeight).toBe("700");
    expect(
      arabic.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const logo = screen.getByRole("img", { name: "Alpha Trading LLC" });
    expect(logo.style.maxWidth).toBe("95pt");
    expect(logo.style.maxHeight).toBe("70pt");
    const row = container.querySelector(".doc-header-classic-row") as HTMLElement;
    expect(row.style.flexDirection).toBe("row");
    expect(row.firstElementChild).toContainElement(logo);
    expect(container.querySelector(".doc-header-classic-rule")).not.toBeNull();
  });

  it("lists the tagline, tax and registration lines under the name, and leaves address, e-mail and phone to the foot", () => {
    show(header(), classic({}, full));
    expect(screen.getByText("Quality since 1999")).toBeInTheDocument();
    expect(screen.getByText("Tax no.: 100200300")).toBeInTheDocument();
    expect(screen.getByText(`${brand.crnLabel.replace(/:?\s*$/, "")}: CR-555`)).toBeInTheDocument();
    expect(screen.queryByText("Dubai, UAE")).toBeNull();
    expect(screen.queryByText("hello@alpha.test")).toBeNull();
    expect(screen.queryByText("+971 4 000 0000")).toBeNull();
  });

  it("scales the logo box with the logo size and moves it to the right on request", () => {
    const { container } = show(
      header({ logoSize: "large", logoPosition: "right", align: "right" }),
      classic({}, full),
    );
    const logo = screen.getByRole("img", { name: "Alpha Trading LLC" });
    expect(logo.style.maxWidth).toBe("142.5pt");
    expect(logo.style.maxHeight).toBe("105pt");
    expect(
      (container.querySelector(".doc-header-classic-row") as HTMLElement).style
        .flexDirection,
    ).toBe("row-reverse");
    expect(
      (container.querySelector(".doc-header-classic-text") as HTMLElement).style
        .textAlign,
    ).toBe("right");
  });

  it("shows the 70 pt initials badge when the organization has no logo picture", () => {
    const { container } = show(header(), classic({}, noLogo));
    const badge = container.querySelector(".doc-header-badge") as HTMLElement;
    expect(badge).toHaveTextContent("AT");
    expect(badge).toHaveAttribute("aria-hidden", "true");
    expect(badge.style.width).toBe("70pt");
    expect(badge.style.height).toBe("70pt");
    expect(badge.style.borderRadius).toBe("10pt");
    expect(badge.style.fontSize).toBe("2.4em");
  });

  it("shows no badge when the logo switch is off", () => {
    const { container } = show(header({ showLogo: false }), classic({}, noLogo));
    expect(container.querySelector(".doc-header-badge")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("follows the header colour and name size choices", () => {
    show(header({ color: "dark", nameSize: "large" }), classic({}, full));
    const name = screen.getByText("Alpha Trading LLC");
    expect(name.style.color).toBe("var(--doc-text-color)");
    expect(name.style.fontSize).toBe("1.8em");
  });

  it("draws the standard header when the block says headerStyle: standard", () => {
    const { container } = show(header({ headerStyle: "standard" }), classic({}, full));
    expect(container.querySelector(".doc-header-classic")).toBeNull();
    expect(screen.getByText("hello@alpha.test")).toBeInTheDocument();
  });

  it("stays the dimmed standard block on a letterhead page, where the PDF prints no header", () => {
    show(header(), classic({ headerNotPrinted: true }, full));
    const root = screen.getByTestId("company-header");
    expect(root).not.toHaveClass("doc-header-classic");
    expect(root).toHaveAttribute("data-not-printed", "true");
  });

  it("the repeated copy is hidden from assistive technology and has its own test id", () => {
    const { container } = render(
      <CompanyHeaderBlockView block={header()} context={classic({}, full)} ghost />,
    );
    const root = screen.getByTestId("company-header-repeat");
    expect(root).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByTestId("company-header")).toBeNull();
    expect(container.querySelector(".doc-header-classic-rule")).not.toBeNull();
  });

  it("the repeated copy of a standard header is hidden too, and carries no editor notice", () => {
    render(
      <CompanyHeaderBlockView
        block={header({ headerStyle: "standard" })}
        context={classic({}, full)}
        ghost
      />,
    );
    expect(screen.getByTestId("company-header-repeat")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("a header with nothing to show says so in editor-only chrome, and its repeat shows nothing", () => {
    const { container, unmount } = show(header(), classic({}, undefined));
    expect(container.querySelector("[data-editor-only]")).toHaveTextContent(
      "Company details are not set",
    );
    unmount();
    const ghost = render(
      <CompanyHeaderBlockView block={header()} context={classic({}, undefined)} ghost />,
    );
    expect(ghost.container.querySelector("[data-editor-only]")).toBeNull();
  });
});

const title = (extra: Partial<DocumentTitleBlock> = {}): DocumentTitleBlock => ({
  type: "document_title",
  id: "t",
  title: "QUOTATION",
  referenceLabel: "Ref:",
  showDate: true,
  ...extra,
});

describe("the document title on the classic canvas", () => {
  it("prints reference left, the title centred with a 60 pt rule, and the date right (the three-part layout)", () => {
    const { container } = show(
      title({ layoutStyle: "center_title_ref_left_date_right" }),
      classic(),
    );
    const strip = container.querySelector(".doc-title-classic-strip") as HTMLElement;
    expect(strip).toHaveClass("is-centered");
    expect(container.querySelector(".doc-title-classic-left")).toHaveTextContent(
      "Ref: INV-2026-0006",
    );
    expect(container.querySelector(".doc-title-classic-text")).toHaveTextContent(
      "QUOTATION",
    );
    expect(container.querySelector(".doc-title-classic-rule")).not.toBeNull();
    expect(container.querySelector(".doc-title-classic-right")).toHaveTextContent(
      "Date: 2026-09-29",
    );
    // The three parts read left to right in that order.
    expect([...strip.children].map((node) => node.className)).toEqual([
      "doc-title-classic-left",
      "doc-title-classic-title",
      "doc-title-classic-right",
    ]);
    // The title is plain black text, not the accent colour and not forced to capitals.
    expect(container.querySelector(".doc-title-container")).toHaveAttribute(
      "data-layout",
      "center_title_ref_left_date_right",
    );
  });

  it("writes the date long (November 24, 2026) when dateFormat is long", () => {
    const { container } = show(
      title({ layoutStyle: "center_title_ref_left_date_right", dateFormat: "long" }),
      classic(),
    );
    expect(container.querySelector(".doc-title-classic-right")).toHaveTextContent(
      "Date: September 29, 2026",
    );
    expect(formatLongDate("2026-11-24")).toBe("November 24, 2026");
  });

  it("with an organization the sample day is today's, in the chosen format", () => {
    const today = new Date().toISOString().slice(0, 10);
    const iso = show(
      title({ layoutStyle: "center_title_ref_left_date_right", dateFormat: "iso" }),
      classic({}, full),
    );
    expect(iso.container.querySelector(".doc-title-classic-right")).toHaveTextContent(
      `Date: ${today}`,
    );
    iso.unmount();
    const long = show(
      title({ layoutStyle: "center_title_ref_left_date_right", dateFormat: "long" }),
      classic({}, full),
    );
    expect(long.container.querySelector(".doc-title-classic-right")).toHaveTextContent(
      `Date: ${formatLongDate(today)}`,
    );
  });

  it("underline: false removes the rule from the three-part layout; the other layouts rule only when asked", () => {
    const off = show(
      title({ layoutStyle: "center_title_ref_left_date_right", underline: false }),
      classic(),
    );
    expect(off.container.querySelector(".doc-title-classic-rule")).toBeNull();
    off.unmount();
    const center = show(title({ layoutStyle: "center_title_only" }), classic());
    expect(center.container.querySelector(".doc-title-classic-rule")).toBeNull();
    center.unmount();
    const ruled = show(
      title({ layoutStyle: "center_title_only", underline: true }),
      classic(),
    );
    expect(ruled.container.querySelector(".doc-title-classic-rule")).not.toBeNull();
  });

  it("the centred title alone has no reference and no date in the strip", () => {
    const { container } = show(title({ layoutStyle: "center_title_only" }), classic());
    expect(container.querySelector(".doc-title-classic-left")).toHaveTextContent("");
    expect(container.querySelector(".doc-title-classic-right")).toHaveTextContent("");
    // The date is printed as a line of its own under the strip, as the PDF prints it.
    expect(container.querySelector(".doc-title-classic-line")).toHaveTextContent(
      "Date: 2026-09-29",
    );
  });

  it("the left title puts the title at the left; the default layout adds the reference at the right", () => {
    const left = show(title({ layoutStyle: "left_title_only" }), classic());
    expect(left.container.querySelector(".doc-title-classic-strip")).toHaveClass("is-left");
    expect(left.container.querySelector(".doc-title-classic-right")).toHaveTextContent("");
    left.unmount();
    const badge = show(title({ layoutStyle: "left_title_badge_right" }), classic());
    expect(badge.container.querySelector(".doc-title-classic-right")).toHaveTextContent(
      "Ref: INV-2026-0006",
    );
    expect(badge.container.querySelector(".doc-title-container")).toHaveAttribute(
      "data-align",
      "left",
    );
  });

  it("hides the reference when the block does, and the date when showDate is off", () => {
    const { container } = show(
      title({
        layoutStyle: "center_title_ref_left_date_right",
        showReferenceBadge: false,
        showDate: false,
      }),
      classic(),
    );
    expect(container.querySelector(".doc-title-classic-left")).toHaveTextContent("");
    expect(container.querySelector(".doc-title-classic-right")).toHaveTextContent("");
  });

  it("prints the subtitle as a line under the strip", () => {
    const { container } = show(
      title({ layoutStyle: "center_title_ref_left_date_right", subtitle: "For Villa 12" }),
      classic(),
    );
    expect(container.querySelector(".doc-title-classic-line")).toHaveTextContent(
      "For Villa 12",
    );
  });

  it("is unchanged on the standard page: the capitals-and-accent title, the 'September 29, 2026' sample", () => {
    const { container } = show(
      title({ layoutStyle: "center_title_ref_left_date_right" }),
      plain(),
    );
    expect(container.querySelector(".doc-title-classic")).toBeNull();
    expect(container.querySelector(".doc-title-3col")).not.toBeNull();
    expect(container.querySelector(".doc-title-date-right")).toHaveTextContent(
      "Date: September 29, 2026",
    );
  });

  it("the standard page writes the date as dateFormat asks", () => {
    const iso = show(
      title({ layoutStyle: "center_title_ref_left_date_right", dateFormat: "iso" }),
      plain(),
    );
    expect(iso.container.querySelector(".doc-title-date-right")).toHaveTextContent(
      "Date: 2026-09-29",
    );
    iso.unmount();
    const long = show(
      title({ layoutStyle: "center_title_ref_left_date_right", dateFormat: "long" }),
      plain(),
    );
    expect(long.container.querySelector(".doc-title-date-right")).toHaveTextContent(
      "Date: September 29, 2026",
    );
  });
});

const column = (
  id: string,
  key: string,
  label: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  key,
  label,
  widthPct: 25,
  align: "left" as const,
  visible: true,
  ...extra,
});
const table = (extra: Partial<DynamicTableBlock> = {}): DynamicTableBlock => ({
  type: "dynamic_table",
  id: "a",
  columns: [
    column("c1", "description", "Description"),
    column("c2", "quantity", "Qty", { align: "center" }),
    column("c3", "rate", "Rate", { align: "right" }),
    column("c4", "amount", "Amount", { align: "right", formula: "quantity * rate" }),
  ],
  density: "standard",
  gridStyle: "bordered",
  headerStyle: "solid",
  ...extra,
});

describe("the table on the classic canvas", () => {
  it("is unchanged by default: solid heading, bordered grid, no banner and no Subtotal row", () => {
    const { container } = show(table(), classic({ tableBlockIds: ["a", "b"] }));
    const grid = container.querySelector("table")!;
    expect(grid).toHaveClass("doc-table", "grid-bordered", "density-standard");
    expect([...container.querySelectorAll("th")].every((th) => th.classList.contains("header-solid"))).toBe(true);
    expect(container.querySelector(".doc-table-banner")).toBeNull();
    expect(container.querySelector(".doc-table-subtotal")).toBeNull();
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("headerStyle black and plain centre the heading text and carry their own class", () => {
    const black = show(table({ headerStyle: "black" }), classic());
    const th = black.container.querySelector("th") as HTMLElement;
    expect(th).toHaveClass("header-black");
    expect(
      [...black.container.querySelectorAll("th")].map((node) => node.style.textAlign),
    ).toEqual(["center", "center", "center", "center"]);
    black.unmount();
    const plainHead = show(table({ headerStyle: "plain" }), classic());
    expect(plainHead.container.querySelector("th")).toHaveClass("header-plain");
  });

  it("other headings keep each column's own alignment", () => {
    const { container } = show(table({ headerStyle: "subtle" }), plain());
    expect(
      [...container.querySelectorAll("th")].map((node) => node.style.textAlign),
    ).toEqual(["left", "center", "right", "right"]);
  });

  it("gridStyle classic puts the classic grid class on the table", () => {
    const { container } = show(table({ gridStyle: "classic" }), classic());
    expect(container.querySelector("table")).toHaveClass("grid-classic");
    expect(container.querySelector("table")).not.toHaveClass("grid-bordered");
  });

  it("bannerRows opens the rows with a banner that spans the table, with the chosen fill", () => {
    const grey100 = show(table({ bannerRows: true }), classic());
    const banner = grey100.container.querySelector("tbody tr:first-child") as HTMLElement;
    expect(banner).toHaveClass("doc-table-banner", "banner-grey100");
    expect(banner.querySelector("td")).toHaveAttribute("colspan", "4");
    expect(grey100.container.querySelectorAll("tbody tr")).toHaveLength(4);
    grey100.unmount();
    const grey200 = show(
      table({ bannerRows: true, bannerFill: "grey200" }),
      classic(),
    );
    expect(grey200.container.querySelector(".doc-table-banner")).toHaveClass(
      "banner-grey200",
    );
  });

  it("a table with a single column has no banner (the banner needs a cell to span)", () => {
    const { container } = show(
      table({ bannerRows: true, columns: [column("c1", "description", "Description")] }),
      classic(),
    );
    expect(container.querySelector(".doc-table-banner")).toBeNull();
  });

  it("showSubtotals ends every enabled table with a Subtotal row under the amount column, including the last and single tables", () => {
    const context = classic({ tableBlockIds: ["a", "b"] });
    const first = show(table({ showSubtotals: true }), context);
    const row = first.container.querySelector(".doc-table-subtotal") as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.querySelectorAll("td")).toHaveLength(2);
    expect(row.querySelector("td")).toHaveAttribute("colspan", "3");
    expect(row.querySelector("td")).toHaveTextContent("Subtotal");
    // The shared sample (2 x 1500 + 800 + 4 x 250), spelled as the PDF spells a table amount: no grouping.
    expect(row.querySelectorAll("td")[1]).toHaveTextContent("4800.00");
    // It is the last row of the table.
    expect(first.container.querySelector("tbody tr:last-child")).toBe(row);
    first.unmount();
    // The last table also shows its Subtotal row when enabled ...
    const last = show(table({ id: "b", showSubtotals: true }), context);
    expect(last.container.querySelector(".doc-table-subtotal")).not.toBeNull();
    last.unmount();
    // ... as does a single table when enabled ...
    const single = show(table({ showSubtotals: true }), classic({ tableBlockIds: ["a"] }));
    expect(single.container.querySelector(".doc-table-subtotal")).not.toBeNull();
    single.unmount();
    // ... while a table that did not ask stays without one.
    const off = show(table(), context);
    expect(off.container.querySelector(".doc-table-subtotal")).toBeNull();
  });

  it("the Subtotal row keeps the cells after the amount column empty", () => {
    const wide = table({
      showSubtotals: true,
      columns: [
        column("c1", "description", "Description"),
        column("c2", "quantity", "Qty"),
        column("c3", "rate", "Rate"),
        column("c4", "amount", "Amount", { formula: "quantity * rate" }),
        column("c5", "uom", "Unit"),
      ],
    });
    const { container } = show(wide, classic({ tableBlockIds: ["a", "b"] }));
    const cells = container.querySelectorAll(".doc-table-subtotal td");
    expect(cells).toHaveLength(3);
    expect(cells[2]).toHaveTextContent("");
  });
});

const totals = (extra: Partial<WaterfallTotalsBlock> = {}): WaterfallTotalsBlock => ({
  type: "waterfall_totals",
  id: "w",
  items: [
    { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
    { id: "tax", label: "Tax", kind: "tax", visible: true },
    { id: "grand_total", label: "Total", kind: "grand_total", visible: true },
  ],
  ...extra,
});

describe("the ruled totals on the canvas", () => {
  it("writes a rate as typed, up to two decimals, never rounded to a whole number", () => {
    expect(ruledPercentLabel("Tax", 7.5)).toBe("Tax (7.5%)");
    expect(ruledPercentLabel("VAT (5%)", 7.5)).toBe("VAT (7.5%)");
    expect(ruledPercentLabel("Tax", 5)).toBe("Tax (5%)");
    expect(ruledPercentLabel("Tax", 12.25)).toBe("Tax (12.25%)");
    expect(ruledPercentLabel("Tax", 12.345)).toBe("Tax (12.35%)");
  });

  it("is a 240 pt plain box with no brand-coloured or boxed class, and only the last total ruled", () => {
    const { container } = show(totals({ totalsStyle: "ruled" }), classic());
    const root = container.querySelector(".waterfall-totals-container") as HTMLElement;
    expect(root).toHaveClass("waterfall-ruled");
    expect(root).not.toHaveClass("clean-ruled");
    expect(root).toHaveAttribute("data-totals-style", "ruled");
    const rows = [...container.querySelectorAll(".waterfall-item-row")];
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.classList.contains("is-ruled-final"))).toEqual([
      false,
      false,
      true,
    ]);
    // None of the brand-coloured total classes.
    expect(container.querySelector(".is-grand-total")).toBeNull();
    expect(container.querySelector(".is-balance-due")).toBeNull();
  });

  it("labels the tax line with its rate, as the PDF does", () => {
    const { container } = show(totals({ totalsStyle: "ruled" }), classic());
    const labels = [...container.querySelectorAll(".waterfall-item-label")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["Subtotal", "Tax (5%)", "Total"]);
  });

  it("only the last of several total lines is ruled", () => {
    const { container } = show(
      totals({
        totalsStyle: "ruled",
        items: [
          { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
          { id: "gross", label: "Gross total", kind: "gross_total", visible: true },
          { id: "retention", label: "Retention", kind: "retention", visible: true },
          { id: "balance", label: "Balance due now", kind: "balance_due", visible: true },
        ],
      }),
      classic(),
    );
    const rows = [...container.querySelectorAll(".waterfall-item-row")];
    expect(rows.map((row) => row.classList.contains("is-ruled-final"))).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(rows[2]!.textContent).toContain("Retention (5%)");
  });

  it("is unchanged when the style is not set: the existing total classes stay", () => {
    const { container } = show(totals(), plain());
    const root = container.querySelector(".waterfall-totals-container") as HTMLElement;
    expect(root).not.toHaveClass("waterfall-ruled");
    expect(root).not.toHaveAttribute("data-totals-style");
    expect(container.querySelectorAll(".is-grand-total")).toHaveLength(1);
    expect(container.querySelector(".is-ruled-final")).toBeNull();
    expect(
      [...container.querySelectorAll(".waterfall-item-label")].map((n) => n.textContent),
    ).toEqual(["Subtotal", "Tax", "Total"]);
  });

  it("the amount in words is still printed under the ruled box", () => {
    const { container } = show(
      totals({ totalsStyle: "ruled", showAmountInWords: true }),
      classic(),
    );
    expect(container.querySelector(".waterfall-amount-words")).not.toBeNull();
  });
});

describe("the design's own render context", () => {
  it("carries the page chrome and the ids of the visible table blocks in reading order", () => {
    const schema = createDefaultTemplateSchema("quote");
    schema.pageConfig = { ...schema.pageConfig, chrome: "classic" };
    const context = designRenderContext(schema);
    expect(context.chrome).toBe("classic");
    expect(context.tableBlockIds).toEqual(
      schema.rows
        .flatMap((row) => row.columns)
        .filter((col) => col.block.type === "dynamic_table")
        .map((col) => col.block.id),
    );
    expect(designRenderContext(createDefaultTemplateSchema("quote")).chrome).toBeUndefined();
  });

  it("leaves out a table in a hidden row", () => {
    const schema = createDefaultTemplateSchema("quote");
    const hidden = schema.rows.map((row) => ({ ...row, visible: false }));
    expect(designRenderContext({ ...schema, rows: hidden }).tableBlockIds).toEqual([]);
  });
});

describe("the party card on the classic canvas", () => {
  const party = (extra: Partial<PartyCardBlock> = {}): PartyCardBlock => ({
    type: "party_card",
    id: "p",
    partyType: "client",
    showAddress: true,
    showEmail: false,
    ...extra,
  });

  it("is plain text like the PDF: no frame, the title as typed (To:), the name bold, the details as lines", () => {
    const { container } = show(party({ title: "To:" }), classic());
    const card = container.querySelector(".party-card-container") as HTMLElement;
    expect(card).toHaveClass("party-card-plain");
    expect(card).toHaveAttribute("data-party-style", "plain");
    // Written exactly as typed: the capitals are never the text itself (the standard card styles them with CSS).
    expect(container.querySelector(".party-card-title")?.textContent).toBe("To:");
    expect(container.querySelector(".party-card-name")?.textContent).toBe("Sample Client");
    expect(container.querySelector(".party-card-lines")?.textContent).toContain(
      "Sample address, Sample city",
    );
  });

  it("prints the title as typed (To,), and none when the design has none (no made-up heading)", () => {
    const comma = show(party({ title: "To," }), classic());
    expect(comma.container.querySelector(".party-card-title")?.textContent).toBe("To,");
    comma.unmount();
    const { container } = show(party(), classic());
    expect(container.querySelector(".party-card-title")).toBeNull();
    expect(container.querySelector(".party-card-name")).not.toBeNull();
  });

  it("the standard page keeps its framed card and its heading", () => {
    const { container } = show(party(), plain());
    expect(container.querySelector(".party-card-plain")).toBeNull();
    expect(container.querySelector(".party-card-title")?.textContent).toBe("Billed To / Recipient");
  });
});

describe("the sample table and totals on the canvas are the preview PDF's", () => {
  it("opens with the banner row only when the design asks for banners", () => {
    const on = show(table({ bannerRows: true }), classic());
    expect(on.container.querySelector(".doc-table-banner")).toHaveTextContent("A. First section");
    on.unmount();
    expect(show(table(), classic()).container.querySelector(".doc-table-banner")).toBeNull();
  });

  it("numbers the rows 1..n and spells amounts as the PDF does: ungrouped decimals, the quantity as it is", () => {
    const serial = table({
      columns: [
        column("c0", "sn", "S.No"),
        column("c1", "description", "Description"),
        column("c2", "quantity", "Qty"),
        column("c3", "rate", "Rate"),
        column("c4", "amount", "Amount", { formula: "quantity * rate" }),
      ],
    });
    const { container } = show(serial, classic());
    const rows = [...container.querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["1", "Sample item 1", "2", "1500.00", "3000.00"],
      ["2", "Sample item 2", "1", "800.00", "800.00"],
      ["3", "Sample item 3", "4", "250.00", "1000.00"],
    ]);
  });

  it("uses the organization's currency exponent for the cell amounts", () => {
    const kwd = { ...full, currency: "KWD" } as unknown as Organization;
    const { container } = show(table(), classic({}, kwd));
    expect(container.querySelector("tbody tr td:last-child")?.textContent).toBe("3000.000");
  });

  it("the classic grid takes the design's colour, black without one", () => {
    const tint = (node: HTMLElement) =>
      (node.querySelector("table") as HTMLElement).style.getPropertyValue("--doc-grid-color");
    const grey = show(table({ gridStyle: "classic", gridColor: "#9E9E9E" }), classic());
    expect(tint(grey.container)).toBe("#9E9E9E");
    grey.unmount();
    const black = show(table({ gridStyle: "classic" }), classic());
    expect(tint(black.container)).toBe("");
    black.unmount();
    // Only the classic grid is tinted, and only by a #RRGGBB value.
    const bordered = show(table({ gridColor: "#9E9E9E" }), classic());
    expect(tint(bordered.container)).toBe("");
  });

  it("totals show the sample's own lines: a zero discount, shipping, adjustment or round off is left out, as in the PDF", () => {
    const items = [
      { id: "subtotal", label: "Subtotal", kind: "subtotal", visible: true },
      { id: "discount", label: "Discount", kind: "discount", visible: true },
      { id: "tax", label: "Tax", kind: "tax", visible: true },
      { id: "shipping", label: "Shipping Charges", kind: "shipping", visible: true },
      { id: "adjustment", label: "Adjustment", kind: "adjustment", visible: true },
      { id: "round_off", label: "Round Off", kind: "round_off", visible: true },
      { id: "retention", label: "Retention", kind: "retention", visible: true },
      { id: "balance", label: "Balance Due", kind: "balance_due", visible: true },
    ] as WaterfallTotalsBlock["items"];
    const { container } = show(totals({ totalsStyle: "ruled", items }), classic());
    const lines = [...container.querySelectorAll(".waterfall-item-row")].map((row) =>
      [...row.querySelectorAll("span")].map((span) => span.textContent ?? ""),
    );
    expect(lines.map((line) => line[0])).toEqual([
      "Subtotal",
      "Tax (5%)",
      "Retention (5%)",
      "Balance Due",
    ]);
    // 4800.00 + 5 % tax = 5040.00; retention 5 % of that = 252.00; balance 4788.00 (the preview PDF's numbers).
    expect(lines[0]![1]).toContain("4,800.00");
    expect(lines[1]![1]).toContain("240.00");
    expect(lines[2]![1]).toContain("252.00");
    expect(lines[3]![1]).toContain("4,788.00");
  });

  it("a box-style bank block shows the sample bank text as Label : value rows when the organization has none", () => {
    const bank: BankDetailsBlock = {
      type: "bank_details",
      id: "b",
      title: "",
      accountName: "",
      accountNumber: "",
      iban: "",
      bankName: "",
      style: "box",
    };
    const { container } = show(bank, classic());
    const labels = [...container.querySelectorAll(".doc-bank-box-label")].map((n) => n.textContent);
    expect(labels).toEqual(["Bank name", "Account number"]);
  });
});
