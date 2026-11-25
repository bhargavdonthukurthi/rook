/* eslint-disable local/feature-policy -- the tests set user-chosen document colours (user data, not theme colours) */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PageSheet } from "./page-sheet";
import { ptToMm } from "./classic-metrics";
import { sheetSizeMm } from "./sheet-metrics";
import { AtomicBlockRenderer } from "./atomic-blocks";
import {
  createDefaultTemplateSchema,
  type PageConfig,
  type TemplateLayoutSchema,
} from "../types/template-schema";

// What the editor sheet shows of the page controls: the paper, the margins per side, the page fill and frame, the classic
// foot's page label, and the page break block.

const sheet = (page: Partial<PageConfig>): TemplateLayoutSchema => {
  const base = createDefaultTemplateSchema("quote");
  return { ...base, pageConfig: { ...base.pageConfig, ...page } };
};
const draw = (schema: TemplateLayoutSchema) =>
  render(
    <MemoryRouter>
      <PageSheet schema={schema}>
        <p>content</p>
      </PageSheet>
    </MemoryRouter>,
  );

describe("paper size on the sheet", () => {
  it("draws every paper at its size, landscape on its side", () => {
    expect(sheetSizeMm({ size: "A4", orientation: "portrait", paperSize: "a5" })).toEqual({ width: 148, height: 210 });
    expect(sheetSizeMm({ size: "A4", orientation: "portrait", paperSize: "a3" })).toEqual({ width: 297, height: 420 });
    expect(sheetSizeMm({ size: "A4", orientation: "portrait", paperSize: "legal" })).toEqual({
      width: 215.9,
      height: 355.6,
    });
    expect(sheetSizeMm({ size: "A4", orientation: "landscape", paperSize: "a5" })).toEqual({ width: 210, height: 148 });
    expect(sheetSizeMm({ size: "LETTER", orientation: "portrait" })).toEqual({ width: 215.9, height: 279.4 });
  });

  it("the sheet takes paperSize over size", () => {
    draw(sheet({ paperSize: "a5", orientation: "landscape" }));
    const page = screen.getByTestId("page-sheet");
    expect(page.style.width).toBe("210mm");
    expect(page.style.minHeight).toBe("148mm");
  });

  it("a design with no paperSize keeps its A4 or Letter sheet", () => {
    draw(sheet({ size: "LETTER" }));
    expect(screen.getByTestId("page-sheet").style.width).toBe("215.9mm");
  });
});

describe("margins on the sheet", () => {
  it("each side is its own padding and its own guide", () => {
    draw(sheet({ marginsMm: { top: 20, right: 40, bottom: 18, left: 10 } }));
    const page = screen.getByTestId("page-sheet");
    expect(page.style.paddingTop).toBe("20mm");
    expect(page.style.paddingRight).toBe("40mm");
    expect(page.style.paddingBottom).toBe("18mm");
    expect(page.style.paddingLeft).toBe("10mm");
  });
});

describe("page fill and frame on the sheet", () => {
  it("carries neither without the settings", () => {
    draw(sheet({}));
    const page = screen.getByTestId("page-sheet");
    expect(page).not.toHaveAttribute("data-page-fill");
    expect(page.style.getPropertyValue("--doc-sheet-fill")).toBe("");
    expect(screen.queryByTestId("page-frame")).toBeNull();
  });

  it("shows the fill as a custom property the sheet's CSS reads", () => {
    draw(sheet({ pageBackground: "#FFF8E7" }));
    const page = screen.getByTestId("page-sheet");
    expect(page).toHaveAttribute("data-page-fill");
    expect(page.style.getPropertyValue("--doc-sheet-fill")).toBe("#FFF8E7");
  });

  it("draws the frame inset from the sheet edge, at its width", () => {
    draw(sheet({ pageBorder: { widthPt: 2, color: "#112233", insetMm: 8 } }));
    const frame = screen.getByTestId("page-frame");
    expect(frame.style.top).toBe("8mm");
    expect(frame.style.left).toBe("8mm");
    expect(frame.style.width).toBe("194mm");
    expect(frame.style.height).toBe("281mm");
    expect(frame.style.borderWidth).toBe("2pt");
    expect(screen.getByTestId("page-sheet").style.getPropertyValue("--doc-frame-color")).toBe("#112233");
    expect(frame).toHaveAttribute("aria-hidden", "true");
  });
});

describe("classic foot label on the sheet", () => {
  const label = () => document.querySelector(".doc-classic-foot-page") as HTMLElement | null;

  it("keeps Page 1 of 1 at the right by default", () => {
    draw(sheet({ chrome: "classic" }));
    expect(label()).toHaveTextContent("Page 1 of 1");
    expect(label()!.style.right).not.toBe("");
  });

  it("follows the position and the format", () => {
    draw(sheet({ chrome: "classic", pageNumbers: "footer_left", pageNumberFormat: "page_only" }));
    expect(label()).toHaveTextContent(/^Page 1$/);
    // At the left margin, as the PDF puts it: the Flutter page's 30 pt.
    expect(parseFloat(label()!.style.left)).toBeCloseTo(ptToMm(30), 3);
  });

  it("centres the label, and none removes it", () => {
    const { unmount } = draw(sheet({ chrome: "classic", pageNumbers: "footer_center" }));
    expect(label()!.style.left).toBe("50%");
    unmount();
    draw(sheet({ chrome: "classic", pageNumbers: "none" }));
    expect(label()).toBeNull();
  });
});

describe("page break block on the canvas", () => {
  it("draws a dashed line labelled Page break", () => {
    render(
      <AtomicBlockRenderer
        block={{ type: "page_break", id: "b" }}
        context={{ brand: createDefaultTemplateSchema("quote").brandConfig, sampleMode: true }}
      />,
    );
    expect(screen.getByRole("separator", { name: "Page break" })).toHaveTextContent("Page break");
  });

  it("says the condition when the break is conditional", () => {
    render(
      <AtomicBlockRenderer
        block={{ type: "page_break", id: "b", minRemainingMm: 40 }}
        context={{ brand: createDefaultTemplateSchema("quote").brandConfig, sampleMode: true }}
      />,
    );
    expect(screen.getByRole("separator", { name: "Page break" })).toHaveTextContent(
      "Page break (only if less than 40 mm is left)",
    );
  });
});
