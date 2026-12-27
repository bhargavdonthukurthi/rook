import { useCallback, useRef } from "react";

/**
 * One `Idempotency-Key` per batch of a multi-request write (an import sent in batches of 500 rows). `keyFor(n)` is stable for
 * batch `n` until `done(n)`, so a retry of the same batch after a timeout replays the first outcome instead of adding its
 * rows twice, while every other batch has its own key. `reset()` forgets all keys when the rows change (a new file or a new check).
 */
export function useBatchKeys() {
  const keys = useRef(new Map<number, string>());
  const keyFor = useCallback((batch: number) => {
    let key = keys.current.get(batch);
    if (!key) {
      key = crypto.randomUUID();
      keys.current.set(batch, key);
    }
    return key;
  }, []);
  const done = useCallback((batch: number) => {
    keys.current.delete(batch);
  }, []);
  const reset = useCallback(() => {
    keys.current.clear();
  }, []);
  return { keyFor, done, reset };
}

/** What a write function takes so its dialog's `Idempotency-Key` reaches the request. */
export type WriteOptions = { idempotencyKey?: string };

/**
 * Idempotency for a retail write that one dialog sends (sale, payment, return, stock movement, goods receipt...).
 *
 * - `key()` is one UUID per write. An optional non-sensitive scope keeps it in session storage across reloads.
 *   It is sent as `Idempotency-Key`, so a retry after an error or a timeout
 *   replays the first outcome instead of recording the entry twice (the server forgets keys of failed requests, so a
 *   corrected retry runs normally).
 * - `renew()` starts the next write with a new key; call it after a save succeeded.
 * - `once(send)` is a guard that works before React re-renders: while one send is in flight a second call returns
 *   `undefined` without sending anything, so a double click or a double Enter is one request.
 */
export function useWriteKey(storageScope?: string) {
  const key = useRef<string | null>(null);
  const scope = useRef(storageScope);
  const busy = useRef(false);
  const current = useCallback(() => {
    if (scope.current !== storageScope) {
      scope.current = storageScope;
      key.current = null;
    }
    if (!key.current && storageScope) {
      try {
        const saved = sessionStorage.getItem(`rook:write:${storageScope}`);
        key.current = saved && /^[0-9a-f-]{36}$/i.test(saved) ? saved : null;
      } catch { /* Storage is optional. */ }
    }
    key.current ??= crypto.randomUUID();
    if (storageScope) {
      try { sessionStorage.setItem(`rook:write:${storageScope}`, key.current); } catch { /* Storage is optional. */ }
    }
    return key.current;
  }, [storageScope]);
  const renew = useCallback(() => {
    key.current = null;
    if (storageScope) {
      try { sessionStorage.removeItem(`rook:write:${storageScope}`); } catch { /* Storage is optional. */ }
    }
  }, [storageScope]);
  const once = useCallback(async function once<T>(
    send: () => Promise<T>,
  ): Promise<T | undefined> {
    if (busy.current) return undefined;
    busy.current = true;
    try {
      return await send();
    } finally {
      busy.current = false;
    }
  }, []);
  return { key: current, renew, once };
}
