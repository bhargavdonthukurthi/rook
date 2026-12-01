import type {
  LayoutRegion,
  PdfLayoutReport,
} from "../document-engine/layout-report";
import type { PageImage } from "../features/documents/templates/page-view/pdf-pages";
import type { PageViewModel } from "../features/documents/templates/page-view/use-page-view";
import type { TemplateLayoutSchema } from "../features/documents/templates/types/template-schema";

/** An A4 page in points. */
export const A4 = { width: 595, height: 842 };

/** A fake drawn page: a plain element standing where pdf.js's canvas would be. */
export function fakeImage(index: number, tag = "a"): PageImage {
  const element = document.createElement("div");
  element.dataset.fakePage = `${tag}-${index}`;
  return {
    index,
    widthPt: A4.width,
    heightPt: A4.height,
    pixelWidth: A4.width * 2,
    pixelHeight: A4.height * 2,
    element,
  };
}

const ROW_HEIGHT = 80;
const ROW_STEP = 100;
const FIRST_ROW_Y = 120;
const LAST_ROW_Y = 700;

/**
 * A layout report for a schema, as the engine would draw it: a header region, the rows stacked top to bottom (wrapping
 * to a new page below `LAST_ROW_Y`), one block region per column, three printed rows for every item table, a footer.
 * Rows first, then blocks, then table rows: the engine's drawing order.
 */
export function layoutOf(schema: TemplateLayoutSchema): PdfLayoutReport {
  const rows: LayoutRegion[] = [];
  const blocks: LayoutRegion[] = [];
  const tableRows: LayoutRegion[] = [];
  let page = 0;
  let y = FIRST_ROW_Y;
  for (const row of schema.rows) {
    if (y > LAST_ROW_Y) {
      page += 1;
      y = FIRST_ROW_Y;
    }
    rows.push({ id: row.id, kind: "row", page, x: 40, y, w: 515, h: ROW_HEIGHT });
    const width = 515 / row.columns.length;
    row.columns.forEach((column, at) => {
      // The company header and the title are page chrome in the report (regions "header" and "title"), not block regions.
      const chromeKind =
        column.block.type === "company_header"
          ? "header"
          : column.block.type === "document_title"
            ? "title"
            : null;
      if (chromeKind) {
        blocks.push({
          id: chromeKind,
          kind: chromeKind,
          page,
          x: 40,
          y,
          w: 515,
          h: ROW_HEIGHT,
          rowId: row.id,
        });
        return;
      }
      blocks.push({
        id: column.block.id,
        kind: "block",
        page,
        x: 40 + at * width,
        y,
        w: width,
        h: ROW_HEIGHT,
        rowId: row.id,
      });
      if (column.block.type === "dynamic_table")
        for (let index = 0; index < 3; index += 1)
          tableRows.push({
            id: column.block.id,
            kind: "table_row",
            page,
            x: 40 + at * width,
            y: y + 20 + index * 20,
            w: width,
            h: 20,
            rowIndex: index,
            rowId: row.id,
          });
    });
    y += ROW_STEP;
  }
  const pages = page + 1;
  const chrome: LayoutRegion[] = [];
  const footers: LayoutRegion[] = [];
  for (let at = 0; at < pages; at += 1) {
    // Page one's header is the design's own header row; the later pages repeat the page header (classic chrome).
    if (at > 0)
      chrome.push({ id: "header", kind: "header", page: at, x: 0, y: 0, w: A4.width, h: 100 });
    footers.push({ id: "footer", kind: "footer", page: at, x: 0, y: 800, w: A4.width, h: 42 });
  }
  return {
    pages: Array.from({ length: pages }, () => ({ ...A4 })),
    regions: [...chrome, ...rows, ...blocks, ...tableRows, ...footers],
  };
}

/** What the page view draws from: the fake pages and the layout of `schema`, nothing in flight. */
export function modelOf(
  schema: TemplateLayoutSchema,
  overrides: Partial<PageViewModel> = {},
): PageViewModel {
  const layout = layoutOf(schema);
  return {
    shown: {
      id: "r1",
      layout,
      pages: layout.pages.map((_, index) => fakeImage(index)),
      scale: 1,
    },
    loading: false,
    updating: false,
    error: "",
    retry: () => undefined,
    fallbackPage: { ...A4 },
    ...overrides,
  };
}
