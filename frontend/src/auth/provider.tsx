import {
  createContext,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AUTH_STORAGE_KEY,
  STORAGE_WARNING,
  SessionStore,
  type SessionState,
  type StorageAdapter,
} from "./session";
export type AuthContextValue = { store: SessionStore; session: SessionState };
const AuthContext = createContext<AuthContextValue | null>(null);
export function AuthProvider({
  children,
  store,
  bootstrap = true,
}: {
  children: ReactNode;
  store: SessionStore;
  bootstrap?: boolean;
}) {
  const session = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  useEffect(() => {
    if (bootstrap) void store.bootstrap();
    const changed = (event: StorageEvent) => {
      if (event.key === AUTH_STORAGE_KEY) store.syncStorage();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [store, bootstrap]);
  return (
    <AuthContext.Provider value={{ store, session }}>
      {children}
    </AuthContext.Provider>
  );
}
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("AuthProvider is required");
  return value;
}
// Web Locks serialize rotating refresh sessions across tabs. Unsupported browsers use tab-local persistence.
export function browserPersistence(): {
  storage: StorageAdapter;
  storageWarning?: string;
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
} {
  const fallback = new Map<string, string>();
  let storage: StorageAdapter;
  let storageWarning: string | undefined;
  try {
    storage = navigator.locks ? localStorage : sessionStorage;
  } catch {
    storageWarning = STORAGE_WARNING;
    storage = {
      getItem: (key) => fallback.get(key) ?? null,
      setItem: (key, value) => {
        fallback.set(key, value);
      },
      removeItem: (key) => {
        fallback.delete(key);
      },
    };
  }
  return {
    storage,
    storageWarning,
    lock: navigator.locks
      ? async <T,>(work: () => Promise<T>): Promise<T> =>
          await navigator.locks.request("solohq-refresh-v1", work)
      : undefined,
  };
}
