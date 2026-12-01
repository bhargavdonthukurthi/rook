import { PDFArray, PDFDocument, PDFStream, decodePDFRawStream } from "pdf-lib";

/** Test-only reader of what the engine drew: rectangles, lines and text runs of every page, in drawing order. */
export type Rect = {
  kind: "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  /** `#rrggbb` of the fill, absent for an unfilled (framed only) rectangle. */
  fill?: string;
  stroke?: string;
  lineWidth?: number;
};
export type Line = {
  kind: "line";
  x1: number;
  x2: number;
  y: number;
  thickness: number;
  color: string;
};
export type Run = {
  kind: "text";
  x: number;
  y: number;
  size: number;
  bold: boolean;
  color: string;
  text: string;
};
export type Op = Rect | Line | Run;

const hex = (triple: string) =>
  `#${triple
    .split(" ")
    .map((v) =>
      Math.round(Number(v) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

async function streamsOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) =>
            contents.lookup(i, PDFStream),
          )
        : [contents as PDFStream];
    return streams
      .map((s) =>
        Buffer.from(
          decodePDFRawStream(
            s as Parameters<typeof decodePDFRawStream>[0],
          ).decode(),
        ).toString("latin1"),
      )
      .join("\n");
  });
}

function parseChunk(chunk: string): Op | null {
  if (chunk.includes("BT\n")) {
    const tm = /1 0 0 1 ([-\d.e]+) ([-\d.e]+) Tm/.exec(chunk),
      tf = /\/(\S+) ([\d.]+) Tf/.exec(chunk),
      tj = /<([0-9A-Fa-f]*)> Tj/.exec(chunk),
      rg = /([\d.]+ [\d.]+ [\d.]+) rg/.exec(chunk);
    if (!tm || !tf || !tj) return null;
    return {
      kind: "text",
      x: Number(tm[1]),
      y: Number(tm[2]),
      size: Number(tf[2]),
      bold: tf[1]!.includes("Bold"),
      color: rg ? hex(rg[1]!) : "#000000",
      text: Buffer.from(tj[1]!, "hex").toString("latin1"),
    };
  }
  if (/\nh\n/.test(chunk) && / cm\n/.test(chunk)) {
    const origin = /1 0 0 1 ([-\d.e]+) ([-\d.e]+) cm/.exec(chunk),
      ls = [...chunk.matchAll(/([-\d.e]+) ([-\d.e]+) l\n/g)],
      fill = /([\d.]+ [\d.]+ [\d.]+) rg\n/.exec(chunk),
      stroke = /([\d.]+ [\d.]+ [\d.]+) RG\n/.exec(chunk),
      lw = /([\d.]+) w\n/.exec(chunk);
    if (!origin || ls.length < 2) return null;
    return {
      kind: "rect",
      x: Number(origin[1]),
      y: Number(origin[2]),
      width: Number(ls[1]![1]),
      height: Number(ls[0]![2]),
      ...(fill ? { fill: hex(fill[1]!) } : {}),
      ...(stroke ? { stroke: hex(stroke[1]!) } : {}),
      ...(lw ? { lineWidth: Number(lw[1]) } : {}),
    };
  }
  const ms = [...chunk.matchAll(/([-\d.e]+) ([-\d.e]+) m\n/g)],
    l = [...chunk.matchAll(/([-\d.e]+) ([-\d.e]+) l\n/g)].at(-1),
    rg = /([\d.]+ [\d.]+ [\d.]+) RG\n/.exec(chunk),
    lw = /([\d.]+) w\n/.exec(chunk);
  if (!ms.length || !l || !/\nS(\nQ)?\s*$/.test(chunk)) return null;
  return {
    kind: "line",
    x1: Number(ms[0]![1]),
    x2: Number(l[1]),
    y: Number(l[2]),
    thickness: Number(lw?.[1] ?? 1),
    color: rg ? hex(rg[1]!) : "#000000",
  };
}

/** The drawing operations of each page, in order. */
export async function pageOps(bytes: Uint8Array): Promise<Op[][]> {
  return (await streamsOf(bytes)).map((stream) =>
    stream
      .split(/(?:^|\n)q\n/)
      .map((chunk) => parseChunk(chunk))
      .filter((op): op is Op => op !== null),
  );
}

export const texts = (ops: Op[]) =>
  ops.filter((op): op is Run => op.kind === "text");
export const rects = (ops: Op[]) =>
  ops.filter((op): op is Rect => op.kind === "rect");
export const lines = (ops: Op[]) =>
  ops.filter((op): op is Line => op.kind === "line");
/** The text run printing exactly `value`. */
export const run = (ops: Op[], value: string) =>
  texts(ops).find((t) => t.text === value);
