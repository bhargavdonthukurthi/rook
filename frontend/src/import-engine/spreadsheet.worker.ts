import { parseSpreadsheet } from "./parser";
import { ImportError } from "./limits";
self.onmessage = (event: MessageEvent<{ name: string; bytes: Uint8Array }>) => {
  void parseSpreadsheet(event.data.name, event.data.bytes).then(
    (sheets) => self.postMessage({ ok: true, sheets }),
    (error) =>
      self.postMessage({
        ok: false,
        error:
          error instanceof ImportError
            ? error.message
            : "Unable to read this spreadsheet. Save a new copy and try again.",
      }),
  );
};
