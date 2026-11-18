/* eslint-disable local/feature-policy -- the tests set user-chosen document colours (user data, not theme colours) */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PageSheet } from "./page-sheet";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  fitScale,
  mmToPx,
  sheetSizeMm,
} from "./sheet-metrics";
import { createDefaultTemplateSchema } from "../types/template-schema";

const schema = () => createDefaultTemplateSchema("quote");

describe("sheet metrics", () => {
  it("knows the paper sizes and turns them on their side for landscape", () => {
    expect(sheetSizeMm({ size: "A4", orientation: "portrait" })).toEqual({
      width: 210,
      height: 297,
    });
    expect(sheetSizeMm({ size: "A4", orientation: "landscape" })).toEqual({
      width: 297,
      height: 210,
    });
    expect(sheetSizeMm({ size: "LETTER", orientation: "portrait" })).toEqual({
      width: 215.9,
      height: 279.4,
    });
  });

  it("fits a sheet to the available width and keeps the zoom in range", () => {
    // 210 mm is about 793.7 px.
    expect(fitScale(210, mmToPx(210))).toBe(1);
    expect(fitScale(210, mmToPx(210) / 2)).toBeCloseTo(0.5, 2);
    expect(fitScale(210, 100000)).toBe(MAX_ZOOM);
    expect(fitScale(210, 10)).toBe(MIN_ZOOM);
    // Nothing measured yet (or no layout): 100%.
    expect(fitScale(210, 0)).toBe(1);
    expect(clampZoom(7)).toBe(MAX_ZOOM);
    expect(clampZoom(0.1)).toBe(MIN_ZOOM);
  });

  it("a fitted sheet is never wider than the space it was fitted to", () => {
    for (const width of [300, 417, 640, 777, 1000]) {
      const scale = fitScale(210, width);
      if (scale > MIN_ZOOM && scale < MAX_ZOOM)
        expect(mmToPx(210) * scale).toBeLessThanOrEqual(width);
    }
  });
});

describe("page sheet", () => {
  it("draws A4 portrait at 210 x 297 mm with the margins as padding", () => {
    render(
      <PageSheet schema={schema()} mode="edit">
        <p>content</p>
      </PageSheet>,
    );
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet).toHaveClass("canvas-a4-sheet");
    expect(sheet).toHaveAttribute("data-page-size", "A4");
    expect(sheet).toHaveAttribute("data-orientation", "portrait");
    // jsdom keeps the inline style as written; the computed style would turn millimetres into pixels.
    expect(sheet.style.width).toBe("210mm");
    expect(sheet.style.minHeight).toBe("297mm");
    expect(sheet.style.paddingTop).toBe("15mm");
    expect(sheet.style.paddingRight).toBe("15mm");
    expect(sheet.style.paddingBottom).toBe("15mm");
    expect(sheet.style.paddingLeft).toBe("15mm");
  });

  it("follows orientation, page size, margins, font and base size", () => {
    const next = schema();
    next.pageConfig = {
      ...next.pageConfig,
      size: "LETTER",
      orientation: "landscape",
      marginsMm: { top: 10, right: 20, bottom: 30, left: 40 },
      fontFamilyEn: "Roboto",
      baseFontSizePt: 11,
    };
    render(
      <PageSheet schema={next} mode="edit">
        <p>content</p>
      </PageSheet>,
    );
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet).toHaveAttribute("data-orientation", "landscape");
    expect(sheet.style.width).toBe("279.4mm");
    expect(sheet.style.minHeight).toBe("215.9mm");
    expect(sheet.style.paddingTop).toBe("10mm");
    expect(sheet.style.paddingRight).toBe("20mm");
    expect(sheet.style.paddingBottom).toBe("30mm");
    expect(sheet.style.paddingLeft).toBe("40mm");
    expect(sheet.style.fontSize).toBe("11pt");
    expect(sheet.style.fontFamily).toContain("Roboto");
    const guides = screen.getByTestId("margin-guides");
    expect(guides.style.top).toBe("10mm");
    expect(guides.style.right).toBe("20mm");
    expect(guides.style.bottom).toBe("30mm");
    expect(guides.style.left).toBe("40mm");
  });

  it("carries the brand colours as custom properties", () => {
    const next = schema();
    next.brandConfig = {
      ...next.brandConfig,
      accentColor: "#112233",
      secondaryTintColor: "#EEF2FF",
    };
    render(
      <PageSheet schema={next} mode="view">
        <p>content</p>
      </PageSheet>,
    );
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet.style.getPropertyValue("--doc-accent-color")).toBe("#112233");
    expect(sheet.style.getPropertyValue("--doc-tint-color")).toBe("#EEF2FF");
  });

  it("scales the whole sheet and reserves exactly the scaled space around it", () => {
    render(
      <PageSheet schema={schema()} scale={0.5} mode="edit">
        <p>content</p>
      </PageSheet>,
    );
    const frame = screen.getByTestId("page-sheet-frame");
    expect(frame.style.width).toBe(`${mmToPx(210) * 0.5}px`);
    expect(frame.style.height).toBe(`${mmToPx(297) * 0.5}px`);
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet.style.transform).toBe("scale(0.5)");
    expect(sheet.style.transformOrigin).toBe("top left");
  });

  it("view mode has no margin guides", () => {
    render(
      <PageSheet schema={schema()} mode="view">
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.queryByTestId("margin-guides")).toBeNull();
  });

  it("draws the watermark only when it is on and has text or an image", () => {
    const next = schema();
    next.pageConfig = {
      ...next.pageConfig,
      watermark: { enabled: true, text: "DRAFT", opacityPct: 12 },
    };
    const { container, rerender } = render(
      <PageSheet schema={next} mode="edit">
        <p>content</p>
      </PageSheet>,
    );
    const overlay = container.querySelector(".doc-watermark-overlay");
    expect(overlay).toHaveTextContent("DRAFT");
    expect(overlay).toHaveStyle({ opacity: "0.12" });
    rerender(
      <PageSheet
        schema={{
          ...next,
          pageConfig: {
            ...next.pageConfig,
            watermark: { enabled: false, text: "DRAFT", opacityPct: 12 },
          },
        }}
        mode="edit"
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(container.querySelector(".doc-watermark-overlay")).toBeNull();
  });
});
