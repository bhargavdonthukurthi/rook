import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useCallback } from "react";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import { isAbort, safeMessage } from "./errors";
import { clientsApi } from "./clients";
import { projectsApi } from "./projects";
import { settingsApi } from "./settings";
export function useClients(enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "clients"),
    queryFn: ({ signal }) => clientsApi.list(store.api, context, signal),
    enabled,
    retry: false,
  });
}
export function useProjects(enabled = true, clientId?: number) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "projects", clientId ?? "all"),
    queryFn: ({ signal }) =>
      projectsApi.list(store.api, context, signal, clientId),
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
/** Direct scoped actions avoid mutation caching, retries, and stale UI commits. */
export function useResourceAction(onError?: (error: unknown) => void) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const cache = useQueryClient();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const run = useCallback(
    async function run(
      action: () => Promise<unknown>,
      resources: readonly string[] = [],
      message = "Changes saved.",
    ) {
      if (pending) return false;
      setPending(true);
      setError("");
      setNotice("");
      try {
        await action();
        if (!store.isCurrent(context)) return false;
        await Promise.all(
          resources.map((resource) =>
            cache.invalidateQueries({ queryKey: queryKey(context, resource) }),
          ),
        );
        if (!store.isCurrent(context)) return false;
        setNotice(message);
        return true;
      } catch (e) {
        if (store.isCurrent(context) && !isAbort(e)) {
          onError?.(e);
          setError(safeMessage(e));
        }
        return false;
      } finally {
        if (store.isCurrent(context)) setPending(false);
      }
    },
    [pending, store, context, cache, onError],
  );
  return { run, error, notice, pending };
}
