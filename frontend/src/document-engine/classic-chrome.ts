import { rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { wrapText, type Measure } from "./table-layout";
import type { PdfBranding, PdfTitleStrip } from "./types";

/**
 * The "classic" page chrome: the Flutter client's header, foot and title strip (docs/flutter-pdf-reference.md section 1).
 * Everything here is opt-in (`page.chrome: "classic"`); the standard page never reaches this file. Points throughout.
 */

type Ink = ReturnType<typeof rgb>;

/** Page numbers of the Flutter page: side margins 30, top 120 (105 over a letterhead), bottom 60. */
export const CLASSIC_PAGE = {
  margin: 30,
  top: 120,
  topLetterhead: 105,
  bottom: 60,
} as const;

/** Header and foot are drawn 20 pt from the page edge, 10 pt wider each side than the body. */
const INSET = 20;
const HEADER_TOP = 20;
const LOGO_W = 95;
const LOGO_H = 70;
const BADGE = 70;
const BADGE_RADIUS = 10;
const BADGE_TEXT = 24;
const LOGO_GAP = 14;
const RULE = 1.5;
const RULE_GAP = 8;
/** Clear space between the rule under the header and the body (the body starts at 120 under the 100 pt header). */
const BODY_GAP = 20;
const ARABIC_SIZE = 22;
const ARABIC_GAP = 6;
const CONTACT_SIZE = 10;
const CONTACT_LEADING = 12;
/** Bottom of the contact line block above the page edge, and the gap between the rule and the first line. */
const FOOT_BOTTOM = 25;
const FOOT_RULE_GAP = 10;
const LABEL_SIZE = 9;
const LABEL_BASELINE = 12;
const GREY = rgb(158 / 255, 158 / 255, 158 / 255);
const TITLE_SIZE = 15;
const SIDE_SIZE = 11;
const UNDERLINE_WIDTH = 60;
/** Clear space under the title strip before the body continues (the layout report ends the strip above it). */
export const STRIP_GAP = 15;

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

/** What the foot needs before any page exists: the lines and where the rule sits, so the body can stop above them. */
export type ClassicFooter = {
  lines: string[];
  /** Y of the centre of the foot rule; 0 when there is no contact line (and no rule). */
  ruleY: number;
  /** The lowest the body may reach (a page foot with no contact line leaves it to the bottom margin). */
  floor: number;
  /** Baseline of the lowest line of the footer note: it stacks upward above the rule (or above the contact area). */
  noteBase: number;
  /** Y (from the page bottom) of the highest thing the foot draws: the rule's top edge, else the page label's top. */
  top: number;
  /** X of the left end of the foot (the rule starts here, and the contact line is centred between this and the right). */
  left: number;
  draw: (page: PDFPage) => void;
};

export function planClassicFooter(env: {
  width: number;
  margin: number;
  bottom: number;
  scale: number;
  /** The header and the foot rule print (no letterhead or pre-printed page in the way). */
  chromeOn: boolean;
  contactLine: string | undefined;
  brand: Ink;
  black: Ink;
  /** Times Roman when the document may use it for the contact line; the document font is used when it cannot encode it. */
  serif: PDFFont | null;
  measure: Measure;
  requiresShaping: (value: string) => boolean;
  safe: (value: string) => string;
  draw: (
    value: string,
    x: number,
    baseline: number,
    size: number,
    style: "regular" | "bold",
    ink: Ink,
  ) => void;
}): ClassicFooter {
  const { width, scale } = env;
  const left = Math.min(INSET, env.margin),
    span = width - 2 * left,
    size = CONTACT_SIZE * scale,
    leading = CONTACT_LEADING * scale,
    contact = env.chromeOn ? (env.contactLine ?? "").trim() : "";
  let serif: PDFFont | null = null;
  if (contact && env.serif && !env.requiresShaping(contact)) {
    try {
      env.serif.encodeText(env.safe(contact));
      serif = env.serif;
    } catch {
      serif = null;
    }
  }
  const fit: Measure = serif
    ? (value, at) => serif.widthOfTextAtSize(env.safe(value), at)
    : env.measure;
  const lines = contact
    ? wrapText(serif ? env.safe(contact) : contact, span, size, fit, false, true)
    : [];
  const n = lines.length;
  const ruleY = n ? FOOT_BOTTOM + n * leading + FOOT_RULE_GAP + RULE / 2 : 0;
  const lowest = FOOT_BOTTOM + 3;
  return {
    lines,
    ruleY,
    floor: Math.max(env.bottom, n ? ruleY + RULE / 2 + 8 : 0),
    noteBase: n ? ruleY + RULE / 2 + 6 : lowest,
    top: n ? ruleY + RULE / 2 : LABEL_BASELINE + LABEL_SIZE,
    left,
    draw: (page) => {
      if (!n) return;
      page.drawLine({
        start: { x: left, y: ruleY },
        end: { x: width - left, y: ruleY },
        thickness: RULE,
        color: env.brand,
      });
      lines.forEach((line, i) => {
        const baseline = lowest + (n - 1 - i) * leading;
        const x = (width - fit(line, size, false)) / 2;
        if (serif)
          page.drawText(env.safe(line), {
            x,
            y: baseline,
            size,
            font: serif,
            color: env.black,
          });
        else env.draw(line, x, baseline, size, "regular", env.black);
      });
    },
  };
}

/** The label at the foot of a classic page: right aligned, grey 9 pt. */
export function drawClassicPageLabel(env: {
  width: number;
  margin: number;
  /** The right margin when it differs from `margin`. */
  marginRight?: number;
  /** Where the label sits (default right). */
  align?: "left" | "center" | "right";
  label: string;
  measure: Measure;
  draw: (
    value: string,
    x: number,
    baseline: number,
    size: number,
    style: "regular" | "bold",
    ink: Ink,
  ) => void;
}) {
  const labelWidth = env.measure(env.label, LABEL_SIZE),
    right = env.width - (env.marginRight ?? env.margin);
  env.draw(
    env.label,
    env.align === "left"
      ? env.margin
      : env.align === "center"
        ? env.margin + (right - env.margin - labelWidth) / 2
        : right - labelWidth,
    LABEL_BASELINE,
    LABEL_SIZE,
    "regular",
    GREY,
  );
}

type HeaderStyle = NonNullable<PdfBranding["header"]>;

export type ClassicEnv = {
  width: number;
  height: number;
  margin: number;
  top: number;
  available: number;
  scale: number;
  branding: PdfBranding;
  logo: PDFImage | null;
  brand: Ink;
  black: Ink;
  muted: Ink;
  white: Ink;
  measure: Measure;
  encodable: (value: string) => boolean;
  requiresShaping: (value: string) => boolean;
  draw: (
    value: string,
    x: number,
    baseline: number,
    size: number,
    style: "regular" | "bold",
    ink: Ink,
  ) => void;
  finite: (value: number, label: string, min: number, max: number) => number;
};

/**
 * The classic header: logo (or the initials badge) at the left, the Arabic name above the English one beside it, any
 * tagline / tax / registration lines under that, and a 1.5 pt brand rule below, all from the page edge inward. Planned
 * once (every page is the same); `draw` paints it on the page it is given and `bodyY` is where the body starts.
 */
export function planClassicHeader(env: ClassicEnv) {
  const { width, height, margin, scale, branding } = env;
  const style: HeaderStyle | undefined = branding.header;
  const nameDesign = env.finite(
      style?.nameSizePt ?? 14,
      "header name size",
      6.5,
      72,
    ),
    detailDesign = env.finite(
      style?.detailSizePt ?? 9,
      "header detail size",
      6.5,
      72,
    ),
    nameSize = nameDesign * scale,
    detailSize = detailDesign * scale,
    nameLeading = ((nameDesign * 18) / 14) * scale,
    detailLeading = ((detailDesign * 12) / 9) * scale,
    arabicSize = ARABIC_SIZE * scale,
    align = style?.align ?? "left",
    offset = env.finite(style?.offsetTopPt ?? 0, "header offset", 0, 300),
    // The logo size dropdown scales the 95 x 70 box (medium is 80 pt wide in the standard header).
    boxScale =
      env.finite(style?.logoMaxWidthPt ?? 80, "header logo width", 8, 600) / 80,
    nameInk =
      style?.color === "dark"
        ? env.black
        : style?.color === "muted"
          ? env.muted
          : env.brand,
    detailInk = style?.color === "muted" ? env.muted : env.black;
  env.finite(style?.logoMaxHeightPt ?? 40, "header logo height", 8, 600);
  const left = Math.min(INSET, margin),
    right = width - left,
    topY = height - HEADER_TOP - offset;

  const picture = env.logo
    ? env.logo.scaleToFit(LOGO_W * boxScale, LOGO_H * boxScale)
    : null;
  const initials = initialsOf(branding.name);
  const badge =
    !picture &&
    style?.initialsBadge === true &&
    !!initials &&
    !env.requiresShaping(initials) &&
    env.encodable(initials)
      ? { width: BADGE, height: BADGE }
      : null;
  const box = picture ?? badge;
  const boxOnRight = !!box && style?.logoPosition === "right";
  const colLeft = box && !boxOnRight ? left + box.width + LOGO_GAP : left;
  const colRight = box && boxOnRight ? right - box.width - LOGO_GAP : right;
  const columnWidth = Math.max(40, colRight - colLeft);

  type Row = {
    text: string;
    size: number;
    leading: number;
    bold: boolean;
    ink: Ink;
    rtl: boolean;
  };
  const rows: Row[] = [];
  const arabic = branding.arabicName?.trim() ?? "";
  if (arabic) {
    for (const line of wrapText(arabic, columnWidth, arabicSize, env.measure))
      rows.push({
        text: line,
        size: arabicSize,
        leading: arabicSize * 1.25,
        bold: false,
        ink: env.brand,
        rtl: true,
      });
    rows.push({
      text: "",
      size: 0,
      leading: ARABIC_GAP,
      bold: false,
      ink: env.black,
      rtl: false,
    });
  }
  for (const line of wrapText(branding.name, columnWidth, nameSize, env.measure, true))
    rows.push({
      text: line,
      size: nameSize,
      leading: nameLeading,
      bold: true,
      ink: nameInk,
      rtl: false,
    });
  for (const detail of branding.details ?? [])
    for (const line of wrapText(detail, columnWidth, detailSize, env.measure))
      rows.push({
        text: line,
        size: detailSize,
        leading: detailLeading,
        bold: false,
        ink: detailInk,
        rtl: false,
      });
  const textHeight = rows.reduce((sum, row) => sum + row.leading, 0);
  const contentHeight = Math.max(box?.height ?? 0, textHeight);
  const ruleY = topY - contentHeight - RULE_GAP - RULE / 2;
  // The body starts at the page's top margin, or lower when the header (a long name, many lines) is taller than it.
  const bodyOffset = Math.max(
    env.top,
    height - (ruleY - RULE / 2) + BODY_GAP,
  );
  const placeX = (rowWidth: number, rtl: boolean) => {
    if (align === "center") return colLeft + (columnWidth - rowWidth) / 2;
    // An Arabic line at a left-aligned header sits at the right edge of the text column, as it reads.
    return align === "right" || (rtl && align === "left")
      ? colRight - rowWidth
      : colLeft;
  };
  return {
    bodyY: height - bodyOffset,
    /** What the header covers on every page, from the page top: the logo, the text and the rule under them. */
    extent: {
      x: left,
      width: right - left,
      top: HEADER_TOP + offset,
      bottom: height - (ruleY - RULE / 2),
    },
    draw: (page: PDFPage) => {
      if (box) {
        const x = boxOnRight ? right - box.width : left;
        if (picture && env.logo)
          page.drawImage(env.logo, {
            x,
            y: topY - picture.height,
            width: picture.width,
            height: picture.height,
          });
        else {
          // A rounded square in the brand colour (pdf-lib has no rounded rectangle), the initials centred in it.
          const r = BADGE_RADIUS,
            s = BADGE;
          page.drawSvgPath(
            `M ${r} 0 L ${s - r} 0 A ${r} ${r} 0 0 1 ${s} ${r} L ${s} ${s - r} A ${r} ${r} 0 0 1 ${s - r} ${s} L ${r} ${s} A ${r} ${r} 0 0 1 0 ${s - r} L 0 ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`,
            { x, y: topY, color: env.brand },
          );
          const size = BADGE_TEXT * scale;
          env.draw(
            initials,
            x + (BADGE - env.measure(initials, size, true)) / 2,
            topY - BADGE / 2 - size * 0.35,
            size,
            "bold",
            env.white,
          );
        }
      }
      let y = topY;
      for (const row of rows) {
        if (row.text)
          env.draw(
            row.text,
            placeX(env.measure(row.text, row.size, row.bold), row.rtl),
            y - row.size,
            row.size,
            row.bold ? "bold" : "regular",
            row.ink,
          );
        y -= row.leading;
      }
      page.drawLine({
        start: { x: left, y: ruleY },
        end: { x: right, y: ruleY },
        thickness: RULE,
        color: env.brand,
      });
    },
  };
}

/**
 * The brand rule of the classic header on its own, for a page whose company header is the document's first block
 * (`PdfBranding.skipHeader`): it is drawn `RULE_GAP` under `y`, as under the classic header, and the y the body continues
 * from (`BODY_GAP` under the rule) is returned.
 */
export function drawClassicRule(env: {
  page: PDFPage;
  width: number;
  brand: Ink;
  y: number;
}): number {
  const ruleY = env.y - RULE_GAP - RULE / 2;
  env.page.drawLine({
    start: { x: INSET, y: ruleY },
    end: { x: env.width - INSET, y: ruleY },
    thickness: RULE,
    color: env.brand,
  });
  return ruleY - RULE / 2 - BODY_GAP;
}

/**
 * The title strip on the first page: `Ref` at the left margin, the title bold 15 pt black centred (or left), the date at
 * the right margin, 11 pt, on one baseline, with a 60 pt 1 pt rule under the title when asked. When the three do not
 * fit on one line (a long reference, a wrapped title) the side texts take one line and the title the line below.
 * Returns the y the body continues from (15 pt under the strip).
 */
export function drawClassicStrip(
  env: Pick<
    ClassicEnv,
    "width" | "margin" | "available" | "scale" | "black" | "measure" | "draw"
  > & {
    page: PDFPage;
    strip: PdfTitleStrip;
    y: number;
    /** Ink of the title and its rule (default black; the standard page passes its brand colour). */
    titleInk?: Ink;
    /** The right margin when it differs from `margin`. */
    marginRight?: number;
  },
): number {
  const { width, margin, available, scale, strip } = env;
  const rightEdge = width - (env.marginRight ?? margin);
  const titleInk = env.titleInk ?? env.black;
  const titleSize = TITLE_SIZE * scale,
    sideSize = SIDE_SIZE * scale,
    title = strip.title.trim(),
    centered = (strip.align ?? "center") === "center",
    leftText = centered ? (strip.left?.trim() ?? "") : "",
    rightText = strip.right?.trim() ?? "",
    leftWidth = leftText ? env.measure(leftText, sideSize) : 0,
    rightWidth = rightText ? env.measure(rightText, sideSize) : 0,
    titleLines = title
      ? wrapText(title, available, titleSize, env.measure, true)
      : [],
    firstWidth = titleLines[0] ? env.measure(titleLines[0], titleSize, true) : 0,
    titleX = centered ? margin + (available - firstWidth) / 2 : margin,
    gap = 10,
    single =
      titleLines.length <= 1 &&
      (!leftWidth || margin + leftWidth + gap <= titleX) &&
      (!rightWidth || titleX + firstWidth + gap <= rightEdge - rightWidth);
  let y = env.y;
  const sides = (baseline: number) => {
    if (leftText)
      env.draw(leftText, margin, baseline, sideSize, "regular", env.black);
    if (rightText)
      env.draw(
        rightText,
        rightEdge - rightWidth,
        baseline,
        sideSize,
        "regular",
        env.black,
      );
  };
  const underline = (baseline: number) => {
    const x = centered ? margin + (available - UNDERLINE_WIDTH) / 2 : margin;
    env.page.drawLine({
      start: { x, y: baseline - 5 },
      end: { x: x + UNDERLINE_WIDTH, y: baseline - 5 },
      thickness: 1,
      color: titleInk,
    });
  };
  let lastBaseline: number;
  if (single) {
    lastBaseline = y - titleSize;
    if (titleLines[0])
      env.draw(titleLines[0], titleX, lastBaseline, titleSize, "bold", titleInk);
    sides(lastBaseline);
  } else {
    if (leftText || rightText) {
      sides(y - sideSize);
      y -= sideSize * 1.3 + 6;
    }
    lastBaseline = y;
    for (const line of titleLines) {
      const lineWidth = env.measure(line, titleSize, true);
      lastBaseline = y - titleSize;
      env.draw(
        line,
        centered ? margin + (available - lineWidth) / 2 : margin,
        lastBaseline,
        titleSize,
        "bold",
        titleInk,
      );
      y -= titleSize * 1.25;
    }
  }
  // The strip ends just under the title (or its underline); a strip of side texts only ends under them.
  const underlined = !!strip.underline && titleLines.length > 0;
  if (underlined) underline(lastBaseline);
  const bottom = underlined
    ? lastBaseline - 6
    : titleLines.length || single
      ? lastBaseline - 3
      : y;
  return bottom - STRIP_GAP;
}
