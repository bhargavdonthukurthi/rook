import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useOptionalToast } from "../../design-system";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import {
  documentImportsApi,
  type DocumentImportEvent,
  type DocumentImportJob,
} from "../../api/document-imports";
import { isAbort } from "../../api/errors";
import {
  ImportWatcherContext,
  type ImportWatcherApi,
} from "./import-job-watcher-context";
import { DraftImportDialog } from "./draft-import-dialog";

const ACTIVE_STATUSES = new Set<DocumentImportJob["status"]>([
  "queued",
  "processing",
]);
const SSE_RETRY_MS = [1000, 2000, 4000, 8000] as const;
const FALLBACK_POLL_MS = [400, 1000, 2000, 3000] as const;
const SAFETY_NET_POLL_MS = 15000;

function pendingStorageKey(userId: number | null, orgId: number | null): string | null {
  if (!userId || !orgId) return null;
  return `solohq.pendingImportJobs.v1:${userId}:${orgId}`;
}

function readStoredPendingIds(key: string | null): string[] {
  if (!key || typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

function writeStoredPendingIds(key: string | null, ids: readonly string[]): void {
  if (!key || typeof window === "undefined") return;
  try {
    if (ids.length === 0) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(ids));
    }
  } catch {
    // Blocked storage must never break import tracking.
  }
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function DocumentImportWatcherProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { store } = useAuth();
  const { context: rawContext } = useWorkspace();
  const context = useMemo(
    () => rawContext,
    // Stabilize by identity fields so parent route re-renders never tear down the active SSE stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      rawContext.sessionKey,
      rawContext.generation,
      rawContext.userId,
      rawContext.orgId,
    ],
  );
  const toast = useOptionalToast();

  const [jobsById, setJobsById] = useState<Record<string, DocumentImportJob>>({});
  const [resumeJob, setResumeJob] = useState<DocumentImportJob | null>(null);

  const storageKey = useMemo(
    () => pendingStorageKey(context.userId, context.orgId),
    [context.userId, context.orgId],
  );

  const jobsRef = useRef<Record<string, DocumentImportJob>>({});
  const listenersRef = useRef<Map<string, Set<(job: DocumentImportJob) => void>>>(
    new Map(),
  );
  const activeDialogJobIdRef = useRef<string | null>(null);
  const notifiedTerminalRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    jobsRef.current = jobsById;
  }, [jobsById]);

  const emitToJobListeners = useCallback((job: DocumentImportJob) => {
    const listeners = listenersRef.current.get(job.id);
    if (!listeners) return;
    for (const listener of listeners) {
      listener(job);
    }
  }, []);

  const persistActiveIds = useCallback(
    (nextMap: Record<string, DocumentImportJob>) => {
      const pendingIds = Object.values(nextMap)
        .filter((j) => ACTIVE_STATUSES.has(j.status))
        .map((j) => j.id);
      writeStoredPendingIds(storageKey, pendingIds);
    },
    [storageKey],
  );

  const upsertJob = useCallback(
    (job: DocumentImportJob) => {
      setJobsById((prev) => {
        const next = { ...prev, [job.id]: job };
        jobsRef.current = next;
        persistActiveIds(next);
        return next;
      });
      emitToJobListeners(job);
    },
    [emitToJobListeners, persistActiveIds],
  );

  const notifyTerminalIfNeeded = useCallback(
    (job: DocumentImportJob) => {
      if (job.status !== "ready" && job.status !== "failed") return;
      if (activeDialogJobIdRef.current === job.id) return;
      const key = `${job.id}:${job.status}`;
      if (notifiedTerminalRef.current.has(key)) return;
      notifiedTerminalRef.current.add(key);

      if (!toast) return;
      if (job.status === "ready") {
        const noun = job.document_kind === "quote" ? "quote" : "invoice";
        toast.notify({
          tone: "success",
          title: `${job.source_name} is ready`,
          description: `Extracted sections are ready to review as a ${noun} draft.`,
          duration: 0,
          action: {
            label: "Review draft",
            onSelect: () => {
              setResumeJob(job);
            },
          },
        });
      } else {
        toast.notify({
          tone: "error",
          title: `Import failed for ${job.source_name}`,
          description:
            job.error_message?.trim() || "Document extraction failed.",
        });
      }
    },
    [toast],
  );

  const trackJob = useCallback(
    (job: DocumentImportJob) => {
      if (job.status === "ready" || job.status === "failed") {
        notifiedTerminalRef.current.add(`${job.id}:${job.status}`);
      }
      upsertJob(job);
    },
    [upsertJob],
  );

  const setActiveDialogJobId = useCallback((jobId: string | null) => {
    activeDialogJobIdRef.current = jobId;
  }, []);

  const markJobHandled = useCallback(
    (jobId: string) => {
      setJobsById((prev) => {
        if (!(jobId in prev)) return prev;
        const next = { ...prev };
        delete next[jobId];
        persistActiveIds(next);
        return next;
      });
      setResumeJob((curr) => (curr?.id === jobId ? null : curr));
    },
    [persistActiveIds],
  );

  const openResumeDialog = useCallback((job: DocumentImportJob) => {
    setResumeJob(job);
  }, []);

  const subscribeJob = useCallback(
    (jobId: string, listener: (job: DocumentImportJob) => void) => {
      let set = listenersRef.current.get(jobId);
      if (!set) {
        set = new Set();
        listenersRef.current.set(jobId, set);
      }
      set.add(listener);
      return () => {
        const existing = listenersRef.current.get(jobId);
        if (!existing) return;
        existing.delete(listener);
        if (existing.size === 0) {
          listenersRef.current.delete(jobId);
        }
      };
    },
    [],
  );

  // Rehydrate any pending jobs started before a page reload in this tab.
  useEffect(() => {
    const storedIds = readStoredPendingIds(storageKey);
    if (storedIds.length === 0) return;

    const controller = new AbortController();
    void (async () => {
      for (const jobId of storedIds) {
        if (controller.signal.aborted) return;
        try {
          const job = await documentImportsApi.get(
            store.api,
            context,
            jobId,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (job.status === "committed") {
            markJobHandled(job.id);
          } else {
            upsertJob(job);
            notifyTerminalIfNeeded(job);
          }
        } catch (err) {
          if (isAbort(err) || controller.signal.aborted) return;
          // Drop stale or inaccessible IDs from storage.
          markJobHandled(jobId);
        }
      }
    })();

    return () => controller.abort();
  }, [context, markJobHandled, notifyTerminalIfNeeded, storageKey, store.api, upsertJob]);

  const pendingJobIdsKey = useMemo(
    () =>
      Object.values(jobsById)
        .filter((j) => ACTIVE_STATUSES.has(j.status))
        .map((j) => j.id)
        .sort()
        .join(","),
    [jobsById],
  );

  useEffect(() => {
    if (!pendingJobIdsKey) return;

    const controller = new AbortController();
    let sseConnected = false;

    const fetchAndApplyJob = async (jobId: string) => {
      try {
        const latest = await documentImportsApi.get(
          store.api,
          context,
          jobId,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (latest.status === "committed") {
          markJobHandled(latest.id);
          return;
        }
        upsertJob(latest);
        notifyTerminalIfNeeded(latest);
      } catch (err) {
        if (isAbort(err) || controller.signal.aborted) return;
      }
    };

    const handleEvent = (ev: DocumentImportEvent) => {
      if (controller.signal.aborted) return;
      const existing = jobsRef.current[ev.job_id];
      if (!existing) return;

      if (ev.status === "ready") {
        void fetchAndApplyJob(ev.job_id);
        return;
      }

      if (ev.status === "failed") {
        const failedJob: DocumentImportJob = {
          ...existing,
          status: "failed",
          error_message: ev.error_message ?? existing.error_message ?? null,
        };
        upsertJob(failedJob);
        notifyTerminalIfNeeded(failedJob);
        return;
      }

      if (ev.status === "committed") {
        markJobHandled(ev.job_id);
        return;
      }

      if (ev.status !== existing.status) {
        upsertJob({ ...existing, status: ev.status });
      }
    };

    const refreshAllPending = async () => {
      const pending = Object.values(jobsRef.current).filter((j) =>
        ACTIVE_STATUSES.has(j.status),
      );
      await Promise.all(pending.map((j) => fetchAndApplyJob(j.id)));
    };

    // Primary push channel: org-scoped SSE stream.
    void (async () => {
      let retryIndex = 0;
      while (!controller.signal.aborted) {
        try {
          await documentImportsApi.subscribe(store.api, context, {
            signal: controller.signal,
            onConnected: () => {
              sseConnected = true;
              retryIndex = 0;
            },
            onEvent: handleEvent,
            onResync: () => {
              void refreshAllPending();
            },
          });
          sseConnected = false;
        } catch (err) {
          sseConnected = false;
          if (isAbort(err) || controller.signal.aborted) return;
        }
        if (controller.signal.aborted) return;
        const delay =
          SSE_RETRY_MS[Math.min(retryIndex, SSE_RETRY_MS.length - 1)] ?? 4000;
        retryIndex += 1;
        try {
          await waitMs(delay, controller.signal);
        } catch {
          return;
        }
      }
    })();

    // Safety-net polling when SSE is unavailable (or slow interval while SSE is connected).
    void (async () => {
      let pollIndex = 0;
      while (!controller.signal.aborted) {
        const delay = sseConnected
          ? SAFETY_NET_POLL_MS
          : (FALLBACK_POLL_MS[
              Math.min(pollIndex, FALLBACK_POLL_MS.length - 1)
            ] ?? 3000);
        try {
          await waitMs(delay, controller.signal);
        } catch {
          return;
        }
        if (controller.signal.aborted) return;
        // If SSE connected while waiting for the short initial delay, defer polling to the safety-net interval.
        if (sseConnected && delay < SAFETY_NET_POLL_MS) {
          continue;
        }
        if (!sseConnected) pollIndex += 1;
        await refreshAllPending();
      }
    })();

    return () => controller.abort();
  }, [
    context,
    markJobHandled,
    notifyTerminalIfNeeded,
    pendingJobIdsKey,
    store.api,
    upsertJob,
  ]);

  const jobs = useMemo(() => Object.values(jobsById), [jobsById]);

  const value = useMemo<ImportWatcherApi>(
    () => ({
      jobs,
      trackJob,
      setActiveDialogJobId,
      markJobHandled,
      openResumeDialog,
      subscribeJob,
    }),
    [
      jobs,
      trackJob,
      setActiveDialogJobId,
      markJobHandled,
      openResumeDialog,
      subscribeJob,
    ],
  );

  return (
    <ImportWatcherContext.Provider value={value}>
      {children}
      {resumeJob && (
        <DraftImportDialog
          kind={resumeJob.document_kind}
          initialJob={resumeJob}
          onClose={() => setResumeJob(null)}
        />
      )}
    </ImportWatcherContext.Provider>
  );
}
