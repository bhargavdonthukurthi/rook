import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKey, queryScopeKey } from "../auth/session";
import type { RequestContext } from "./client";
import { isAbort, safeMessage } from "./errors";
import { getReportRevision, subscribeReportRevision } from "./report-revisions";

export interface GeneratedReportResult<TData, TScope> {
  readonly data: TData;
  readonly scope: Readonly<TScope>;
  readonly generatedAt: string;
}

function freezeScope<TScope>(scope: TScope): Readonly<TScope> {
  if (scope !== null && typeof scope === "object") {
    return Object.freeze(structuredClone(scope));
  }
  return scope;
}

/**
 * Explicit manual execution hook for heavy reports.
 *
 * Guarantees:
 * - Zero requests on mount or on draft filter edits.
 * - Full session/org identity (`queryScopeKey(context)` + `isCurrent()`).
 * - Cancels prior active query via TanStack `cancelQueries` + `AbortController`
 *   and awaits cancellation before starting a fresh `fetchQuery({ staleTime: 0 })`
 *   on the exact same cache key.
 * - Monotonic execution ID prevents late responses or errors from older runs
 *   from mutating current display, loading, or error state.
 * - Stores `{ data, scope, generatedAt }` atomically with a frozen scope copy;
 *   preserves previous successful display on failure or cancellation.
 * - Tracks mutation staleness via `report-revisions` (NOT TanStack's `invalidate`
 *   event, which is suppressed while a query is already invalidated). Any relevant
 *   mutation occurring during generation keeps `dataStale` true after completion.
 */
export function useReportGeneration<TData, TScope>({
  context,
  reportId,
  fetchReport,
  isCurrent,
  serializeScope = (scope: TScope) => JSON.stringify(scope),
}: {
  context: RequestContext;
  reportId: string;
  fetchReport: (scope: TScope, signal: AbortSignal) => Promise<TData>;
  isCurrent?: (captured: RequestContext) => boolean;
  serializeScope?: (scope: TScope) => string;
}) {
  const queryClient = useQueryClient();
  const identityKey = JSON.stringify(queryScopeKey(context));
  const lastIdentityRef = useRef(identityKey);
  const contextRef = useRef(context);
  useEffect(() => {
    contextRef.current = context;
  }, [context]);

  const activeExecRef = useRef<{
    id: number;
    controller: AbortController;
    targetKey: readonly unknown[];
  } | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  const [result, setResult] = useState<GeneratedReportResult<TData, TScope> | null>(null);
  const [requestedScope, setRequestedScope] = useState<Readonly<TScope> | null>(null);
  const [failedScope, setFailedScope] = useState<Readonly<TScope> | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dataStale, setDataStale] = useState(false);

  const contextIsCurrent = useCallback(
    (captured: RequestContext) =>
      mountedRef.current &&
      lastIdentityRef.current === JSON.stringify(queryScopeKey(captured)) &&
      (isCurrent ? isCurrent(captured) : true),
    [isCurrent],
  );

  // Track mount lifetime.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = activeExecRef.current;
      activeExecRef.current = null;
      if (active) {
        active.controller.abort();
        void queryClient.cancelQueries({ queryKey: active.targetKey, exact: true });
      }
    };
  }, [queryClient]);

  // Reset immediately on any org/user/sessionKey/generation change.
  useEffect(() => {
    if (lastIdentityRef.current !== identityKey) {
      lastIdentityRef.current = identityKey;
      seqRef.current += 1;
      const active = activeExecRef.current;
      activeExecRef.current = null;
      if (active) {
        active.controller.abort();
        void queryClient.cancelQueries({ queryKey: active.targetKey, exact: true });
      }
      setResult(null);
      setRequestedScope(null);
      setFailedScope(null);
      setGenerating(false);
      setError(null);
      setDataStale(false);
    }
  }, [identityKey, queryClient]);

  // Subscribe to explicit scoped mutation revisions (never triggers auto-fetch).
  useEffect(() => {
    const captured = contextRef.current;
    return subscribeReportRevision(captured, reportId, () => {
      if (mountedRef.current && lastIdentityRef.current === identityKey) {
        setDataStale(true);
      }
    });
  }, [identityKey, reportId]);

  const cancel = useCallback(() => {
    const active = activeExecRef.current;
    activeExecRef.current = null;
    seqRef.current += 1;
    if (active) {
      active.controller.abort();
      void queryClient.cancelQueries({ queryKey: active.targetKey, exact: true });
    }
    if (mountedRef.current) {
      setGenerating(false);
      setRequestedScope(null);
    }
  }, [queryClient]);

  const generate = useCallback(
    async (rawScope: TScope) => {
      const capturedContext = contextRef.current;
      const frozenScope = freezeScope(rawScope);
      const serialized = serializeScope(frozenScope);
      const targetKey = queryKey(capturedContext, "report", reportId, serialized);

      const execId = seqRef.current + 1;
      seqRef.current = execId;

      const prior = activeExecRef.current;
      if (prior) {
        activeExecRef.current = null;
        prior.controller.abort();
        await queryClient.cancelQueries({ queryKey: prior.targetKey, exact: true });
      }
      await queryClient.cancelQueries({ queryKey: targetKey, exact: true });

      if (seqRef.current !== execId || !contextIsCurrent(capturedContext)) {
        return false;
      }

      const controller = new AbortController();
      activeExecRef.current = { id: execId, controller, targetKey };
      const startRevision = getReportRevision(capturedContext, reportId);

      setGenerating(true);
      setRequestedScope(frozenScope);
      setError(null);
      setFailedScope(null);

      try {
        const data = await queryClient.fetchQuery({
          queryKey: targetKey,
          queryFn: ({ signal }) => {
            const onAbort = () => controller.abort();
            signal.addEventListener("abort", onAbort, { once: true });
            return fetchReport(frozenScope, controller.signal).finally(() => {
              signal.removeEventListener("abort", onAbort);
            });
          },
          staleTime: 0,
        });

        if (
          seqRef.current !== execId ||
          controller.signal.aborted ||
          !contextIsCurrent(capturedContext)
        ) {
          return false;
        }

        setResult({
          data,
          scope: frozenScope,
          generatedAt: new Date().toISOString(),
        });
        setRequestedScope(null);
        setFailedScope(null);
        // If any relevant mutation advanced the revision while in flight, keep stale true.
        setDataStale(getReportRevision(capturedContext, reportId) !== startRevision);
        return true;
      } catch (err) {
        if (
          seqRef.current !== execId ||
          controller.signal.aborted ||
          isAbort(err) ||
          !contextIsCurrent(capturedContext)
        ) {
          return false;
        }
        setError(safeMessage(err));
        setFailedScope(frozenScope);
        setRequestedScope(null);
        return false;
      } finally {
        if (activeExecRef.current?.id === execId) {
          activeExecRef.current = null;
          if (mountedRef.current && seqRef.current === execId) {
            setGenerating(false);
          }
        }
      }
    },
    [contextIsCurrent, fetchReport, queryClient, reportId, serializeScope],
  );

  const isScopeDirty = useCallback(
    (draftScope: TScope) =>
      result !== null && serializeScope(draftScope) !== serializeScope(result.scope),
    [result, serializeScope],
  );

  return {
    result,
    requestedScope,
    failedScope,
    generating,
    error,
    dataStale,
    generate,
    cancel,
    isScopeDirty,
  };
}
