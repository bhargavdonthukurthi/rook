import { safeMessage } from "../../api/errors";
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
        if (this.ports.current()) {
          this.state = "archive-uncertain";
          this.error = safeMessage(e);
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
      if (this.ports.current()) {
        this.state = "editing";
        this.error = safeMessage(e);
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
      if (this.ports.current()) {
        this.state = "download-failed";
        this.error = safeMessage(e);
      }
    }
  }
}
