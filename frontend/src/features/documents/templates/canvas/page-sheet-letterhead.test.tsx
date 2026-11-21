import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PageSheet } from "./page-sheet";
import { mmToPx } from "./sheet-metrics";
import {
  useLetterheadBackdrop,
  type LetterheadBackdrop,
} from "./use-letterhead-backdrop";
import { createDefaultTemplateSchema } from "../types/template-schema";

vi.mock("./use-letterhead-backdrop", () => ({
  useLetterheadBackdrop: vi.fn(),
}));
const backdrop = vi.mocked(useLetterheadBackdrop);

const org = { id: 21, letterhead_url: "https://files.test/lh.png" };
const schema = (overrides: Record<string, unknown> = {}) => {
  const base = createDefaultTemplateSchema("quote");
  return {
    ...base,
    pageConfig: { ...base.pageConfig, ...overrides },
  };
};
const ready: LetterheadBackdrop = { url: "blob:lh", status: "ready" };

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

beforeEach(() => backdrop.mockReturnValue({ url: null, status: "idle" }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
});

describe("the letterhead behind the sheet", () => {
  it("asks for no letterhead, and draws nothing of it, on a plain page", () => {
    render(
      <PageSheet schema={schema()} mode="edit" organization={org}>
        <p>content</p>
      </PageSheet>,
    );
    expect(backdrop).toHaveBeenLastCalledWith(org, false);
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet.style.backgroundImage).toBe("");
    expect(sheet).not.toHaveAttribute("data-letterhead");
    expect(screen.queryByTestId("page-boundary")).toBeNull();
    expect(screen.queryByTestId("letterhead-note")).toBeNull();
  });

  it("draws the letterhead as the sheet's background, stretched to one page and repeated down the pages", () => {
    backdrop.mockReturnValue(ready);
    render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(backdrop).toHaveBeenLastCalledWith(org, true);
    const sheet = screen.getByTestId("page-sheet");
    expect(sheet.style.backgroundImage).toContain("blob:lh");
    expect(sheet.style.backgroundSize).toBe("100% 297mm");
    expect(sheet.style.backgroundRepeat).toBe("repeat-y");
    expect(sheet).toHaveAttribute("data-letterhead", "ready");
  });

  it("follows the document's page layout and the organization's default layout, like the PDF", () => {
    backdrop.mockReturnValue(ready);
    const { rerender } = render(
      <PageSheet schema={schema()} organization={org} pdfLayout="letterhead">
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.getByTestId("page-sheet").style.backgroundImage).toContain(
      "blob:lh",
    );
    // No layout of its own: the organization's default applies.
    rerender(
      <PageSheet
        schema={schema()}
        organization={{ ...org, default_pdf_template: "letterhead" }}
        pdfLayout={null}
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.getByTestId("page-sheet").style.backgroundImage).toContain(
      "blob:lh",
    );
    // A layout of its own wins over the default.
    rerender(
      <PageSheet
        schema={schema()}
        organization={{ ...org, default_pdf_template: "letterhead" }}
        pdfLayout="modern"
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.getByTestId("page-sheet").style.backgroundImage).toBe("");
  });

  it("keeps the letterhead's reserved space, as the PDF does: margins can only widen it", () => {
    backdrop.mockReturnValue(ready);
    render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    const sheet = screen.getByTestId("page-sheet");
    // 105 pt, 60 pt and 30 pt in millimetres, against the default 15 mm margins.
    expect(parseFloat(sheet.style.paddingTop)).toBeCloseTo(37.04, 1);
    expect(parseFloat(sheet.style.paddingBottom)).toBeCloseTo(21.17, 1);
    // 15 mm is larger than 10.58 mm, so the side margins stay as set.
    expect(sheet.style.paddingLeft).toBe("15mm");
    expect(sheet.style.paddingRight).toBe("15mm");
  });

  it("widens a side margin that is narrower than the letterhead's own", () => {
    backdrop.mockReturnValue(ready);
    const narrow = schema({
      isPreprintedLetterhead: true,
      marginsMm: { top: 5, right: 5, bottom: 5, left: 5 },
    });
    render(
      <PageSheet schema={narrow} mode="edit" organization={org}>
        <p>content</p>
      </PageSheet>,
    );
    const sheet = screen.getByTestId("page-sheet");
    expect(parseFloat(sheet.style.paddingLeft)).toBeCloseTo(10.58, 1);
    expect(parseFloat(sheet.style.paddingRight)).toBeCloseTo(10.58, 1);
    // Without the picture (still loading, missing or failed) the margins are the design's own.
    cleanup();
    backdrop.mockReturnValue({ url: null, status: "loading" });
    render(
      <PageSheet schema={narrow} mode="edit" organization={org}>
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.getByTestId("page-sheet").style.paddingLeft).toBe("5mm");
  });

  it("never sits in front of the content or takes the pointer", () => {
    backdrop.mockReturnValue(ready);
    render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>block</p>
      </PageSheet>,
    );
    // It is the sheet's own background, not a layer: there is nothing to intercept a click.
    expect(document.querySelector("img[src='blob:lh']")).toBeNull();
    expect(screen.getByText("block")).toBeInTheDocument();
  });

  it("marks where the real pages break, only while a letterhead is in effect", () => {
    backdrop.mockReturnValue(ready);
    // Two and a half pages of content.
    stubSheetHeight(mmToPx(297) * 2.5);
    const { unmount } = render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    const lines = screen.getAllByTestId("page-boundary");
    expect(lines).toHaveLength(2);
    expect(lines[0]!.style.top).toBe("297mm");
    expect(lines[0]).toHaveTextContent("Page 2");
    expect(lines[1]!.style.top).toBe("594mm");
    expect(lines[1]).toHaveTextContent("Page 3");
    unmount();
    backdrop.mockReturnValue({ url: null, status: "idle" });
    render(
      <PageSheet schema={schema()} mode="edit" organization={org}>
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.queryByTestId("page-boundary")).toBeNull();
  });

  it("hatches the space the PDF keeps clear: every page end, and the top of pages 2 and later", () => {
    backdrop.mockReturnValue(ready);
    // Two and a half pages of content: the PDF clears 105 pt at the top of pages 2 and 3 and 60 pt at the end of 1 and 2.
    stubSheetHeight(mmToPx(297) * 2.5);
    render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    const bands = screen.getAllByTestId("reserved-band");
    const tops = bands.filter((band) => band.dataset.edge === "top");
    const bottoms = bands.filter((band) => band.dataset.edge === "bottom");
    // The first page's top is the sheet's own padding, and page 3's end is not reached yet.
    expect(tops.map((band) => band.style.top)).toEqual(["297mm", "594mm"]);
    for (const band of tops) expect(parseFloat(band.style.height)).toBeCloseTo(37.04, 1);
    expect(bottoms).toHaveLength(2);
    expect(parseFloat(bottoms[0]!.style.top)).toBeCloseTo(297 - 21.17, 1);
    expect(parseFloat(bottoms[1]!.style.top)).toBeCloseTo(594 - 21.17, 1);
    for (const band of bottoms) expect(parseFloat(band.style.height)).toBeCloseTo(21.17, 1);
    for (const band of bands) {
      expect(band).toHaveAttribute("aria-hidden", "true");
      expect(band).toHaveTextContent("Kept clear in the PDF for the letterhead");
    }
  });

  it("a single page only shows its end band, and a plain page shows none", () => {
    backdrop.mockReturnValue(ready);
    stubSheetHeight(mmToPx(297));
    const { unmount } = render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(
      screen.getAllByTestId("reserved-band").map((band) => band.dataset.edge),
    ).toEqual(["bottom"]);
    unmount();
    backdrop.mockReturnValue({ url: null, status: "idle" });
    render(
      <PageSheet schema={schema()} mode="edit" organization={org}>
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.queryByTestId("reserved-band")).toBeNull();
  });

  it("one page of content has no page lines", () => {
    backdrop.mockReturnValue(ready);
    stubSheetHeight(mmToPx(297));
    render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.queryByTestId("page-boundary")).toBeNull();
  });

  it("says so, with a link to Branding & Assets, when no letterhead is uploaded", () => {
    backdrop.mockReturnValue({ url: null, status: "missing" });
    render(
      <MemoryRouter>
        <PageSheet
          schema={schema({ isPreprintedLetterhead: true })}
          mode="edit"
          organization={{ id: 21 }}
        >
          <p>content</p>
        </PageSheet>
      </MemoryRouter>,
    );
    const note = screen.getByTestId("letterhead-note");
    expect(note).toHaveTextContent("No letterhead uploaded yet");
    expect(
      screen.getByRole("link", { name: /Settings > Branding & Assets/ }),
    ).toHaveAttribute("href", "/org/21/settings/branding");
    expect(screen.getByTestId("page-sheet").style.backgroundImage).toBe("");
  });

  it("says so when the letterhead cannot be shown", () => {
    backdrop.mockReturnValue({ url: null, status: "error" });
    render(
      <PageSheet
        schema={schema({ isPreprintedLetterhead: true })}
        mode="edit"
        organization={org}
      >
        <p>content</p>
      </PageSheet>,
    );
    expect(screen.getByTestId("letterhead-note")).toHaveTextContent(
      "Could not show your letterhead.",
    );
  });
});
