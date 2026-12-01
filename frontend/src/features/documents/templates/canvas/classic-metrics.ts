/**
 * The numbers of the classic page chrome (`pageConfig.chrome: "classic"`, the Flutter look), in points, as the PDF
 * engine reserves and draws them (`document-engine/classic-chrome.ts`, docs/flutter-pdf-reference.md section 1). The
 * canvas keeps its own copy because the engine file pulls in the PDF library, which the editor loads on demand;
 * `classic-metrics.test.ts` fails when the two drift apart.
 */

/** Side margin, top (and top over a letterhead) and bottom the classic page reserves. */
export const CLASSIC_PAGE_PT = {
  margin: 30,
  top: 120,
  topLetterhead: 105,
  bottom: 60,
} as const;

/** The header and the foot are drawn this far from the page edge, 10 pt wider each side than the body. */
export const CLASSIC_INSET_PT = 20;
/** Distance of the header from the top edge of its page. */
export const CLASSIC_HEADER_TOP_PT = 20;
/** The footer's contact block ends this far above the page edge. */
export const CLASSIC_FOOT_BOTTOM_PT = 25;
/** Where the width of the ruled totals box stops (the Flutter summary box). */
export const RULED_TOTALS_WIDTH_PT = 240;
/** Width of the rule under the title of the title strip. */
export const TITLE_UNDERLINE_PT = 60;

/** The logo box of the classic header (a logo is fitted into it; medium is the 80 pt logo width of the standard header). */
export const CLASSIC_LOGO_PT = { width: 95, height: 70, mediumWidth: 80 } as const;
/** The initials badge shown when the organization has no logo picture. */
export const CLASSIC_BADGE_PT = { size: 70, radius: 10, text: 24 } as const;

const PT_MM = 25.4 / 72;
export const ptToMm = (pt: number): number => pt * PT_MM;

/** The initials of a company name for the badge: the first letter of its first two words, upper case. */
export function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0] ?? "")
    .join("")
    .toUpperCase();
}
