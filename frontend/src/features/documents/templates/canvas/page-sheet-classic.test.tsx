import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PageSheet } from "./page-sheet";
import { CLASSIC_PAGE_PT, ptToMm } from "./classic-metrics";
import { mmToPx } from "./sheet-metrics";
import {
  useLetterheadBackdrop,
  type LetterheadBackdrop,
} from "./use-letterhead-backdrop";
import {
  createDefaultTemplateSchema,
  type CompanyHeaderBlock,
  type LayoutGridRow,
  type TemplateLayoutSchema,
} from "../types/template-schema";

vi.mock("./use-letterhead-backdrop", () => ({
  useLetterheadBackdrop: vi.fn(),
}));
const backdrop = vi.mocked(useLetterheadBackdrop);
const ready: LetterheadBackdrop = { url: "blob:lh", status: "ready" };

const org = {
  id: 21,
  name: "Alpha Trading LLC",
  name_arabic: "ألفا للتجارة",
  phone: "+971 4 000 0000",
  email: "hello@alpha.test",
  address: "Dubai, UAE",
  letterhead_url: "https://files.test/lh.png",
};

const headerRow = (
  settings?: CompanyHeaderBlock["settings"],
): LayoutGridRow => ({
  id: "r-header",
  visible: true,
  columns: [
    {
      id: "c-header",
      widthPct: 100,
      block: {
        type: "company_header",
        id: "hdr",
        ...(settings ? { settings } : {}),
      },
    },
  ],
});

const classicSchema = (
  options: {
    header?: CompanyHeaderBlock["settings"] | false;
    page?: Record<string, unknown>;
  } = {},
): TemplateLayoutSchema => {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    pageConfig: { ...base.pageConfig, chrome: "classic", ...options.page },
    rows:
      options.header === false
        ? []
        : [headerRow(options.header === undefined ? undefined : options.header)],
  };
};

const nativeHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
const nativeWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");

/** jsdom has no layout: report a sheet as tall as `height` pixels. */
function stubSheetHeight(height: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        this.callback();
      }
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => height,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 794,
  });
}

const sheet = (
  schema: TemplateLayoutSchema,
  extra: Partial<React.ComponentProps<typeof PageSheet>> = {},
) =>
  render(
    <MemoryRouter>
      <PageSheet schema={schema} mode="edit" organization={org} {...extra}>
        <p>content</p>
      </PageSheet>
    </MemoryRouter>,
  );

