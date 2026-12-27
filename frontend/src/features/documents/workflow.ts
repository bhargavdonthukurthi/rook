import type { DocumentDraft } from "../../domain/document";
import type { DocumentRow } from "./model";
export type SaveStep = "complete" | "save" | "status" | "pdf" | "inactive";
export type SaveResult = { step: SaveStep; error?: unknown };
type Ports = {
  save: (draft: DocumentDraft, version: string | null) => Promise<DocumentRow>;
  status: (row: DocumentRow, target: string) => Promise<DocumentRow>;
  pdf: (row: DocumentRow) => Promise<DocumentRow>;
  current: () => boolean;
};
/** Serialized explicit workflow. No retries unless the user requests the unfinished step. */
export class DocumentWorkflow {
  saved: DocumentRow | null = null;
  private pending = false;
  private unfinished: "status" | "pdf" | null = null;
  private issueAfterPdf = false;
  constructor(private readonly ports: Ports) {}
  async save(
    draft: DocumentDraft,
    version: string | null,
    mode: "draft" | "issue" | "changes",
    manager: boolean,
  ): Promise<SaveResult> {
    if (this.pending)
      return { step: "save", error: new Error("Save in progress") };
    if (this.unfinished)
      return {
        step: this.unfinished,
        error: new Error("Retry the unfinished step before saving again"),
      };
    this.pending = true;
    this.unfinished = null;
    try {
      const saved = await this.ports.save(
        mode === "issue" && !manager
          ? { ...draft, status: "pending_approval" }
          : draft,
        version,
      );
      if (!this.ports.current()) return { step: "inactive" };
      this.saved = saved;
      if (mode === "issue" && manager) {
        this.issueAfterPdf = true;
        this.unfinished = "pdf";
      } else if (mode === "changes") this.unfinished = "pdf";
      return await this.finish();
    } catch (error) {
      return { step: "save", error };
    } finally {
      this.pending = false;
    }
  }
  private async finish(): Promise<SaveResult> {
    try {
      if (!this.ports.current()) return { step: "inactive" };
      if (this.unfinished === "status" && this.saved) {
        const saved = await this.ports.status(this.saved, "approved");
        if (!this.ports.current()) return { step: "inactive" };
        this.saved = saved;
        this.unfinished = this.issueAfterPdf ? null : "pdf";
        this.issueAfterPdf = false;
      }
      if (this.unfinished === "pdf" && this.saved) {
        const saved = await this.ports.pdf(this.saved);
        if (!this.ports.current()) return { step: "inactive" };
        this.saved = saved;
        this.unfinished = this.issueAfterPdf ? "status" : null;
      }
      if (this.unfinished === "status") return await this.finish();
      return { step: "complete" };
    } catch (error) {
      return { step: this.unfinished ?? "save", error };
    }
  }
  /** A deliberate duplicate starts a new identity; pending writes cannot be abandoned. */
  startNewDraft(): boolean {
    if (this.pending || !this.ports.current()) return false;
    this.saved = null;
    this.unfinished = null;
    this.issueAfterPdf = false;
    return true;
  }
  /** An explicit edit action may abandon a failed generated step, retaining the persisted identity. */
  continueEditing(): boolean {
    if (this.pending || !this.saved || !this.ports.current()) return false;
    this.unfinished = null;
    this.issueAfterPdf = false;
    return true;
  }
  async retry(): Promise<SaveResult> {
    if (this.pending) return { step: this.unfinished ?? "save" };
    this.pending = true;
    try {
      return await this.finish();
    } finally {
      this.pending = false;
    }
  }
}
