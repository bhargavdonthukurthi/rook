import { ApiError, safeMessage } from "../../api/errors";
import { DocumentEngineError } from "../../document-engine";

const SAFE_LOCAL_ERROR_PATTERNS = [
  /^Selected workers are unavailable\.$/i,
  /^PDF is unavailable\.$/i,
  /document font/i,
  /document branding/i,
  /native text rendering/i,
  /text shaping/i,
  /worker is older/i,
];

export function describeLetterError(error: unknown): string {
  if (error instanceof ApiError) return safeMessage(error);
  if (error instanceof DocumentEngineError) return error.message;
  if (error instanceof Error) {
    if (
      /dynamically imported module|Importing a module script failed|Loading chunk/i.test(
        error.message,
      )
    ) {
      return "The app was updated after this page loaded. Refresh the page and try again.";
    }
    if (SAFE_LOCAL_ERROR_PATTERNS.some((re) => re.test(error.message))) {
      return error.message;
    }
  }
  return safeMessage(error);
}

export type ArchivePorts = {
  render: () => Promise<Blob>;
  archive: (pdf: Blob) => Promise<{ id: number }>;
  download: (pdf: Blob) => Promise<void>;
  current: () => boolean;
};
/** Owner-local PDF bytes; only the archive receipt can survive a failed local save. */
export class LetterWorkflow {
  state:
    | "editing"
    | "rendering"
    | "archiving"
    | "archive-uncertain"
    | "download-failed"
    | "complete" = "editing";
  archivedId?: number;
  error = "";
  private pdf?: Blob;
  constructor(private ports: ArchivePorts) {}
  dispose() {
    this.pdf = undefined;
  }
  async generate() {
    if (this.state !== "editing") return;
    this.state = "rendering";
    this.error = "";
    try {
      const pdf = await this.ports.render();
      if (!this.ports.current()) return;
      this.pdf = pdf;
      this.state = "archiving";
      try {
        const archived = await this.ports.archive(pdf);
        this.archivedId = archived.id;
      } catch (e) {
        console.error("[letters] Archive failed:", e);
        if (this.ports.current()) {
          this.state = "archive-uncertain";
          this.error = describeLetterError(e);
        }
        this.pdf = undefined;
        return;
      }
      if (!this.ports.current()) {
        this.dispose();
        return;
      }
      await this.retryDownload();
    } catch (e) {
      console.error("[letters] Render failed:", e);
      if (this.ports.current()) {
        this.state = "editing";
        this.error = describeLetterError(e);
      }
    }
  }
  async retryDownload() {
    if (
      !this.archivedId ||
      !this.pdf ||
      !this.ports.current() ||
      this.state === "complete"
    )
      return;
    try {
      await this.ports.download(this.pdf);
      if (this.ports.current()) {
        this.state = "complete";
        this.error = "";
        this.pdf = undefined;
      }
    } catch (e) {
      console.error("[letters] Download failed:", e);
      if (this.ports.current()) {
        this.state = "download-failed";
        this.error = describeLetterError(e);
      }
    }
  }
}
