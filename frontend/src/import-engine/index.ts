import type { SpreadsheetSheets } from "./parser";
import { ImportError, importLimits } from "./limits";
export {
  buildCustomTable,
  buildCustomTablesFromWorkbook,
  detectColumns,
  hasMergedFirstRow,
  type SheetSectionCheck,
} from "./table-import";
export { importLimits, ImportError } from "./limits";
export type { SpreadsheetSheets } from "./parser";
export function parseSpreadsheetWorker(
  name: string,
  bytes: Uint8Array,
  { signal }: { signal?: AbortSignal } = {},
): Promise<SpreadsheetSheets> {
  if (signal?.aborted)
    return Promise.reject(new DOMException("Import cancelled", "AbortError"));
  if (!bytes.length)
    return Promise.reject(new ImportError("The selected file is empty."));
  if (bytes.length > importLimits.fileBytes)
    return Promise.reject(
      new ImportError("Choose a spreadsheet smaller than 10 MB."),
    );
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./spreadsheet.worker.ts", import.meta.url),
      { type: "module" },
    );
    const cleanup = () => {
      worker.terminate();
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(new DOMException("Import cancelled", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = (
      event: MessageEvent<
        { ok: true; sheets: SpreadsheetSheets } | { ok: false; error: string }
      >,
    ) => {
      cleanup();
      if (event.data.ok) resolve(event.data.sheets);
      else reject(new ImportError(event.data.error));
    };
    worker.onerror = () => {
      cleanup();
      reject(
        new ImportError(
          "Unable to read this spreadsheet. Save a new copy and try again.",
        ),
      );
    };
    // Keep caller-owned bytes usable; transfer only the worker-owned copy.
    const copy = bytes.slice();
    worker.postMessage({ name, bytes: copy }, [copy.buffer]);
  });
}
