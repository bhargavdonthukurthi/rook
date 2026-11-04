import type { CustomTable } from "../domain/custom-table";
export type PdfImage = { bytes: Uint8Array; format: "png" | "jpeg" };
/** All bytes must come from current-tenant authenticated downloads. No shared tenant fallback assets. */
export type PdfBranding = {
  orgId: number;
  name: string;
  details?: string[];
  color?: string;
  logo?: PdfImage;
  letterhead?:
    PdfImage | { bytes: Uint8Array; format: "pdf"; pageIndex: number };
};
export type PdfFonts = {
  regular: Uint8Array;
  bold?: Uint8Array;
  arabic?: Uint8Array;
};
export type PdfText = {
  type: "text";
  text: string;
  size?: number;
  bold?: boolean;
  align?: "left" | "right" | "center";
  keepTogether?: boolean;
};
export type PdfMoney = {
  type: "money";
  label: string;
  minor: number;
  currency: string;
  boxed?: boolean;
};
export type PdfTable = { type: "table"; table: CustomTable; currency: string };
export type PdfBlock = PdfText | PdfMoney | PdfTable | { type: "page-break" };
export type PdfOverlay = {
  image: PdfImage;
  page: "all" | "last" | number;
  x: number;
  y: number;
  width: number;
  height: number;
};
/** Optional validated shaping adapter. Raster glyphs preserve appearance but are not searchable text. */
export type PdfTextShaper = {
  measure: (text: string, size: number, bold: boolean) => number;
  rasterize: (
    text: string,
    size: number,
    bold: boolean,
    color: string,
  ) => Promise<{
    image: PdfImage;
    width: number;
    height: number;
    baselineFromTop: number;
    offsetX: number;
  }>;
};
/** Optional look of every table block: header fill, row lines and vertical padding. Absent fields keep the plain look. */
export type PdfTableStyle = {
  header?: "solid" | "charcoal" | "subtle" | "clean";
  grid?: "bordered" | "horizontal" | "minimal";
  density?: "compact" | "standard" | "relaxed";
};
export type PdfDocumentSpec = {
  orgId: number;
  title: string;
  reference: string;
  branding: PdfBranding;
  blocks: PdfBlock[];
  tableStyle?: PdfTableStyle;
  fonts?: PdfFonts;
  shaper?: PdfTextShaper;
  page?: {
    width?: number;
    height?: number;
    margin?: number;
    top?: number;
    bottom?: number;
    orientation?: "portrait" | "landscape";
  };
  overlays?: PdfOverlay[];
};
export class DocumentEngineError extends Error {
  constructor(
    readonly code:
      | "invalid-layout"
      | "oversized-group"
      | "unsupported-text"
      | "invalid-branding",
    message: string,
  ) {
    super(message);
    this.name = "DocumentEngineError";
  }
}
