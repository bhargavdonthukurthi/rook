import { SaxesParser } from "saxes";
export type Mark = {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity?: number;
  show: boolean;
};
export type PageMarks = { stamp: Mark; signature: Mark };
export type Placement = PageMarks & { pageIndex: number };
export type PerPagePlacements = Record<number, PageMarks>;
export type MarkKey = "stamp" | "signature";
export type MarkScope = "selected" | "custom" | "perPage" | "all" | "last";
export type MarkPageSettings = {
  scope: MarkScope;
  customPages: number[];
  pageRangeText: string;
  pageRangeError: string;
  perPage: Record<number, Mark>;
  seeded: boolean;
  customInitialized: boolean;
};
export type MarkSettings = Record<MarkKey, MarkPageSettings>;

export function defaultMarkSettings(): MarkSettings {
  const create = (): MarkPageSettings => ({
    scope: "selected",
    customPages: [0],
    pageRangeText: "1",
    pageRangeError: "",
    perPage: {},
    seeded: false,
    customInitialized: false,
  });
  return { stamp: create(), signature: create() };
}

export function markTargetPages(
  settings: MarkPageSettings,
  pageCount: number,
  pageIndex: number,
): number[] {
  switch (settings.scope) {
    case "all":
      return Array.from({ length: pageCount }, (_, i) => i);
    case "last":
      return pageCount ? [pageCount - 1] : [];
    case "custom":
      return settings.customPages.filter((i) => i >= 0 && i < pageCount);
    case "perPage":
      return Array.from({ length: pageCount }, (_, i) => i).filter(
        (i) => settings.perPage[i]?.show,
      );
    case "selected":
      return pageIndex >= 0 && pageIndex < pageCount ? [pageIndex] : [];
  }
}

