import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/provider";
import { useWorkspace } from "../app/workspace-context";
import { queryKey } from "../auth/session";
import { safeMessage, isAbort } from "./errors";
import {
  isUncertainWriteError,
  markReportsStaleForResources,
} from "./report-revisions";

/** A record/workflow lifetime guard; direct writes never enter mutation caches. */
export function useOwnedAction(
  ownerKey: string,
  resources: readonly string[] = [],
) {
  const { store } = useAuth(),
    { context } = useWorkspace(),
    cache = useQueryClient();
  const lifetime = useRef({ active: true });
  const busy = useRef(false);
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const owner = { active: true };
    lifetime.current = owner;
    return () => {
      owner.active = false;
    };
  }, [ownerKey, context]);
  const current = () => lifetime.current.active && store.isCurrent(context);
  const run = async <T>(
    perform: () => Promise<T>,
    onSaved?: (value: T) => void,
  ) => {
    if (busy.current) return false;
    const owner = lifetime.current;
    busy.current = true;
    setPending(true);
    setError("");
    let writeCompleted = false;
    try {
      const value = await perform();
      writeCompleted = true;
      // Mark reports stale immediately after the write succeeds so a failing
      // onSaved callback or post-write refetch never hides changed data.
      markReportsStaleForResources(cache, context, resources);
      if (
        owner.active &&
        lifetime.current === owner &&
        store.isCurrent(context)
      )
        onSaved?.(value);
      await Promise.all(
        resources.map((r) =>
          cache.invalidateQueries({ queryKey: queryKey(context, r) }),
        ),
      );
      return (
        owner.active && lifetime.current === owner && store.isCurrent(context)
      );
    } catch (e) {
      if (writeCompleted || isUncertainWriteError(e)) {
        markReportsStaleForResources(cache, context, resources);
      }
      if (
        owner.active &&
        lifetime.current === owner &&
        store.isCurrent(context) &&
        !isAbort(e)
      )
        setError(safeMessage(e));
      return false;
    } finally {
      busy.current = false;
      if (
        owner.active &&
        lifetime.current === owner &&
        store.isCurrent(context)
      )
        setPending(false);
    }
  };
  return { run, pending, error, current, setError };
}