beforeEach(() => backdrop.mockReturnValue({ url: null, status: "idle" }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // Put jsdom's own (layout-less) sizes back: later tests measure the sheet too.
  if (nativeHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", nativeHeight);
  if (nativeWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", nativeWidth);
});

describe("the classic page sheet", () => {
  it("keeps the PDF's page: 30 side, 120 top (the header fills it), 60 bottom", () => {
    sheet(classicSchema());
    const page = screen.getByTestId("page-sheet");
    expect(page).toHaveAttribute("data-chrome", "classic");
    // The header is the first row and starts 20 pt from the top; the margin it fills is the 120 pt the PDF reserves.
    expect(page.style.paddingTop).toBe(`${ptToMm(20)}mm`);
    expect(page.style.paddingLeft).toBe(`${ptToMm(CLASSIC_PAGE_PT.margin)}mm`);
    expect(page.style.paddingRight).toBe(`${ptToMm(CLASSIC_PAGE_PT.margin)}mm`);
    expect(page.style.paddingBottom).toBe(`${ptToMm(CLASSIC_PAGE_PT.bottom)}mm`);
    expect(page.style.getPropertyValue("--doc-classic-body-top")).toBe(
      `${ptToMm(CLASSIC_PAGE_PT.top)}mm`,
    );
    expect(page.style.getPropertyValue("--doc-classic-side")).toBe(
      `${ptToMm(CLASSIC_PAGE_PT.margin)}mm`,
    );
    // The margin guides show the PDF's numbers.
    const guides = screen.getByTestId("margin-guides");
    expect(guides.style.top).toBe(`${ptToMm(CLASSIC_PAGE_PT.top)}mm`);
    expect(guides.style.bottom).toBe(`${ptToMm(CLASSIC_PAGE_PT.bottom)}mm`);
    expect(guides.style.left).toBe(`${ptToMm(CLASSIC_PAGE_PT.margin)}mm`);
  });

  it("starts the body at the top margin when no row holds the header, which is then drawn over the margin", () => {
    sheet(classicSchema({ header: false }));
    expect(screen.getByTestId("page-sheet").style.paddingTop).toBe(
      `${ptToMm(CLASSIC_PAGE_PT.top)}mm`,
    );
    const repeats = screen.getAllByTestId("classic-header-repeat");
    expect(repeats).toHaveLength(1);
    expect(parseFloat(repeats[0]!.style.top)).toBeCloseTo(ptToMm(20), 3);
    expect(repeats[0]).toHaveAttribute("aria-hidden", "true");
    expect(within(repeats[0]!).getByText("Alpha Trading LLC")).toBeInTheDocument();
  });

  it("a standard-look header starts at the top margin, like the PDF's", () => {
    sheet(classicSchema({ header: { headerStyle: "standard" } }));
    expect(screen.getByTestId("page-sheet").style.paddingTop).toBe(
      `${ptToMm(CLASSIC_PAGE_PT.top)}mm`,
    );
  });

  it("a margin the design chose wins over the Flutter page, as in the PDF", () => {
    sheet(
      classicSchema({
        page: { marginsMm: { top: 25, right: 20, bottom: 18, left: 20 } },
      }),
    );
    const page = screen.getByTestId("page-sheet");
    expect(page.style.paddingBottom).toBe("18mm");
    expect(page.style.paddingLeft).toBe("20mm");
    expect(page.style.getPropertyValue("--doc-classic-body-top")).toBe("25mm");
  });

  it("reads the margins side by side like the PDF: a chosen top leaves the other sides on the Flutter page", () => {
    sheet(
      classicSchema({
        page: { marginsMm: { top: 40, right: 15, bottom: 15, left: 15 } },
      }),
    );
    const page = screen.getByTestId("page-sheet");
    expect(page.style.getPropertyValue("--doc-classic-body-top")).toBe("40mm");
    expect(page.style.paddingLeft).toBe(`${ptToMm(CLASSIC_PAGE_PT.margin)}mm`);
    expect(page.style.paddingRight).toBe(`${ptToMm(CLASSIC_PAGE_PT.margin)}mm`);
    expect(page.style.paddingBottom).toBe(`${ptToMm(CLASSIC_PAGE_PT.bottom)}mm`);
  });

  it("a chosen bottom or side margin moves that side only", () => {
    sheet(
      classicSchema({
        page: { marginsMm: { top: 15, right: 15, bottom: 30, left: 22 } },
      }),
    );
    const page = screen.getByTestId("page-sheet");
    expect(page.style.getPropertyValue("--doc-classic-body-top")).toBe(
      `${ptToMm(CLASSIC_PAGE_PT.top)}mm`,
    );
    expect(page.style.paddingBottom).toBe("30mm");
    expect(page.style.paddingLeft).toBe("22mm");
    expect(page.style.paddingRight).toBe(`${ptToMm(CLASSIC_PAGE_PT.margin)}mm`);
  });

  it("draws the foot on the page: brand-rule contact line from the organization, and Page X of Y", () => {
    sheet(classicSchema());
    const foot = screen.getByTestId("classic-footer");
    expect(foot).toHaveAttribute("aria-hidden", "true");
    // The foot sits at the bottom of its own page (the sheet is a whole page tall), not at the end of the content.
    expect(foot.style.top).toBe(`${297 - ptToMm(60)}mm`);
    expect(foot.style.height).toBe(`${ptToMm(CLASSIC_PAGE_PT.bottom)}mm`);
    expect(foot.querySelector(".doc-classic-foot-contact")).toHaveTextContent(
      "Phone : +971 4 000 0000 • Email: hello@alpha.test • Dubai, UAE",
    );
    const label = foot.querySelector(".doc-classic-foot-page") as HTMLElement;
    expect(label).toHaveTextContent("Page 1 of 1");
    // Right aligned at the side margin: the foot is 20 pt in from the page edge, the margin 30 pt.
    expect(parseFloat(label.style.right)).toBeCloseTo(ptToMm(10), 3);
  });

  it("leaves the contact line out when the organization has none, or the header's contact details are off", () => {
    const { unmount } = render(
      <MemoryRouter>
        <PageSheet
          schema={classicSchema()}
          organization={{ id: 21 }}
        >
          <p>content</p>
        </PageSheet>
      </MemoryRouter>,
    );
    expect(document.querySelector(".doc-classic-foot-contact")).toBeNull();
    // The page label stays.
    expect(screen.getByTestId("classic-footer")).toHaveTextContent("Page 1 of 1");
    unmount();
    sheet(classicSchema({ header: { showContactDetails: false } }));
    expect(document.querySelector(".doc-classic-foot-contact")).toBeNull();
  });

  it("repeats a ghosted header and a foot on every page, and marks the page boundaries and reserved bands", () => {
    // Two and a half pages of content.
    stubSheetHeight(mmToPx(297) * 2.5);
    sheet(classicSchema());
    // Page boundaries.
    const lines = screen.getAllByTestId("page-boundary");
    expect(lines.map((line) => line.style.top)).toEqual(["297mm", "594mm"]);
    // The header is the first row on page 1 and is repeated, hidden from assistive tech, on pages 2 and 3.
    const repeats = screen.getAllByTestId("classic-header-repeat");
    expect(repeats).toHaveLength(2);
    expect(repeats.map((node) => parseFloat(node.style.top))).toEqual([
      expect.closeTo(297 + ptToMm(20), 3),
      expect.closeTo(594 + ptToMm(20), 3),
    ]);
    for (const node of repeats) {
      expect(node).toHaveAttribute("aria-hidden", "true");
      expect(within(node).getByTestId("company-header-repeat")).toBeInTheDocument();
    }
    // The one live header is the one in the page's content: the repeats are not exposed as another one.
    expect(screen.queryAllByTestId("company-header")).toHaveLength(0);
    // A foot on each page, each at the bottom of ITS page (the sheet is three whole pages tall).
    const feet = screen.getAllByTestId("classic-footer");
    expect(feet.map((foot) => foot.textContent)).toEqual([
      expect.stringContaining("Page 1 of 3"),
      expect.stringContaining("Page 2 of 3"),
      expect.stringContaining("Page 3 of 3"),
    ]);
    expect(feet[0]!.style.top).toBe(`${297 - ptToMm(60)}mm`);
    expect(feet[1]!.style.top).toBe(`${594 - ptToMm(60)}mm`);
    expect(feet[2]!.style.top).toBe(`${891 - ptToMm(60)}mm`);
    expect(feet.every((foot) => foot.style.bottom === "")).toBe(true);
    expect(screen.getByTestId("page-sheet").style.minHeight).toBe("891mm");
    // The space the PDF keeps clear: 120 pt at the top of pages 2 and 3, 60 pt at the end of pages 1 and 2.
    const bands = screen.getAllByTestId("reserved-band");
    const tops = bands.filter((band) => band.dataset.edge === "top");
    const bottoms = bands.filter((band) => band.dataset.edge === "bottom");
    expect(tops.map((band) => band.style.top)).toEqual(["297mm", "594mm"]);
    expect(tops.every((band) => band.style.height === `${ptToMm(120)}mm`)).toBe(true);
    expect(bottoms.every((band) => band.style.height === `${ptToMm(60)}mm`)).toBe(true);
    // Every page of the whole-page sheet ends with its band, the last one too.
    expect(bottoms).toHaveLength(3);
    expect(bottoms.map((band) => band.style.top)).toEqual([
      `${297 - ptToMm(60)}mm`,
      `${594 - ptToMm(60)}mm`,
      `${891 - ptToMm(60)}mm`,
    ]);
    // Not a letterhead: the bands carry no letterhead wording.
    expect(screen.queryByText(/letterhead/i)).toBeNull();
  });

  it("a little over one page gives two pages whose feet sit one page apart, not stacked", () => {
    stubSheetHeight(mmToPx(297) * 1.05);
    sheet(classicSchema());
    const feet = screen.getAllByTestId("classic-footer");
    expect(feet).toHaveLength(2);
    const tops = feet.map((foot) => parseFloat(foot.style.top));
    expect(tops[0]).toBeCloseTo(297 - ptToMm(60), 3);
    expect(tops[1]).toBeCloseTo(594 - ptToMm(60), 3);
    expect(tops[1]! - tops[0]!).toBeCloseTo(297, 3);
  });

  it("the page count follows the content, not the sheet's own whole-page height (the sheet can shrink again)", () => {
    // The sheet is already three pages tall (its min-height) but its content is only just over one page.
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("studio-sheet-content")
          ? mmToPx(297) * 1.05
          : mmToPx(297) * 3;
      },
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: () => void) {}
        observe() {
          this.callback();
        }
        disconnect() {}
      },
    );
    sheet(classicSchema());
    expect(screen.getAllByTestId("classic-footer")).toHaveLength(2);
    expect(screen.getByTestId("page-sheet").style.minHeight).toBe("594mm");
  });

  it("repeats the header on every page, the first included, when no row holds it", () => {
    stubSheetHeight(mmToPx(297) * 1.5);
    sheet(classicSchema({ header: false }));
    expect(screen.getAllByTestId("classic-header-repeat")).toHaveLength(2);
  });

  it("prints no header and no contact line over a letterhead, as the PDF does; the page label stays", () => {
    backdrop.mockReturnValue(ready);
    stubSheetHeight(mmToPx(297) * 1.5);
    sheet(classicSchema(), { pdfLayout: "letterhead" });
    expect(screen.queryAllByTestId("classic-header-repeat")).toHaveLength(0);
    expect(document.querySelector(".doc-classic-foot-contact")).toBeNull();
    expect(screen.getAllByTestId("classic-footer")).toHaveLength(2);
    // The letterhead's own top (105 pt), not the 120 pt of the drawn header.
    const page = screen.getByTestId("page-sheet");
    expect(page.style.paddingTop).toBe(`${ptToMm(CLASSIC_PAGE_PT.topLetterhead)}mm`);
    // The letterhead wording is on its bands.
    expect(screen.getAllByText(/Kept clear in the PDF for the letterhead/).length).toBeGreaterThan(0);
  });

  it("prints the header over the letterhead when the design says so", () => {
    backdrop.mockReturnValue(ready);
    sheet(classicSchema({ page: { headerOnLetterhead: "print" } }), {
      pdfLayout: "letterhead",
    });
    expect(document.querySelector(".doc-classic-foot-contact")).not.toBeNull();
  });
});

describe("the standard page sheet is untouched by the classic code", () => {
  it("has no foot, no repeated header and no page boundary, however tall the content", () => {
    stubSheetHeight(mmToPx(297) * 2.5);
    const standard = { ...classicSchema(), pageConfig: { ...classicSchema().pageConfig, chrome: "standard" as const } };
    sheet(standard);
    const page = screen.getByTestId("page-sheet");
    expect(page).not.toHaveAttribute("data-chrome");
    expect(page.style.getPropertyValue("--doc-classic-body-top")).toBe("");
    expect(page.style.paddingTop).toBe("15mm");
    expect(screen.queryByTestId("classic-footer")).toBeNull();
    expect(screen.queryByTestId("classic-header-repeat")).toBeNull();
    expect(screen.queryByTestId("page-boundary")).toBeNull();
    expect(screen.queryByTestId("reserved-band")).toBeNull();
  });
});
