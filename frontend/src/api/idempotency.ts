import { useCallback, useRef } from "react";

/** What a write function takes so its dialog's `Idempotency-Key` reaches the request. */
export type WriteOptions = { idempotencyKey?: string };

/**
 * Idempotency for a retail write that one dialog sends (sale, payment, return, stock movement, goods receipt...).
 *
 * - `key()` is one UUID per dialog open. It is sent as `Idempotency-Key`, so a retry after an error or a timeout
 *   replays the first outcome instead of recording the entry twice (the server forgets keys of failed requests, so a
 *   corrected retry runs normally).
 * - `renew()` starts the next write with a new key; call it after a save succeeded.
 * - `once(send)` is a guard that works before React re-renders: while one send is in flight a second call returns
 *   `undefined` without sending anything, so a double click or a double Enter is one request.
 */
export function useWriteKey() {
  const key = useRef<string | null>(null);
  const busy = useRef(false);
  const current = useCallback(() => {
    key.current ??= crypto.randomUUID();
    return key.current;
  }, []);
  const renew = useCallback(() => {
    key.current = null;
  }, []);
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
