import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useCallback, useMemo, useRef } from "react";
import { useOptionalToast } from "../design-system/toast";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import { ApiError, isAbort, safeMessage } from "./errors";
import {
  isUncertainWriteError,
  markReportsStaleForResources,
} from "./report-revisions";
import { clientsApi } from "./clients";
import { projectsApi } from "./projects";
import { settingsApi } from "./settings";
export function useClients(enabled = true, includeArchived = false) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "clients"),
    queryFn: ({ signal }) => clientsApi.list(store.api, context, signal),
    select: (rows) => includeArchived ? rows : rows.filter((row) => !row.archived_at),
    enabled,
    retry: false,
  });
}
export function useProjects(enabled = true, clientId?: number, includeArchived = false) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "projects", clientId ?? "all"),
    queryFn: ({ signal }) =>
      projectsApi.list(store.api, context, signal, clientId),
    select: (rows) => includeArchived ? rows : rows.filter((row) => !row.archived_at),
    enabled,
    retry: false,
  });
}
export function useTaxes() {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "taxes"),
    queryFn: ({ signal }) => settingsApi.taxes(store.api, context, signal),
    retry: false,
  });
}
export type ResourceActionOptions = {
  /**
   * Default true: `run` resolves after every invalidated list has refetched. A dialog that closes on success sets this to
   * false so it closes as soon as the write succeeds; the lists refresh in the background.
   */
  waitForRefresh?: boolean;
};

/**
 * Direct scoped actions avoid mutation caching, retries, and stale UI commits.
 *
 * Inside a `ToastProvider` the outcome is surfaced as a toast (design-standard 4.6): success for the
 * notice, error for a reported failure. `notice`/`error` are still returned unchanged. A caller that
 * reads `notice` (or `error`) is treated as rendering it inline, and that channel then emits no toast,
 * so one outcome never shows twice; a page that stops reading it starts getting the toast. Toasts are
 * only emitted while the captured context is current, so a switched organization never receives them.
 */
export function useResourceAction(
  onError?: (error: unknown) => void,
  options: ResourceActionOptions = {},
) {
  const waitForRefresh = options.waitForRefresh ?? true;
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const toast = useOptionalToast();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const readInline = useRef({ notice: false, error: false });
  const inFlight = useRef(false);
  const run = useCallback(
    async function run(
      action: () => Promise<unknown>,
      resources: readonly string[] = [],
      message = "Changes saved.",
    ) {
      if (inFlight.current) return false;
      inFlight.current = true;
      setPending(true);
      setError("");
      setNotice("");
      let writeCompleted = false;
      try {
        await action();
        writeCompleted = true;
        if (store.isCurrent(context)) {
          markReportsStaleForResources(cache, context, resources);
        }
        if (!store.isCurrent(context)) return false;
        const refreshed = Promise.all(
          resources.map((resource) =>
            cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
          ),
        );
        if (waitForRefresh) {
          await refreshed;
          if (!store.isCurrent(context)) return false;
        } else {
          // The write is done: report it now and let the lists refresh behind it (a failed refresh is not the write's failure).
          refreshed.catch(() => undefined);
        }
        setNotice(message);
        if (message && !readInline.current.notice)
          toast?.notify({ tone: "success", title: message });
        return true;
      } catch (e) {
        if ((writeCompleted || isUncertainWriteError(e)) && store.isCurrent(context)) {
          markReportsStaleForResources(cache, context, resources);
        }
        if (store.isCurrent(context) && !isAbort(e)) {
          onError?.(e);
          const isConflict = e instanceof ApiError && e.status === 409;
          if (isConflict && resources.length > 0) {
            void Promise.all(
              resources.map((resource) =>
                cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
              ),
            ).catch(() => undefined);
          }
          const failure = isConflict
            ? `${safeMessage(e)} Refresh the record and review its current status before trying again.`
            : safeMessage(e);
          setError(failure);
          if (!readInline.current.error)
            toast?.notify({ tone: "error", title: failure });
        }
        return false;
      } finally {
        inFlight.current = false;
        if (store.isCurrent(context)) setPending(false);
      }
    },
    [store, context, cache, onError, toast, waitForRefresh],
  );
  return useMemo(
    () => ({
      run,
      pending,
      get error() {
        readInline.current.error = true;
        return error;
      },
      get notice() {
        readInline.current.notice = true;
        return notice;
      },
    }),
    [run, pending, error, notice],
  );
}
