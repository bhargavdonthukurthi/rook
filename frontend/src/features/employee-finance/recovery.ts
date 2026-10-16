import { useSyncExternalStore } from "react";
import { useAuth } from "../../auth/provider";
import { useWorkspace } from "../../app/workspace-context";
import type { SessionStore } from "../../auth/session";
import type { RequestContext } from "../../api/client";

export type RecoveryReceipt = {
  operation: { kind: "save" | "delete"; label: string };
  ok: boolean;
  id?: number;
  error?: string;
};
type Snapshot = Readonly<{
  version: number;
  pending: boolean;
  required: boolean;
  receipts: readonly RecoveryReceipt[];
}>;
const empty: Snapshot = {
  version: 0,
  pending: false,
  required: false,
  receipts: [],
};
/** Only unresolved outcomes and active owners live here. No payloads, PII, storage or query data. */
class Recovery {
  private state = empty;
  private listeners = new Set<() => void>();
  private delegate?: Recovery;
  constructor(
    private active: () => boolean,
    private reconnect: () => Recovery,
    private registered: () => boolean,
    private prune: () => void,
  ) {}
  snapshot = (): Snapshot => this.delegate?.snapshot() ?? this.state;
  private connected(): Recovery {
    const owner = this.reconnect();
    this.delegate = owner === this ? undefined : owner;
    return owner;
  }
  subscribe = (listener: () => void): (() => void) => {
    // StrictMode can reconnect the same mounted hook after its cleanup pruned a clean owner.
    if (this.active()) {
      const owner = this.connected();
      if (owner !== this) return owner.subscribe(listener);
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      this.pruneIfResolved();
    };
  };
  private publish(next: Snapshot) {
    this.state = next;
    this.listeners.forEach((listener) => listener());
    this.pruneIfResolved();
  }
  private pruneIfResolved() {
    if (!this.listeners.size && !this.state.required) this.prune();
  }
  clear() {
    this.publish(empty);
  }
  begin(): void {
    if (!this.active()) return;
    const owner = this.connected();
    if (owner !== this) return owner.begin();
    this.publish({
      version: this.state.version + 1,
      pending: true,
      required: true,
      receipts: [],
    });
  }
  settled(receipts: readonly RecoveryReceipt[] = []): void {
    if (!this.active()) return;
    const owner = this.connected();
    if (owner !== this) return owner.settled(receipts);
    this.publish({
      ...this.state,
      pending: false,
      required: true,
      receipts: receipts.map((r) => ({
        operation: { kind: r.operation.kind, label: r.operation.label },
        ok: r.ok,
        id: r.id,
        error: r.error,
      })),
    });
  }
  accept(version: number) {
    // A GET token belongs to this exact owner, never a replacement with a coincident version.
    if (
      this.active() &&
      this.registered() &&
      !this.delegate &&
      !this.state.pending &&
      this.state.version === version
    )
      this.publish({ ...this.state, required: false, receipts: [] });
  }
}
const owners = new WeakMap<SessionStore, Map<string, Recovery>>();
export const financeRecoveryKey = (employeeId: number, kind: string) =>
  `finance:${employeeId}:${kind}`;
export const weekRecoveryKey = (employeeId: number, week: string) =>
  `week:${employeeId}:${week}`;
const scopedKeyFor = (context: RequestContext, key: string) =>
  JSON.stringify([
    context.sessionKey,
    context.userId,
    context.generation,
    context.orgId,
    key,
  ]);
// Reads observe existing unresolved/active owners; reads alone never allocate recovery records.
export function findWriteRecovery(
  store: SessionStore,
  context: RequestContext,
  key: string,
) {
  return owners.get(store)?.get(scopedKeyFor(context, key));
}
export function writeRecovery(
  store: SessionStore,
  context: RequestContext,
  key: string,
) {
  let records = owners.get(store);
  if (!records) {
    records = new Map();
    owners.set(store, records);
    const registry = records;
    // Session replacement, logout and tenant generation changes discard the old scope.
    let identity = JSON.stringify([
      context.sessionKey,
      context.userId,
      context.generation,
      context.orgId,
    ]);
    store.subscribe(() => {
      const s = store.getSnapshot();
      const next = JSON.stringify([
        s.sessionKey,
        s.user?.id,
        s.generation,
        s.orgId,
      ]);
      if (next !== identity) {
        identity = next;
        const old = [...registry.values()];
        registry.clear();
        old.forEach((r) => r.clear());
      }
    });
  }
  const scopedKey = scopedKeyFor(context, key);
  let record = records.get(scopedKey);
  if (!record) {
    const registry = records;
    const created: Recovery = new Recovery(
      () => store.isCurrent(context),
      () => {
        const current = registry.get(scopedKey);
        if (current) return current;
        registry.set(scopedKey, created);
        return created;
      },
      () => registry.get(scopedKey) === created,
      () => {
        if (registry.get(scopedKey) === created) registry.delete(scopedKey);
      },
    );
    record = created;
    records.set(scopedKey, created);
  }
  return record;
}
export function useWriteRecovery(key: string) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  const recovery = writeRecovery(store, context, key);
  const state = useSyncExternalStore(
    recovery.subscribe,
    recovery.snapshot,
    recovery.snapshot,
  );
  return { recovery, state };
}
