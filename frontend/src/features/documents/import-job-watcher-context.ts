import { createContext, useContext } from "react";
import type { DocumentImportJob } from "../../api/document-imports";

export type ImportWatcherApi = {
  /** Tracked import jobs for the active organization and session. */
  jobs: readonly DocumentImportJob[];
  /** Register or update an import job to monitor in the background. */
  trackJob: (job: DocumentImportJob) => void;
  /** Inform the watcher which job is currently displayed inside an open dialog. */
  setActiveDialogJobId: (jobId: string | null) => void;
  /** Stop tracking a job once committed or explicitly dismissed. */
  markJobHandled: (jobId: string) => void;
  /** Open the import review dialog preloaded with a tracked job. */
  openResumeDialog: (job: DocumentImportJob) => void;
  /** Subscribe to status updates for a specific job while a dialog is open. */
  subscribeJob: (
    jobId: string,
    listener: (job: DocumentImportJob) => void,
  ) => () => void;
};

export const ImportWatcherContext = createContext<ImportWatcherApi | null>(null);

export function useOptionalImportWatcher(): ImportWatcherApi | null {
  return useContext(ImportWatcherContext);
}
