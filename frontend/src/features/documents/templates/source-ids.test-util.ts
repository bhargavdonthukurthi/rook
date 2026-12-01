import type { PdfBlock } from "../../../document-engine/types";

/**
 * Test-only. Every block the schema prints carries the ids of the design block and row it came from (`PdfSource`, read
 * only by the engine's layout report). Tests that compare blocks as they are drawn leave those two keys out.
 */
export const withoutSource = <T extends PdfBlock>(blocks: readonly T[]): T[] =>
  blocks.map((block) => {
    const copy: Record<string, unknown> = { ...block };
    delete copy.sourceId;
    delete copy.rowId;
    return copy as unknown as T;
  });
