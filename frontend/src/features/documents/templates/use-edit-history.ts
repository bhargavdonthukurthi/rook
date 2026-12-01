import { useCallback, useEffect, useReducer } from "react";

/** Most steps kept; the oldest is dropped beyond this. */
export const HISTORY_LIMIT = 100;
/** Edits from the same source closer together than this (ms) are one undo step, e.g. typing in a field. */
export const COALESCE_MS = 800;
/**
 * A source that starts with this names one gesture (a pointer drag, with an id of its own): its edits are one undo step
 * however long the gesture pauses, so holding still mid-drag does not split it in two.
 */
export const GESTURE_SOURCE_PREFIX = "drag:";

interface History<T> {
  past: T[];
  present: T;
  future: T[];
  lastSource?: string;
  lastAt: number;
}

type Action<T> =
  | { type: "set"; update: T | ((previous: T) => T); source?: string; now: number }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "reset"; present: T };

function reducer<T>(state: History<T>, action: Action<T>): History<T> {
  switch (action.type) {
    case "set": {
      const next =
        typeof action.update === "function"
          ? (action.update as (previous: T) => T)(state.present)
          : action.update;
      if (next === state.present) return state;
      const coalesce =
        action.source !== undefined &&
        action.source === state.lastSource &&
        (action.now - state.lastAt < COALESCE_MS ||
          action.source.startsWith(GESTURE_SOURCE_PREFIX)) &&
        state.past.length > 0;
      return {
        past: coalesce
          ? state.past
          : [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: next,
        future: [],
        lastSource: action.source,
        lastAt: action.now,
      };
    }
    case "undo": {
      const previous = state.past[state.past.length - 1];
      if (previous === undefined) return state;
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
        lastSource: undefined,
        lastAt: 0,
      };
    }
    case "redo": {
      const next = state.future[0];
      if (next === undefined) return state;
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: next,
        future: state.future.slice(1),
        lastSource: undefined,
        lastAt: 0,
      };
    }
    case "reset":
      return { past: [], present: action.present, future: [], lastAt: 0 };
  }
}

export interface EditHistory<T> {
  state: T;
  /** Replaces the state (or derives it from the previous one). A `source` lets rapid edits from it merge into one step. */
  set: (update: T | ((previous: T) => T), source?: string) => void;
  undo: () => void;
  redo: () => void;
  /** Starts over from `present`, dropping every step (Discard). Saving does not call this: the steps stay. */
  reset: (present: T) => void;
  canUndo: boolean;
  canRedo: boolean;
}

/** An undo/redo history over one value, capped at {@link HISTORY_LIMIT} steps. */
export function useEditHistory<T>(initial: T): EditHistory<T> {
  const [history, dispatch] = useReducer(reducer as (s: History<T>, a: Action<T>) => History<T>, {
    past: [],
    present: initial,
    future: [],
    lastAt: 0,
  });
  const set = useCallback(
    (update: T | ((previous: T) => T), source?: string) =>
      dispatch({ type: "set", update, source, now: Date.now() }),
    [],
  );
  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const redo = useCallback(() => dispatch({ type: "redo" }), []);
  const reset = useCallback(
    (present: T) => dispatch({ type: "reset", present }),
    [],
  );
  return {
    state: history.present,
    set,
    undo,
    redo,
    reset,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}

/** True when keystrokes there belong to the control itself (typing, native undo). */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z and Ctrl+Y redo; ignored while focus is in a text control. */
export function useUndoRedoShortcuts(
  history: Pick<EditHistory<unknown>, "undo" | "redo">,
  enabled: boolean,
): void {
  const { undo, redo } = history;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === "z" && event.shiftKey) || (key === "y" && !event.metaKey)) {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, undo, redo]);
}
