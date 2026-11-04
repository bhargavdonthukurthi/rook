import { PDFDocument } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { loadDocumentFonts } from "../../api/document-fonts";
import type { Measure } from "../../document-engine/table-layout";

// Loaded only when the custom table editor mounts. Uses the export's actual font,
// rather than approximating widths with browser/system-font measurements.
async function createMeasure(): Promise<Measure> {
  const fonts = await loadDocumentFonts();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(fonts.regular, { subset: false });
  const bold = fonts.bold
    ? await doc.embedFont(fonts.bold, { subset: false })
    : regular;
  return (text, size, isBold) =>
    (isBold ? bold : regular).widthOfTextAtSize(text, size);
}

let pendingMeasure: Promise<Measure> | undefined;
export function loadEditorTableMeasure(): Promise<Measure> {
  pendingMeasure ??= createMeasure().catch((error: unknown) => {
    pendingMeasure = undefined;
    throw error;
  });
  return pendingMeasure;
}
