import {
  createContext,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AUTH_CHANNEL_NAME,
  SessionStore,
  type AuthChannel,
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
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
    const onMessage = (event: MessageEvent) => {
      store.handleBroadcast(event.data);
    };
    channel.addEventListener("message", onMessage);
    return () => {
      channel.removeEventListener("message", onMessage);
      channel.close();
    };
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

// Web Locks serialize cookie-mutating auth operations across tabs. Unsupported browsers retain in-tab single-flight.
export function browserPersistence(): {
  storage: StorageAdapter;
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
  channel?: AuthChannel;
} {
  const fallback = new Map<string, string>();
  let storage: StorageAdapter;
  try {
    storage = navigator.locks ? localStorage : sessionStorage;
    // Probe access to detect blocked storage getters/setters gracefully.
    void storage.getItem("solohq.org.v1");
  } catch {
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
  const channel: AuthChannel | undefined =
    typeof BroadcastChannel !== "undefined"
      ? (() => {
          const bc = new BroadcastChannel(AUTH_CHANNEL_NAME);
          return {
            postMessage: (msg) => bc.postMessage(msg),
          };
        })()
      : undefined;
  return {
    storage,
    lock:
      typeof navigator !== "undefined" && navigator.locks
        ? async <T,>(work: () => Promise<T>): Promise<T> =>
            await navigator.locks.request("solohq-refresh-v1", work)
        : undefined,
    channel,
  };
}
