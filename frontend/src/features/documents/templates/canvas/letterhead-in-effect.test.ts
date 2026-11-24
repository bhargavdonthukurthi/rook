import { describe, expect, it } from "vitest";
import { createDefaultTemplateSchema } from "../types/template-schema";
import { headerLeftOutOnCanvas } from "./letterhead-in-effect";

const page = (patch: Record<string, unknown> = {}) => ({
  ...createDefaultTemplateSchema("tax_invoice").pageConfig,
  ...patch,
});
const withFile = { id: 1, letterhead_url: "https://files.test/lh.pdf" };
const noFile = { id: 1, letterhead_url: "" };

/**
 * The canvas must dim the company header exactly when the PDF leaves it out (renderer: the header is drawn when
 * `(!background || headerOverBackground) && !preprinted`; `background` needs the uploaded file).
 */
describe("headerLeftOutOnCanvas matches what the PDF prints", () => {
  it.each([
    // [label, pageConfig patch, pdfLayout, organization, leftOut]
    ["Letterhead layout, file uploaded", {}, "letterhead", withFile, true],
    ["Letterhead layout, nothing uploaded: the usual header prints", {}, "letterhead", noFile, false],
    ["Letterhead layout, file uploaded, 'print'", { headerOnLetterhead: "print" }, "letterhead", withFile, false],
    ["Letterhead layout, file uploaded, 'hide'", { headerOnLetterhead: "hide" }, "letterhead", withFile, true],
    ["another layout, 'print'", { headerOnLetterhead: "print" }, "modern", withFile, false],
    ["another layout, nothing flagged", {}, "modern", withFile, false],
    ["pre-printed, no file", { isPreprintedLetterhead: true }, "modern", noFile, true],
    ["pre-printed, file uploaded", { isPreprintedLetterhead: true }, "modern", withFile, true],
    ["pre-printed with 'print'", { isPreprintedLetterhead: true, headerOnLetterhead: "print" }, "modern", withFile, false],
    ["org default layout is Letterhead, file uploaded", {}, null, { ...withFile, default_pdf_template: "letterhead" }, true],
    ["org default layout is Letterhead, nothing uploaded", {}, null, { ...noFile, default_pdf_template: "letterhead" }, false],
  ] as const)("%s", (_label, patch, layout, organization, leftOut) => {
    expect(
      headerLeftOutOnCanvas(page(patch) as never, organization, layout),
    ).toBe(leftOut);
  });
});
