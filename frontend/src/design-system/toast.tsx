import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  CircleCheck,
  Info,
  TriangleAlert,
  OctagonAlert,
  X,
} from "lucide-react";
import { cn } from "./utils";

export type ToastTone = "success" | "info" | "warning" | "error";
export type ToastInput = {
  tone: ToastTone;
  title: string;
  description?: string;
  /** Milliseconds before auto-dismiss. Errors persist unless a finite value is given; 0 or Infinity persists. */
  duration?: number;
  /** One follow-up action, such as "Undo". Choosing it runs `onSelect` and dismisses the toast. */
  action?: { label: string; onSelect: () => void };
};
type ToastItemData = ToastInput & { id: string };
export type ToastApi = {
  /** Shows a toast and returns its id. Extra toasts beyond the visible limit wait in a queue. */
  notify: (toast: ToastInput) => string;
  dismiss: (id: string) => void;
  /** Drops every visible and queued toast. Call on organization switch or logout. */
  clear: () => void;
};

export const TOAST_VISIBLE_LIMIT = 3;
export const TOAST_DEFAULT_DURATION = 5000;

type ToastState = { visible: ToastItemData[]; queued: ToastItemData[] };
type ToastView = ToastState & { dismiss: (id: string) => void };

const ToastApiContext = createContext<ToastApi | null>(null);
const ToastViewContext = createContext<ToastView | null>(null);

function durationOf(toast: ToastInput): number {
  if (toast.duration === undefined) {
    return toast.tone === "error" ? Infinity : TOAST_DEFAULT_DURATION;
  }
  return toast.duration > 0 ? toast.duration : Infinity;
}

/**
 * Owns toast state and renders the single `Toaster` viewport.
 * Messages are plain strings held in memory only; never persisted across reloads or
 * organizations (call `clear()` when the active organization or session changes).
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ToastState>({ visible: [], queued: [] });
  const counter = useRef(0);
  const notify = useCallback((toast: ToastInput) => {
    counter.current += 1;
    const item: ToastItemData = { ...toast, id: `toast-${counter.current}` };
    setState((current) =>
      current.visible.length < TOAST_VISIBLE_LIMIT
        ? { ...current, visible: [...current.visible, item] }
        : { ...current, queued: [...current.queued, item] },
    );
    return item.id;
  }, []);
  const dismiss = useCallback((id: string) => {
    setState((current) => {
      const visible = current.visible.filter((toast) => toast.id !== id);
      const queued = current.queued.filter((toast) => toast.id !== id);
      while (visible.length < TOAST_VISIBLE_LIMIT && queued.length > 0) {
        const next = queued.shift();
        if (next) visible.push(next);
      }
      return { visible, queued };
    });
  }, []);
  const clear = useCallback(() => setState({ visible: [], queued: [] }), []);
  const api = useMemo<ToastApi>(
    () => ({ notify, dismiss, clear }),
    [notify, dismiss, clear],
  );
  const view = useMemo<ToastView>(
    () => ({ ...state, dismiss }),
    [state, dismiss],
  );
  return (
    <ToastApiContext.Provider value={api}>
      <ToastViewContext.Provider value={view}>
        {children}
        <Toaster />
      </ToastViewContext.Provider>
    </ToastApiContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastApiContext);
  if (!api) throw new Error("useToast must be used inside ToastProvider");
  return api;
}

/** Returns the toast API, or undefined outside a ToastProvider (isolated tests, stories). */
export function useOptionalToast(): ToastApi | undefined {
  return useContext(ToastApiContext) ?? undefined;
}

const toneIcon = {
  success: CircleCheck,
  info: Info,
  warning: TriangleAlert,
  error: OctagonAlert,
} as const;

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastItemData;
  onDismiss: (id: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const duration = durationOf(toast);
  const remaining = useRef(duration);
  useEffect(() => {
    if (paused || !Number.isFinite(remaining.current)) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(
      () => onDismiss(toast.id),
      Math.max(remaining.current, 0),
    );
    return () => {
      window.clearTimeout(timer);
      remaining.current -= Date.now() - startedAt;
    };
  }, [paused, onDismiss, toast.id]);
  const Icon = toneIcon[toast.tone];
  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      className={cn("toast", `toast-${toast.tone}`)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
    >
      <Icon className="toast-icon" aria-hidden="true" />
      <div className="toast-body">
        <strong className="toast-title">{toast.title}</strong>
        {toast.description && (
          <p className="toast-description">{toast.description}</p>
        )}
        {toast.action && (
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              toast.action?.onSelect();
              onDismiss(toast.id);
            }}
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        className="toast-close"
        aria-label={`Dismiss notification: ${toast.title}`}
        onClick={() => onDismiss(toast.id)}
      >
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

/** Fixed top-centre viewport. Rendered by `ToastProvider`; do not mount a second one. */
export function Toaster() {
  const view = useContext(ToastViewContext);
  if (!view || view.visible.length === 0 || typeof document === "undefined")
    return null;
  return createPortal(
    <section className="toaster" aria-label="Notifications">
      {view.visible.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={view.dismiss} />
      ))}
    </section>,
    document.body,
  );
}
