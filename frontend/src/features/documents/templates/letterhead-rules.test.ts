import { describe, expect, it } from "vitest";
import {
  headerPrintsOnLetterhead,
  wantsLetterhead,
} from "./letterhead-rules";

/** The decision as `createDocumentPdf` made it inline before the rules were extracted (pdf.ts, characterised). */
const legacyWantsLetterhead = (
  pdfLayout: string,
  isPreprintedLetterhead: boolean | undefined,
) => pdfLayout === "letterhead" || isPreprintedLetterhead === true;

describe("wantsLetterhead", () => {
  const layouts = ["letterhead", "modern", "classic_corporate", "", "other"];
  const flags = [undefined, false, true];

  it("matches the original inline decision for every layout and page flag", () => {
    for (const pdfLayout of layouts)
      for (const flag of flags) {
        const pageConfig =
          flag === undefined ? undefined : { isPreprintedLetterhead: flag };
        expect(
          wantsLetterhead({ pageConfig, pdfLayout }),
          `${pdfLayout || "(blank)"} / ${String(flag)}`,
        ).toBe(legacyWantsLetterhead(pdfLayout, flag));
      }
  });

  it("a document with no canvas design passes no page config and asks only through its layout", () => {
    expect(wantsLetterhead({ pdfLayout: "letterhead" })).toBe(true);
    expect(wantsLetterhead({ pdfLayout: "modern", pageConfig: null })).toBe(false);
  });

  it("a canvas design flagged as pre-printed stationery asks for the letterhead whatever the layout", () => {
    expect(
      wantsLetterhead({
        pdfLayout: "modern",
        pageConfig: { isPreprintedLetterhead: true },
      }),
    ).toBe(true);
  });

  it("the organization default layout applies only when the document names no layout (the preview)", () => {
    expect(wantsLetterhead({ pdfLayout: null, orgDefaultLayout: "letterhead" })).toBe(true);
    expect(wantsLetterhead({ pdfLayout: "", orgDefaultLayout: "letterhead" })).toBe(true);
    expect(wantsLetterhead({ pdfLayout: "modern", orgDefaultLayout: "letterhead" })).toBe(false);
    expect(wantsLetterhead({ pdfLayout: null, orgDefaultLayout: "modern" })).toBe(false);
    expect(wantsLetterhead({ pdfLayout: null })).toBe(false);
  });

  it("matches how the template preview resolves its layout (previewDraft)", () => {
    // previewDraft: template.pdfLayout ?? (preprinted ? "letterhead" : null) ?? orgDefault ?? base
    const resolve = (
      templateLayout: string | null,
      preprinted: boolean,
      orgDefault: string | null,
      base: string,
    ) =>
      templateLayout ??
      (preprinted ? "letterhead" : null) ??
      orgDefault ??
      base;
    for (const templateLayout of [null, "modern", "letterhead"])
      for (const preprinted of [false, true])
        for (const orgDefault of [null, "letterhead", "modern"]) {
          const layout = resolve(templateLayout, preprinted, orgDefault, "letterhead");
          expect(
            wantsLetterhead({
              pageConfig: { isPreprintedLetterhead: preprinted },
              pdfLayout: layout,
            }),
          ).toBe(legacyWantsLetterhead(layout, preprinted));
        }
  });
});

describe("headerPrintsOnLetterhead", () => {
  it("prints as before when no letterhead is in effect, whatever the setting", () => {
    expect(headerPrintsOnLetterhead(undefined, false)).toBe(true);
    expect(headerPrintsOnLetterhead({}, false)).toBe(true);
    expect(headerPrintsOnLetterhead({ headerOnLetterhead: "hide" }, false)).toBe(true);
    expect(headerPrintsOnLetterhead({ headerOnLetterhead: "print" }, false)).toBe(true);
  });

  it("is left out on a letterhead unless the design says print", () => {
    expect(headerPrintsOnLetterhead(undefined, true)).toBe(false);
    expect(headerPrintsOnLetterhead(null, true)).toBe(false);
    expect(headerPrintsOnLetterhead({}, true)).toBe(false);
    expect(headerPrintsOnLetterhead({ headerOnLetterhead: "hide" }, true)).toBe(false);
    expect(headerPrintsOnLetterhead({ headerOnLetterhead: "print" }, true)).toBe(true);
  });
});
