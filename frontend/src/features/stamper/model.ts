import { SaxesParser } from "saxes";
export type Mark = {
  x: number;
  y: number;
  width: number;
  height: number;
  show: boolean;
};
export type Placement = { pageIndex: number; stamp: Mark; signature: Mark };
export const defaultPlacement: Placement = {
  pageIndex: 0,
  stamp: { x: 0.55, y: 0.65, width: 0.19, height: 95 / 700, show: true },
  signature: { x: 0.15, y: 0.68, width: 0.19, height: 95 / 700, show: true },
};
export function clampMark(mark: Mark): Mark {
  if (![mark.x, mark.y, mark.width, mark.height].every(Number.isFinite))
    throw Error("Invalid placement");
  const width = Math.min(0.8, Math.max(0.02, mark.width)),
    height = Math.min(0.8, Math.max(0.02, mark.height));
  return {
    ...mark,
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