export function resolveMarkPlacements(
  settings: MarkSettings,
  placement: Placement,
  pageCount: number,
): PerPagePlacements {
  const result: PerPagePlacements = {};
  const targets = {
    stamp: new Set(
      markTargetPages(settings.stamp, pageCount, placement.pageIndex),
    ),
    signature: new Set(
      markTargetPages(settings.signature, pageCount, placement.pageIndex),
    ),
  };
  for (let i = 0; i < pageCount; i++) {
    const resolve = (key: MarkKey): Mark => {
      const mark =
        settings[key].scope === "perPage"
          ? (settings[key].perPage[i] ?? { ...placement[key], show: false })
          : placement[key];
      return { ...clampMark(mark), show: mark.show && targets[key].has(i) };
    };
    result[i] = { stamp: resolve("stamp"), signature: resolve("signature") };
  }
  return result;
}
export const defaultPlacement: Placement = {
  pageIndex: 0,
  stamp: {
    x: 0.55,
    y: 0.65,
    width: 0.19,
    height: 95 / 700,
    opacity: 1,
    show: true,
  },
  signature: {
    x: 0.15,
    y: 0.68,
    width: 0.19,
    height: 95 / 700,
    opacity: 1,
    show: true,
  },
};
export function clampOpacity(opacity: number | undefined): number {
  if (opacity === undefined) return 1;
  if (!Number.isFinite(opacity)) throw Error("Invalid mark opacity");
  return Math.min(1, Math.max(0.1, opacity));
}
export function clampMark(mark: Mark): Mark {
  if (![mark.x, mark.y, mark.width, mark.height].every(Number.isFinite))
    throw Error("Invalid placement");
  const width = Math.min(0.8, Math.max(0.02, mark.width)),
    height = Math.min(0.8, Math.max(0.02, mark.height));
  return {
    ...mark,
    ...(mark.opacity !== undefined
      ? { opacity: clampOpacity(mark.opacity) }
      : {}),
    width,
    height,
    x: Math.min(1 - width, Math.max(0, mark.x)),
    y: Math.min(1 - height, Math.max(0, mark.y)),
  };
}
export function markRect(mark: Mark, width: number, height: number) {
  const m = clampMark(mark);
  return {
    x: m.x * width,
    y: m.y * height,
    width: m.width * width,
    height: m.height * height,
  };
}
/** Parse 1-based page numbers and ranges (e.g. "1, 3, 5-7") into sorted 0-based indexes. */
export function parsePageSelection(
  input: string,
  pageCount: number,
): { pages: number[]; invalid: string[] } {
  const selected = new Set<number>();
  const invalid: string[] = [];
  const tokens = input
    .split(/[,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  for (const token of tokens) {
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 1 ||
        end < 1 ||
        start > pageCount ||
        end > pageCount
      ) {
        invalid.push(token);
        continue;
      }
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      for (let p = lo; p <= hi; p++) selected.add(p - 1);
      continue;
    }
    if (/^\d+$/.test(token)) {
      const page = Number(token);
      if (page >= 1 && page <= pageCount) {
        selected.add(page - 1);
      } else {
        invalid.push(token);
      }
      continue;
    }
    invalid.push(token);
  }
  return { pages: [...selected].sort((a, b) => a - b), invalid };
}
/** Format sorted 0-based page indexes as compact 1-based ranges (e.g. "1, 3, 5-7"). */
export function formatPageSelection(indices: number[]): string {
  const unique = [
    ...new Set(indices.filter((n) => Number.isInteger(n) && n >= 0)),
  ].sort((a, b) => a - b);
  if (!unique.length) return "";
  const parts: string[] = [];
  let start = unique[0]!;
  let prev = unique[0]!;
  for (let i = 1; i < unique.length; i++) {
    const curr = unique[i]!;
    if (curr === prev + 1) {
      prev = curr;
    } else {
      parts.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
      start = curr;
      prev = curr;
    }
  }
  parts.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
  return parts.join(", ");
}
const tags = new Set([
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "defs",
  "clipPath",
  "linearGradient",
  "radialGradient",
  "stop",
]);
const attrs = new Set([
  "xmlns",
  "xmlns:xlink",
  "xml:space",
  "enable-background",
  "viewBox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "fill-rule",
  "clip-rule",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "transform",
  "id",
  "clip-path",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientUnits",
  "gradientTransform",
  "font-size",
  "font-family",
  "font-weight",
  "text-anchor",
  "dominant-baseline",
  "version",
  "preserveAspectRatio",
]);
/** Strict inert SVG subset; no CSS, entities, URLs, foreign objects, events or external images. */
export function sanitizeSvg(source: string): string {
  if (source.length > 512_000 || /<!|<\?|&(?:#|[a-z])/i.test(source))
    throw Error("SVG declarations and entities are unsupported.");
  let nodes = 0,
    root = false;
  const p = new SaxesParser({ xmlns: false });
  p.on("error", () => {
    throw Error("Invalid SVG");
  });
  p.on("opentag", (node) => {
    if (
      ++nodes > 5000 ||
      !tags.has(node.name) ||
      (!root && node.name !== "svg")
    )
      throw Error("Unsupported SVG content");
    root = true;
    for (const [name, raw] of Object.entries(node.attributes)) {
      const v = String(raw);
      if (
        !attrs.has(name) ||
        v.length > 100_000 ||
        (/url\s*\(|javascript:|data:|https?:/i.test(v) &&
          !(
            ["xmlns", "xmlns:xlink"].includes(name) &&
            [
              "http://www.w3.org/2000/svg",
              "http://www.w3.org/1999/xlink",
            ].includes(v)
          ))
      )
        throw Error("Unsupported SVG attribute");
      if (
        ["width", "height"].includes(name) &&
        v !== "100%" &&
        (!/^\d+(\.\d+)?(?:px)?$/.test(v) ||
          parseFloat(v) > 4096 ||
          parseFloat(v) <= 0)
      )
        throw Error("SVG dimensions exceed limits");
      if (name === "viewBox") {
        const n = v
          .trim()
          .split(/[\s,]+/)
          .map(Number);
        if (
          n.length !== 4 ||
          n.some((v) => !Number.isFinite(v) || Math.abs(v) > 10000) ||
          n[2]! <= 0 ||
          n[3]! <= 0
        )
          throw Error("Invalid SVG viewBox");
      }
    }
  });
  p.write(source).close();
  if (!root) throw Error("Empty SVG");
  return source;
}
